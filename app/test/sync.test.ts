import 'fake-indexeddb/auto'
import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
// @ts-ignore: the server is plain JavaScript
import { startServer, sha256, PASSWORD } from '../../server/test/helpers.js'
import { Api, AuthError } from '../src/api.ts'
import { Store, type Book } from '../src/store.ts'
import { Sync, type PlaceEvent } from '../src/sync.ts'

const ID = sha256('text')
let databases = 0

async function setup(t: TestContext) {
  const server = await startServer(t, { now: undefined })
  /** One device: its own local database, and a switch that cuts its connection. */
  async function device(name: string) {
    const api = new Api(server.url.replace('/api', ''))
    await api.login('anna', PASSWORD, name)
    const store = await Store.open(`test-${databases++}`)
    t.after(() => store.close())
    const events: PlaceEvent[] = []
    const link = { up: true }
    const real = api.fetch
    api.fetch = (...args) => link.up ? real(...args) : Promise.reject(new TypeError('Failed to fetch'))
    const sync = new Sync(store, api, { onPlace: e => events.push(e) })
    const add = (text = 'text', name = 'book.txt') => store.add({ id: sha256(text), kind: 'txt', name }, new Blob([text]))
    const read = (locator: string, fraction = 0.5) => store.savePlace(ID, { locator, fraction }, name)
    const place = async () => (await store.get(ID))?.place?.locator
    const both = async () => { await sync.refresh(); await sync.transfer(); return sync.status }
    return { api, store, sync, events, link, add, read, place, both }
  }
  return { server, pc: await device('PC'), phone: await device('Phone') }
}

test('a book and place from the PC reach the phone', async t => {
  const { pc, phone } = await setup(t)
  await pc.add(); await pc.read('page 5')
  assert.equal(await pc.both(), 'synced')
  await phone.both()
  const book = await phone.store.get(ID) as Book
  assert.deepEqual([book.name, book.hasFile, book.onServer, book.place?.locator, book.place?.device],
    ['book.txt', false, true, 'page 5', 'PC'])
  await phone.sync.download(ID)
  assert.equal(await (await phone.store.file(ID))!.text(), 'text')
  assert.equal((await phone.store.get(ID))!.hasFile, true)
})

test('other devices see the title before they have the book, whatever the file is called', async t => {
  const { pc, phone } = await setup(t)
  await pc.store.add({ id: ID, kind: 'fb2', name: '00123.fb2.zip', title: 'Война/мир', author: null }, new Blob(['text']))
  await pc.both(); await phone.both()
  assert.equal((await phone.store.get(ID))!.name, 'Война-мир.fb2.zip')
  await pc.both()
  assert.equal((await pc.store.get(ID))!.title, 'Война/мир')
  await pc.store.add({ id: sha256('long'), kind: 'txt', name: 'long.txt', title: 'я'.repeat(400), author: null }, new Blob(['long']))
  await pc.both()
  assert.equal(pc.sync.problems.size, 0)
})

test('offline reading is kept and sent later', async t => {
  const { pc, phone } = await setup(t)
  await pc.add(); await pc.both(); await phone.both()
  phone.link.up = false
  await phone.read('on the bus')
  assert.equal(await phone.both(), 'offline')
  assert.equal(await phone.place(), 'on the bus')
  phone.link.up = true
  assert.equal(await phone.both(), 'synced')
  await pc.both()
  assert.equal(await pc.place(), 'on the bus')
  assert.deepEqual(pc.events.map(e => [e.type, e.place.device]), [['moved', 'Phone']])
})

test('old offline reading gives way to newer reading elsewhere', async t => {
  const { pc, phone } = await setup(t)
  await pc.add(); await pc.both(); await phone.both()
  phone.link.up = false
  await phone.read('older')
  await new Promise(r => setTimeout(r, 30))
  await pc.read('newer'); await pc.both()
  phone.link.up = true
  await phone.both()
  assert.equal(await phone.place(), 'newer')
  assert.deepEqual(phone.events.map(e => [e.type, e.place.locator]), [['moved', 'newer']])
  await pc.both()
  assert.equal(await pc.place(), 'newer')
})

test('turning a page before the check returns keeps it, but offers the other place', async t => {
  const { pc, phone } = await setup(t)
  await pc.add(); await pc.read('start'); await pc.both(); await phone.both()
  await phone.read('chapter 9'); await phone.both()
  await new Promise(r => setTimeout(r, 30))
  await pc.read('start, one page on')
  await pc.both()
  assert.equal(await pc.place(), 'start, one page on')
  assert.deepEqual(pc.events.map(e => [e.type, e.place.locator]), [['other', 'chapter 9']])
  await pc.both()
  assert.equal(pc.events.length, 1)
})

test('a page turned while its predecessor is being sent is not lost', async t => {
  const { pc, phone } = await setup(t)
  await pc.add(); await pc.both(); await pc.read('one')
  const real = pc.api.fetch
  pc.api.fetch = async (...args) => {
    const res = await real(...args)
    if (String(args[0]).includes('/positions/')) { pc.api.fetch = real; await pc.read('two') }
    return res
  }
  await pc.both()
  assert.equal(await pc.place(), 'two')
  await pc.both(); await phone.both()
  assert.equal(await phone.place(), 'two')
})

