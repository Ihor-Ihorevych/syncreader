import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Accounts } from '../src/accounts.js'
import { PASSWORD, sha256, startServer } from './helpers.js'

const BOOK = sha256('text')
const draft = (more = {}) => ({ book: BOOK, locator: 'epubcfi(/6/4!/4/2,/1:0,/1:9)', fraction: 0.62, quote: 'Some text', text: 'Look!', color: 'yellow', ageMs: 0, ...more })

async function setup(t) {
  const s = await startServer(t)
  await new Accounts(s.db).create('Петро', PASSWORD)
  const anna = await s.login('anna'), guest = await s.login('guest'), petro = await s.login('Петро')
  const at = (path, name) => `${path}/friends/${encodeURIComponent(name)}`
  const put = (token, id, json) => s.call('PUT', `/notes/${id}`, { token, json })
  const notes = async token => (await s.call('GET', '/notes', { token })).json()
  const befriend = async (token, name, other, otherName) => {
    await s.call('PUT', at('', name), { token }); await s.call('PUT', at('', otherName), { token: other })
  }
  const share = (token, id, name) => s.call('PUT', at(`/notes/${id}`, name), { token })
  const unshare = (token, id, name) => s.call('DELETE', at(`/notes/${id}`, name), { token })
  const reply = (token, id, text, replyId = randomUUID()) => s.call('PUT', `/notes/${id}/replies/${replyId}`, { token, json: { text, ageMs: 0 } })
  return { ...s, anna, guest, petro, put, notes, befriend, share, unshare, reply, id: randomUUID() }
}

test('a note reaches the account\'s other devices, and the library says when there is something new', async t => {
  const s = await setup(t)
  const before = (await s.library(s.anna)).notes
  const res = await s.put(s.anna, s.id, draft())
  assert.equal(res.status, 200)
  const expected = { id: s.id, book: BOOK, locator: draft().locator, fraction: 0.62, quote: 'Some text', text: 'Look!', color: 'yellow', editedAt: s.clock.now, by: null, sharedWith: [], replies: [] }
  assert.deepEqual(await res.json(), { accepted: true, note: expected })
  const { rev, ...rest } = await s.notes(s.anna)
  assert.deepEqual(rest, { notes: [expected], deleted: [] })
  assert.notEqual(rev, before)
  assert.equal((await s.library(s.anna)).notes, rev)
  assert.deepEqual((await s.notes(s.guest)).notes, [])
})

test('the latest edit wins, however late it arrives', async t => {
  const s = await setup(t)
  await s.put(s.anna, s.id, draft({ text: 'written an hour ago', ageMs: 3_600_000 }))
  await s.put(s.anna, s.id, draft({ text: 'newest', ageMs: 60_000 }))
  const late = await (await s.put(s.anna, s.id, draft({ text: 'older', ageMs: 1_800_000 }))).json()
  assert.equal(late.accepted, false)
  assert.equal(late.note.text, 'newest')
  assert.equal((await s.notes(s.anna)).notes[0].text, 'newest')
})

test('a deleted note stays deleted, and its words are gone from the server', async t => {
  const s = await setup(t)
  await s.put(s.anna, s.id, draft({ text: 'secret words' }))
  assert.equal((await s.call('DELETE', `/notes/${s.id}`, { token: s.anna })).status, 204)
  assert.deepEqual(await (await s.put(s.anna, s.id, draft())).json(), { accepted: false, note: null })
  const { notes, deleted } = await s.notes(s.anna)
  assert.deepEqual([notes, deleted], [[], [s.id]])
  assert.doesNotMatch(JSON.stringify(s.db.prepare('SELECT * FROM notes').all()), /secret words|Some text/)
  assert.equal((await s.call('DELETE', `/notes/${randomUUID()}`, { token: s.anna })).status, 404)
})

test('only a friend it was shared with sees a note, and gets the book too', async t => {
  const s = await setup(t)
  await s.upload(s.anna, 'text')
  await s.put(s.anna, s.id, draft())
  const other = randomUUID()
  await s.put(s.anna, other, draft({ text: 'private' }))
  assert.equal((await s.share(s.anna, s.id, 'guest')).status, 403)
  await s.befriend(s.anna, 'guest', s.guest, 'anna')
  await s.befriend(s.anna, 'Петро', s.petro, 'anna')
  const rev = (await s.library(s.guest)).notes
  assert.equal((await s.share(s.anna, s.id, 'guest')).status, 204)
  assert.notEqual((await s.library(s.guest)).notes, rev)
  assert.deepEqual((await s.library(s.guest)).books.map(b => [b.id, b.from]), [[BOOK, 'anna']])
  const { notes } = await s.notes(s.guest)
  assert.equal(notes.length, 1)
  assert.deepEqual([notes[0].by, notes[0].text, notes[0].sharedWith], ['anna', 'Look!', []])
  assert.deepEqual((await s.notes(s.petro)).notes, [])
  assert.deepEqual((await s.notes(s.anna)).notes.find(n => n.id === s.id).sharedWith, ['guest'])

  // Everyone who can see it is told who else can.
  await s.share(s.anna, s.id, 'Петро')
  assert.deepEqual((await s.notes(s.guest)).notes[0].sharedWith, ['Петро'])
})

