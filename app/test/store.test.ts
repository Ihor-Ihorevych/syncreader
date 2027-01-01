import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Store } from '../src/store.ts'

test('keeps books in a private Safari window, which refuses to store a Blob', async t => {
  const put = IDBObjectStore.prototype.put
  t.after(() => { IDBObjectStore.prototype.put = put })
  IDBObjectStore.prototype.put = function (value, key) {
    if (value instanceof Blob) throw new DOMException('Error preparing Blob/File data', 'UnknownError')
    return put.call(this, value, key)
  }
  const store = await Store.open('private')
  t.after(() => store.close())
  await store.add({ id: 'a', name: 'a.txt', kind: 'txt' }, new Blob(['text']), new Blob(['<svg/>'], { type: 'image/svg+xml' }))
  assert.equal(await (await store.file('a'))!.text(), 'text')
  const cover = (await store.cover('a'))!
  assert.deepEqual([cover.type, await cover.text()], ['image/svg+xml', '<svg/>'])
  assert.equal(await store.file('b'), undefined)
})
