import test from 'node:test'
import assert from 'node:assert/strict'
import { startServer, sha256 } from './helpers.js'

const ID = sha256('text')

/** Listens like an open app does. `next` waits for the next message. */
async function listen(t, s, token) {
  const stop = new AbortController()
  t.after(() => stop.abort())
  const res = await fetch(`${s.url}/events`, { headers: { authorization: `Bearer ${token}` }, signal: stop.signal })
  const messages = []
  let wake = () => {}, ended = false
  ;(async () => {
    try { for await (const chunk of res.body) { messages.push(...Buffer.from(chunk).toString().split('\n\n').filter(m => m.startsWith('data:'))); wake() } } catch { /* closed */ }
    ended = true; wake()
  })()
  const wait = async (ready, ms) => {
    const end = Date.now() + ms
    while (!ready() && Date.now() < end) await new Promise(r => { wake = r; setTimeout(r, 20) })
    return ready()
  }
  return {
    res,
    next: async (ms = 2000) => await wait(() => messages.length > 0, ms) ? messages.shift() : null,
    ended: (ms = 2000) => wait(() => ended, ms),
  }
}

test('other devices hear about new books, places and deletions; the sender does not', async t => {
  const s = await startServer(t)
  const pc = await s.login('anna', 'PC'), phone = await s.login('anna', 'Phone')
  const onPc = await listen(t, s, pc), onPhone = await listen(t, s, phone)
  assert.match(onPc.res.headers.get('content-type'), /^text\/event-stream/)
  assert.ok(await onPc.next() && await onPhone.next(), 'greeted, so that they catch up on what they missed')

  await s.upload(pc, 'text')
  assert.ok(await onPhone.next(), 'book')
  await s.call('PUT', `/positions/${ID}`, { token: pc, json: { locator: 'page 5', fraction: 0.5, ageMs: 0 } })
  assert.ok(await onPhone.next(), 'place')
  await s.call('DELETE', `/books/${ID}`, { token: pc })
  assert.ok(await onPhone.next(), 'deletion')
  assert.equal(await onPc.next(200), null)
})

test('nobody hears about places that lost, or about other accounts', async t => {
  const s = await startServer(t)
  const pc = await s.login('anna', 'PC'), phone = await s.login('anna', 'Phone'), guest = await s.login('guest')
  await s.upload(pc, 'text')
  const save = (locator, ageMs) => s.call('PUT', `/positions/${ID}`, { token: pc, json: { locator, fraction: 0.5, ageMs } })
  await save('new', 0)
  const onPhone = await listen(t, s, phone), onGuest = await listen(t, s, guest)
  await onPhone.next(); await onGuest.next()
  await save('old', 60_000)
  assert.equal(await onPhone.next(200), null)
  await save('newest', 0)
  s.clock.now += 1000
  await save('newest yet', 0)
  assert.ok(await onPhone.next())
  assert.equal(await onGuest.next(200), null)
})

test('listening needs a login and ends with it', async t => {
  const s = await startServer(t, { beatMs: 50 })
  assert.equal((await s.call('GET', '/events')).status, 401)
  const [a, b] = [await s.login(), await s.login()]
  const first = await listen(t, s, a), second = await listen(t, s, b)
  await s.call('POST', '/logout', { token: a })
  assert.ok(await first.ended(), 'logged out')
  assert.equal(await second.ended(200), false)
  await s.accounts.setPassword('anna', 'another password') // the admin command does this from another process
  assert.ok(await second.ended(), 'password changed')
})