test('edits reach the friend, and it can be taken back, deleted, or ended with the friendship', async t => {
  const s = await setup(t)
  await s.upload(s.anna, 'text')
  await s.befriend(s.anna, 'guest', s.guest, 'anna')
  const seen = async () => (await s.notes(s.guest)).notes.map(n => n.text)
  await s.put(s.anna, s.id, draft()); await s.share(s.anna, s.id, 'guest')
  s.clock.now += 1000
  await s.put(s.anna, s.id, draft({ text: 'Changed' }))
  assert.deepEqual(await seen(), ['Changed'])
  assert.equal((await s.unshare(s.anna, s.id, 'guest')).status, 204)
  assert.deepEqual(await seen(), [])
  await s.share(s.anna, s.id, 'guest')
  await s.call('DELETE', '/friends/anna', { token: s.guest })
  assert.deepEqual(await seen(), [])
  await s.befriend(s.anna, 'guest', s.guest, 'anna')
  assert.deepEqual(await seen(), []) // friends again, but it would have to be shared again
  await s.share(s.anna, s.id, 'guest')
  await s.call('DELETE', `/notes/${s.id}`, { token: s.anna })
  assert.deepEqual(await seen(), [])
})

test('both sides can reply, and take back only their own words', async t => {
  const s = await setup(t)
  await s.upload(s.anna, 'text')
  await s.befriend(s.anna, 'guest', s.guest, 'anna')
  await s.put(s.anna, s.id, draft())
  assert.equal((await s.reply(s.guest, s.id, 'hi')).status, 404)
  await s.share(s.anna, s.id, 'guest')
  const first = randomUUID()
  assert.equal((await s.reply(s.guest, s.id, 'Great', first)).status, 204)
  assert.equal((await s.reply(s.guest, s.id, 'Great', first)).status, 204) // sent twice after a lost answer
  s.clock.now += 1000
  await s.reply(s.anna, s.id, 'Right?')
  const thread = async token => (await s.notes(token)).notes[0].replies.map(r => [r.by, r.text])
  assert.deepEqual(await thread(s.anna), [['guest', 'Great'], [null, 'Right?']])
  assert.deepEqual(await thread(s.guest), [[null, 'Great'], ['anna', 'Right?']])
  const remove = token => s.call('DELETE', `/notes/${s.id}/replies/${first}`, { token })
  assert.equal((await remove(s.anna)).status, 404)
  assert.equal((await remove(s.guest)).status, 204)
  assert.deepEqual(await thread(s.anna), [[null, 'Right?']])
})

test('nobody can change, delete or share someone else\'s note', async t => {
  const s = await setup(t)
  await s.upload(s.anna, 'text')
  await s.befriend(s.anna, 'guest', s.guest, 'anna')
  await s.befriend(s.petro, 'guest', s.guest, 'Петро')
  await s.put(s.anna, s.id, draft()); await s.share(s.anna, s.id, 'guest')
  s.clock.now += 1000
  assert.equal((await s.put(s.guest, s.id, draft({ text: 'hacked' }))).status, 404)
  assert.equal((await s.call('DELETE', `/notes/${s.id}`, { token: s.guest })).status, 404)
  assert.equal((await s.share(s.guest, s.id, 'Петро')).status, 404)
  assert.equal((await s.notes(s.anna)).notes[0].text, 'Look!')
})

test('a bookmark is kept like a note, but cannot be shared', async t => {
  const s = await setup(t)
  await s.upload(s.anna, 'text')
  await s.befriend(s.anna, 'guest', s.guest, 'anna')
  assert.equal((await s.put(s.anna, s.id, draft({ color: 'bookmark', quote: '' }))).status, 200)
  assert.equal((await s.notes(s.anna)).notes[0].color, 'bookmark')
  assert.equal((await s.share(s.anna, s.id, 'guest')).status, 404)
  assert.deepEqual((await s.notes(s.guest)).notes, [])
})

test('refuses notes that make no sense', async t => {
  const s = await setup(t)
  for (const wrong of [{ book: 'x' }, { locator: '' }, { fraction: 2 }, { quote: 5 }, { text: 'x'.repeat(10_001) }, { color: 'red;}' }, { ageMs: -1 }])
    assert.equal((await s.put(s.anna, s.id, draft(wrong))).status, 400, JSON.stringify(wrong).slice(0, 60))
  assert.equal((await s.put(s.anna, 'not-an-id', draft())).status, 404)
  await s.put(s.anna, s.id, draft())
  assert.equal((await s.reply(s.anna, s.id, ' ')).status, 400)
})

test('friends see each other\'s progress only while both have it on', async t => {
  const s = await setup(t)
  await s.upload(s.anna, 'text'); await s.upload(s.guest, 'text')
  await s.befriend(s.anna, 'guest', s.guest, 'anna')
  await s.call('PUT', `/positions/${BOOK}`, { token: s.guest, json: { locator: 'a', fraction: 0.45, ageMs: 0 } })
  const turn = (token, on) => s.call(on ? 'PUT' : 'DELETE', '/progress', { token })
  const seen = async token => { const { books, progress } = await s.library(token); return [progress, books[0].readers] }
  assert.deepEqual(await seen(s.anna), [false, []])
  assert.equal((await turn(s.anna, true)).status, 204)
  assert.deepEqual(await seen(s.anna), [true, []])
  await turn(s.guest, true)
  assert.deepEqual(await seen(s.anna), [true, [{ name: 'guest', fraction: 0.45 }]])
  assert.deepEqual(await seen(s.guest), [true, []]) // anna has not started
  await turn(s.anna, false)
  assert.deepEqual(await seen(s.anna), [false, []])
  await turn(s.anna, true)
  await s.call('DELETE', `/books/${BOOK}`, { token: s.guest })
  assert.deepEqual(await seen(s.anna), [true, []])
  await s.upload(s.guest, 'text')
  await s.call('DELETE', '/friends/guest', { token: s.anna })
  assert.deepEqual(await seen(s.anna), [true, []])
})
