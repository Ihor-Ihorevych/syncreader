import test from 'node:test'
import assert from 'node:assert/strict'
import { startServer, sha256 } from './helpers.js'

const ID = sha256('text')
const MINUTE = 60_000

async function setup(t) {
  const s = await startServer(t)
  const pc = await s.login('anna', 'PC'), phone = await s.login('anna', 'Phone')
  await s.upload(pc, 'text')
  const save = async (token, locator, ageMs = 0, fraction = 0.5) =>
    s.call('PUT', `/positions/${ID}`, { token, json: { locator, fraction, ageMs } })
  const current = async token => (await s.library(token)).books[0].position
  return { ...s, pc, phone, save, current }
}

test('the place saved on the phone is the place the PC opens', async t => {
  const s = await setup(t)
  const locator = 'epubcfi(/6/14!/4/2/6,/20/121:105,/34/11:106)'
  const res = await s.save(s.phone, locator, 0, 0.52)
  const position = { locator, fraction: 0.52, readAt: s.clock.now, device: 'Phone' }
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { accepted: true, position })
  assert.deepEqual(await s.current(s.pc), position)
})

test('newer reading replaces older, even when it is earlier in the book', async t => {
  const s = await setup(t)
  await s.save(s.pc, 'page 90', 0, 0.9)
  s.clock.now += MINUTE
  await s.save(s.phone, 'page 10', 0, 0.1)
  assert.equal((await s.current(s.pc)).locator, 'page 10')
})

test('an older offline save arriving late loses and gets told the current place', async t => {
  const s = await setup(t)
  await s.save(s.pc, 'read at noon')
  s.clock.now += 10 * MINUTE
  const res = await (await s.save(s.phone, 'read in the morning', 180 * MINUTE)).json()
  assert.equal(res.accepted, false)
  assert.equal(res.position.locator, 'read at noon')
  assert.equal((await s.current(s.phone)).locator, 'read at noon')
})

test('an offline save wins if it was read after the last synced place', async t => {
  const s = await setup(t)
  await s.save(s.pc, 'morning')
  s.clock.now += 60 * MINUTE
  await s.save(s.phone, 'on the bus', 20 * MINUTE)
  const position = await s.current(s.pc)
  assert.equal(position.locator, 'on the bus')
  assert.equal(position.readAt, s.clock.now - 20 * MINUTE)
})

test('sending the same save twice is harmless', async t => {
  const s = await setup(t)
  await s.save(s.phone, 'here')
  assert.equal((await (await s.save(s.phone, 'here')).json()).accepted, true)
  assert.equal((await s.current(s.pc)).locator, 'here')
})

test('invalid positions are refused and change nothing', async t => {
  const s = await setup(t)
  await s.save(s.pc, 'good')
  const good = { locator: 'bad', fraction: 0.5, ageMs: 0 }
  for (const change of [
    { locator: '' }, { locator: 7 }, { locator: 'x'.repeat(4097) }, { fraction: -0.1 }, { fraction: 1.1 },
    { fraction: '0.5' }, { fraction: null }, { ageMs: -1 }, { ageMs: null }, { ageMs: 'now' },
  ]) {
    const res = await s.call('PUT', `/positions/${ID}`, { token: s.pc, json: { ...good, ...change } })
    assert.equal(res.status, 400, JSON.stringify(change).slice(0, 60))
  }
  assert.equal((await s.call('PUT', '/positions/not-an-id', { token: s.pc, json: good })).status, 404)
  assert.equal((await s.current(s.pc)).locator, 'good')
})

test('a fractional age is accepted, since browser timers produce them', async t => {
  const s = await setup(t)
  assert.equal((await s.save(s.pc, 'here', 12.5)).status, 200)
})

test('a deleted book that is added again keeps its place', async t => {
  const s = await setup(t)
  await s.save(s.pc, 'page 42')
  await s.call('DELETE', `/books/${ID}`, { token: s.pc })
  await s.upload(s.pc, 'text')
  assert.equal((await s.current(s.pc)).locator, 'page 42')
})

test('accounts reading the same file keep separate places', async t => {
  const s = await setup(t)
  const guest = await s.login('guest')
  await s.upload(guest, 'text')
  await s.save(s.pc, 'mine')
  assert.equal(await s.current(guest), null)
  await s.save(guest, 'theirs')
  assert.equal((await s.current(s.pc)).locator, 'mine')
})
