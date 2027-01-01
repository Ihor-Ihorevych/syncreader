import test from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { NOTHING_MORE, startServer, sha256 } from './helpers.js'

const filesIn = (s, folder) => existsSync(join(s.dir, folder)) ? readdirSync(join(s.dir, folder)) : []
const bytesOf = async res => Buffer.from(await res.arrayBuffer())

test('a book uploaded on one device downloads unchanged on another', async t => {
  const s = await startServer(t)
  const data = randomBytes(3_000_000)
  assert.equal((await s.upload(await s.login('anna', 'PC'), data, 'Кобзар.fb2')).status, 201)
  const phone = await s.login('anna', 'Phone')
  assert.deepEqual(await s.library(phone), {
    books: [{ id: sha256(data), name: 'Кобзар.fb2', size: 3_000_000, addedAt: s.clock.now, from: null, position: null, readers: [] }],
    deleted: [], ...NOTHING_MORE,
  })
  const res = await s.call('GET', `/books/${sha256(data)}`, { token: phone })
  assert.equal(res.headers.get('content-length'), '3000000')
  assert.ok((await bytesOf(res)).equals(data))
})

test('uploading the same file again changes nothing', async t => {
  const s = await startServer(t), token = await s.login()
  await s.upload(token, 'text', 'first.txt')
  assert.equal((await s.upload(token, 'text', 'renamed.txt')).status, 200)
  const { books } = await s.library(token)
  assert.deepEqual(books.map(b => b.name), ['first.txt'])
  assert.equal(filesIn(s, 'books').length, 1)
  assert.deepEqual(filesIn(s, 'tmp'), [])
})

test('two devices uploading the same book at once both succeed', async t => {
  const s = await startServer(t), token = await s.login()
  const data = randomBytes(2_000_000)
  const statuses = (await Promise.all([1, 2, 3].map(() => s.upload(token, data)))).map(r => r.status)
  assert.deepEqual(statuses.sort(), [200, 200, 201])
  assert.equal((await s.library(token)).books.length, 1)
  assert.deepEqual(filesIn(s, 'tmp'), [])
})

test('content that does not match its id is refused', async t => {
  const s = await startServer(t), token = await s.login()
  const res = await s.call('PUT', `/books/${sha256('real')}?name=a.txt`, { token, body: 'fake' })
  assert.equal(res.status, 400)
  assert.deepEqual((await s.library(token)).books, [])
  assert.deepEqual([...filesIn(s, 'books'), ...filesIn(s, 'tmp')], [])
})

test('an upload cut off halfway leaves nothing behind and can be retried', async t => {
  const s = await startServer(t), token = await s.login()
  const data = randomBytes(1_000_000)
  let started = false
  await new Promise(resolve => {
    const req = request({
      port: s.port, host: '127.0.0.1', method: 'PUT', path: `/api/books/${sha256(data)}?name=a.pdf`,
      headers: { authorization: `Bearer ${token}`, 'content-length': data.length },
    })
    req.on('error', resolve).on('close', resolve)
    req.write(data.subarray(0, 500_000), async () => {
      // cut the connection only once the server has really started storing the file
      for (let i = 0; !filesIn(s, 'tmp').length && i < 400; i++) await sleep(5)
      started = filesIn(s, 'tmp').length > 0
      req.destroy(new Error('connection lost'))
    })
  })
  assert.ok(started)
  for (let i = 0; filesIn(s, 'tmp').length && i < 200; i++) await sleep(10)
  assert.deepEqual([...filesIn(s, 'books'), ...filesIn(s, 'tmp')], [])
  assert.deepEqual((await s.library(token)).books, [])
  assert.equal((await s.upload(token, data)).status, 201)
})

test('a book over the size limit is refused', async t => {
  const s = await startServer(t, { maxBook: 1000 }), token = await s.login()
  assert.equal((await s.upload(token, Buffer.alloc(1000))).status, 201)
  assert.equal((await s.upload(token, Buffer.alloc(1001))).status, 413)
  // no declared length, so the limit has to be enforced while receiving
  const body = new Blob([Buffer.alloc(5000)]).stream()
  const res = await fetch(`${s.url}/books/${sha256(Buffer.alloc(5000))}?name=a.txt`, {
    method: 'PUT', body, duplex: 'half', headers: { authorization: `Bearer ${token}` },
  })
  assert.equal(res.status, 413)
  assert.deepEqual(filesIn(s, 'tmp'), [])
})

test('file names stay readable but never act as paths', async t => {
  const s = await startServer(t), token = await s.login()
  await s.upload(token, 'one', '../../etc/Війна "і" мир.fb2')
  await s.upload(token, 'two', 'C:\\Books\\a\u0000b\n.txt')
  assert.deepEqual((await s.library(token)).books.map(b => b.name).sort(), ['ab.txt', 'Війна "і" мир.fb2'])
  for (const name of ['', '  ', 'folder/', 'x'.repeat(256)])
    assert.equal((await s.upload(token, 'three', name)).status, 400, JSON.stringify(name))
  assert.equal((await s.call('GET', '/books/..%2Fsyncreader.db', { token })).status, 404)
})

test('accounts do not see each other, even when they share a file', async t => {
  const s = await startServer(t)
  const anna = await s.login('anna'), guest = await s.login('guest')
  const path = `/books/${sha256('shared')}`
  await s.upload(anna, 'shared')
  assert.equal((await s.call('GET', path, { token: guest })).status, 404)
  assert.equal((await s.call('DELETE', path, { token: guest })).status, 404)
  assert.equal((await s.call('GET', path)).status, 401)
  await s.upload(guest, 'shared')
  assert.equal(filesIn(s, 'books').length, 1)
  assert.equal((await s.call('DELETE', path, { token: anna })).status, 204)
  assert.equal((await s.call('GET', path, { token: anna })).status, 404)
  assert.equal(await (await s.call('GET', path, { token: guest })).text(), 'shared')
})

test('deleting everywhere removes the file and tells the other devices', async t => {
  const s = await startServer(t), token = await s.login()
  const id = sha256('text')
  await s.upload(token, 'text')
  assert.equal((await s.call('DELETE', `/books/${id}`, { token })).status, 204)
  assert.deepEqual(await s.library(token), { books: [], deleted: [id], ...NOTHING_MORE })
  assert.deepEqual(filesIn(s, 'books'), [])
  assert.equal((await s.call('DELETE', `/books/${id}`, { token })).status, 404)
  assert.equal((await s.upload(token, 'text', 'again.txt')).status, 201)
  const { books, deleted } = await s.library(token)
  assert.deepEqual([books[0].name, deleted], ['again.txt', []])
  assert.equal((await s.call('GET', `/books/${id}`, { token })).status, 200)
})