test('syncing with nothing new raises no events and sends nothing', async t => {
  const { pc } = await setup(t)
  await pc.add(); await pc.read('here'); await pc.both()
  const methods: string[] = []
  const real = pc.api.fetch
  pc.api.fetch = (url, init) => { methods.push(init?.method ?? 'GET'); return real(url, init) }
  await pc.both()
  assert.deepEqual(methods, ['GET'])
  assert.deepEqual(pc.events, [])
})

test('deleting everywhere, even offline, removes the book from both devices', async t => {
  const { pc, phone } = await setup(t)
  await pc.add(); await pc.both(); await phone.both(); await phone.sync.download(ID)
  pc.link.up = false
  await pc.store.deleteEverywhere(ID)
  assert.deepEqual(await pc.store.list(), [])
  await pc.both()
  pc.link.up = true
  await pc.both(); await phone.both()
  assert.equal(await phone.store.get(ID), undefined)
  assert.equal(await phone.store.file(ID), undefined)
  assert.equal(await pc.store.get(ID), undefined)
})

test('adding a deleted book again brings it back everywhere', async t => {
  const { pc, phone } = await setup(t)
  await pc.add(); await pc.both(); await phone.both()
  await pc.store.deleteEverywhere(ID); await pc.both()
  await pc.add('text', 'again.txt')
  await pc.both(); await phone.both()
  assert.equal((await pc.store.list())[0].name, 'again.txt')
  assert.equal((await phone.store.list())[0].name, 'again.txt')
})

test('removing from one device keeps the book on the server and its place', async t => {
  const { pc } = await setup(t)
  await pc.add(); await pc.read('here'); await pc.both()
  await pc.store.removeFile(ID)
  await pc.both()
  const book = (await pc.store.get(ID))!
  assert.deepEqual([book.hasFile, book.onServer, book.place?.locator], [false, true, 'here'])
  await pc.sync.download(ID)
  assert.equal(await (await pc.store.file(ID))!.text(), 'text')
})

test('a server restored from an old backup gets newer books and places back', async t => {
  const { server, pc } = await setup(t)
  await pc.add(); await pc.read('old'); await pc.both()
  await new Promise(r => setTimeout(r, 5))
  await pc.read('new'); await pc.add('second', 'second.txt'); await pc.both()
  server.db.exec(`DELETE FROM books WHERE name = 'second.txt'; UPDATE positions SET locator = 'old', read_at = read_at - 1000`)
  await pc.both(); await pc.both()
  assert.equal(await pc.place(), 'new')
  const { books } = await server.library(await server.login())
  assert.deepEqual(books.map((b: any) => b.name).sort(), ['book.txt', 'second.txt'])
  assert.equal(books.find((b: any) => b.id === ID).position.locator, 'new')
})

test('a book the server refuses does not block the others', async t => {
  const { pc } = await setup(t)
  await pc.add('bad', 'x'.repeat(300)); await pc.add()
  assert.equal(await pc.both(), 'synced')
  assert.equal((await pc.store.get(ID))!.onServer, true)
  assert.match(pc.sync.problems.get(sha256('bad'))!, /file name/)
})

test('a damaged download is refused', async t => {
  const { server, pc, phone } = await setup(t)
  await pc.add(); await pc.both(); await phone.both()
  const { writeFileSync } = await import('node:fs')
  writeFileSync(`${server.dir}/books/${ID}`, 'tex?')
  await assert.rejects(phone.sync.download(ID), /damaged/)
  assert.equal((await phone.store.get(ID))!.hasFile, false)
})

test('an ended session is reported, and local changes survive it', async t => {
  const { server, pc } = await setup(t)
  await pc.add(); await pc.both()
  await server.accounts.setPassword('anna', 'another password')
  await pc.read('kept')
  assert.equal(await pc.both(), 'signed-out')
  assert.equal(await pc.place(), 'kept')
  await assert.rejects(pc.api.login('anna', PASSWORD, 'PC'), AuthError)
  await pc.api.login('anna', 'another password', 'PC')
  assert.equal(await pc.both(), 'synced')
})

test('a book a friend shares is announced once, but not while this device is still catching up', async t => {
  const { server, pc } = await setup(t)
  const guest = new Api(server.url.replace('/api', ''))
  await guest.login('guest', PASSWORD, 'PC')
  const share = async (text: string) => { await guest.upload(sha256(text), `${text}.txt`, new Blob([text])); await guest.share(sha256(text), 'anna') }
  const shared: string[] = []
  const sync = new Sync(pc.store, pc.api, { onShared: book => shared.push(`${book.from}: ${book.name}`) })
  await guest.invite('anna')
  await pc.api.invite('guest')
  await share('before')
  await sync.refresh()
  assert.deepEqual(sync.friends, { friends: ['guest'], received: [], sent: [] })
  await share('after')
  await sync.refresh(); await sync.refresh()
  assert.deepEqual(shared, ['guest: after.txt'])
  assert.deepEqual((await pc.store.list()).map(b => b.from), ['guest', 'guest'])
})
