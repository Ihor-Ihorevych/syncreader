import 'fake-indexeddb/auto'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
// @ts-ignore: the server is plain JavaScript
import { PASSWORD, sha256, startServer } from '../../server/test/helpers.js'
import { Api } from '../src/api.ts'
import { Notes, NoteStore, type Note } from '../src/notes.ts'

const BOOK = sha256('text')
const draft = { book: BOOK, locator: 'epubcfi(/6/4!/4/2,/1:0,/1:9)', fraction: 0.5, quote: 'Some text', text: 'Look!', color: 'yellow' as const }
let count = 0

async function setup(t: TestContext) {
  const server = await startServer(t, { now: undefined })
  async function device(user: string) {
    const api = new Api(server.url.replace('/api', ''))
    await api.login(user, PASSWORD, 'PC')
    const store = await NoteStore.open(`notes-${++count}`)
    t.after(() => store.close())
    const news: string[] = []
    const notes = new Notes(store, api, { onNews: (note, what) => news.push(`${what} ${note.by}: ${note.text}`) })
    const sync = async () => notes.exchange((await api.library()).notes)
    const all = async () => (await notes.list(BOOK)).map(n => n.text)
    return { api, store, notes, news, sync, all }
  }
  return { server, device }
}

test('notes written offline on two devices all arrive, and the latest edit of the same one wins', async t => {
  const { device } = await setup(t)
  const pc = await device('anna'), phone = await device('anna')
  const first = await pc.notes.add(draft)
  await pc.sync(); await phone.sync()
  assert.deepEqual(await phone.all(), ['Look!'])

  await phone.notes.edit(first.id, { text: 'from the phone' })
  await new Promise(r => setTimeout(r, 400))
  await pc.notes.edit(first.id, { text: 'from the PC, later' })
  await pc.notes.add({ ...draft, text: 'second', fraction: 0.7 })
  await phone.notes.add({ ...draft, text: 'third', fraction: 0.9 })
  await pc.sync(); await phone.sync(); await pc.sync()
  for (const d of [pc, phone]) {
    assert.deepEqual(await d.all(), ['from the PC, later', 'second', 'third'])
    assert.ok((await d.store.all()).every(n => !n.pending))
  }
})

test('deleting offline wins over an edit elsewhere, and is gone everywhere', async t => {
  const { device } = await setup(t)
  const pc = await device('anna'), phone = await device('anna')
  const { id } = await pc.notes.add(draft)
  await pc.sync(); await phone.sync()
  await pc.notes.remove(id)
  assert.deepEqual(await pc.all(), [])
  await phone.notes.edit(id, { text: 'changed' })
  await pc.sync(); await phone.sync()
  assert.deepEqual(await phone.all(), [])
  assert.deepEqual([await pc.store.all(), await phone.store.all()], [[], []])
  // One that the server never heard of just goes.
  const other = await pc.notes.add(draft)
  await pc.notes.remove(other.id)
  await pc.sync()
  assert.deepEqual(await pc.store.all(), [])
})

test('an edit made while the last one is on its way is not lost', async t => {
  const { device } = await setup(t)
  const pc = await device('anna')
  const { id } = await pc.notes.add(draft)
  const real = pc.api.saveNote.bind(pc.api)
  pc.api.saveNote = async note => {
    pc.api.saveNote = real
    const answer = await real(note)
    await pc.notes.edit(id, { text: 'typed meanwhile' })
    return answer
  }
  await pc.sync()
  assert.deepEqual(await pc.all(), ['typed meanwhile'])
  await pc.sync()
  assert.equal((await pc.api.notes()).notes[0].text, 'typed meanwhile')
})

test('notes that a restored server has lost are sent again', async t => {
  const { server, device } = await setup(t)
  const pc = await device('anna')
  await pc.notes.add(draft)
  await pc.sync()
  server.db.exec('DELETE FROM notes; DELETE FROM note_revs')
  await pc.sync(); await pc.sync()
  assert.equal((await pc.api.notes()).notes.length, 1)
})

test('a shared note and its replies are announced once, and replies can be written offline', async t => {
  const { server, device } = await setup(t)
  const anna = await device('anna'), guest = await device('guest')
  await anna.api.upload(BOOK, 'book.txt', new Blob(['text']))
  await anna.api.invite('guest'); await guest.api.invite('anna')
  await anna.sync(); await guest.sync()
  const { id } = await anna.notes.add(draft)
  await anna.notes.share(id, 'guest') // sends the note first
  assert.deepEqual((await anna.store.get(id))!.sharedWith, ['guest'])
  await guest.sync(); await guest.sync()
  assert.deepEqual(guest.news, ['note anna: Look!'])
  const theirs = (await guest.store.get(id)) as Note
  assert.deepEqual([theirs.by, theirs.unread], ['anna', true])
  await guest.notes.seen([id])
  assert.equal((await guest.store.get(id))!.unread, false)

  await guest.notes.reply(id, 'Great')
  assert.deepEqual((await guest.store.get(id))!.replies.map(r => [r.by, r.text]), [[null, 'Great']])
  await guest.sync(); await anna.sync(); await anna.sync()
  assert.deepEqual(anna.news, ['reply null: Look!'])
  const reply = (await anna.store.get(id))!.replies[0]
  assert.deepEqual([reply.by, reply.text], ['guest', 'Great'])
  await guest.notes.removeReply(id, (await guest.store.get(id))!.replies[0].id)
  await guest.sync(); await anna.sync()
  assert.deepEqual((await anna.store.get(id))!.replies, [])
  assert.equal(server.db.prepare('SELECT count(*) n FROM note_replies').get().n, 0)

  await anna.notes.unshare(id, 'guest')
  await guest.sync()
  assert.deepEqual(await guest.store.all(), [])
})

test('a new device does not announce everything that was ever shared', async t => {
  const { device } = await setup(t)
  const anna = await device('anna'), guest = await device('guest')
  await anna.api.upload(BOOK, 'book.txt', new Blob(['text']))
  await anna.api.invite('guest'); await guest.api.invite('anna')
  const { id } = await anna.notes.add(draft)
  await anna.notes.share(id, 'guest')
  await guest.sync()
  assert.deepEqual(guest.news, [])
  assert.equal((await guest.store.get(id))!.unread, false)
})

test('works without sync on an older server', async t => {
  const { device } = await setup(t)
  const pc = await device('anna')
  await pc.notes.add(draft)
  await pc.notes.exchange(undefined)
  assert.equal(pc.notes.synced, false)
  assert.deepEqual(await pc.all(), ['Look!'])
})
