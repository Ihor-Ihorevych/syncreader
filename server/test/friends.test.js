import test from 'node:test'
import assert from 'node:assert/strict'
import { NO_FRIENDS as NONE, sha256, startServer } from './helpers.js'

const BOOK = 'a book'
const ID = sha256(BOOK)

async function setup(t) {
  const server = await startServer(t)
  await server.accounts.create('Оля', 'correct horse')
  const person = async name => {
    const token = await server.login(name)
    const path = other => `/friends/${encodeURIComponent(other)}`
    return {
      token,
      invite: other => server.call('PUT', path(other), { token }),
      remove: other => server.call('DELETE', path(other), { token }),
      share: (other, id = ID) => server.call('PUT', `/books/${id}/friends/${encodeURIComponent(other)}`, { token }),
      friends: async () => (await server.library(token)).friends,
      books: async () => (await server.library(token)).books,
    }
  }
  return { server, anna: await person('anna'), guest: await person('guest'), olya: await person('Оля') }
}

async function friends(t) {
  const all = await setup(t)
  await all.anna.invite('guest'); await all.guest.invite('anna')
  await all.server.upload(all.anna.token, BOOK, 'Alice.epub')
  return all
}

test('an invitation reaches the other person, who can accept it', async t => {
  const { anna, guest } = await setup(t)
  const res = await anna.invite('GUEST')
  assert.deepEqual([res.status, await res.json()], [200, { username: 'guest', friends: false }])
  assert.deepEqual(await anna.friends(), { ...NONE, sent: ['guest'] })
  assert.deepEqual(await guest.friends(), { ...NONE, received: ['anna'] })
  await anna.invite('guest') // once more changes nothing
  assert.deepEqual(await guest.friends(), { ...NONE, received: ['anna'] })
  assert.deepEqual(await (await guest.invite('anna')).json(), { username: 'anna', friends: true })
  for (const [person, other] of [[anna, 'guest'], [guest, 'anna']])
    assert.deepEqual(await person.friends(), { ...NONE, friends: [other] })
})

test('names in any alphabet are found, unknown ones and your own are explained', async t => {
  const { anna, olya } = await setup(t)
  assert.equal((await anna.invite('Оля')).status, 200)
  assert.deepEqual(await olya.friends(), { ...NONE, received: ['anna'] })
  const missing = await anna.invite('nobody')
  assert.deepEqual([missing.status, await missing.json()], [404, { error: 'No one called "nobody" is on this server' }])
  assert.equal((await anna.invite('anna')).status, 400)
  assert.equal((await anna.invite('%')).status, 404)
})

test('an invitation can be declined or taken back, and a friendship ended by either', async t => {
  const { anna, guest } = await setup(t)
  await anna.invite('guest')
  assert.equal((await guest.remove('anna')).status, 204)
  await anna.invite('guest')
  assert.equal((await anna.remove('guest')).status, 204)
  assert.deepEqual([await anna.friends(), await guest.friends()], [NONE, NONE])
  await anna.invite('guest'); await guest.invite('anna')
  assert.equal((await anna.remove('guest')).status, 204)
  assert.deepEqual([await anna.friends(), await guest.friends()], [NONE, NONE])
  assert.equal((await anna.remove('guest')).status, 404)
})

test('a shared book is in the friend\'s library, with a place of its own', async t => {
  const { server, anna, guest } = await friends(t)
  await server.call('PUT', `/positions/${ID}`, { token: anna.token, json: { locator: 'x', fraction: 0.5, ageMs: 0 } })
  assert.equal((await anna.share('guest')).status, 204)
  const [book] = await guest.books()
  assert.deepEqual([book.name, book.size, book.from, book.position], ['Alice.epub', BOOK.length, 'anna', null])
  assert.equal(await (await server.call('GET', `/books/${ID}`, { token: guest.token })).text(), BOOK)
  assert.equal((await anna.books())[0].from, null)
})

test('each keeps the book when the other deletes it or the friendship ends', async t => {
  const { server, anna, guest } = await friends(t)
  await anna.share('guest')
  await anna.remove('guest')
  await server.call('DELETE', `/books/${ID}`, { token: anna.token })
  assert.equal(await (await server.call('GET', `/books/${ID}`, { token: guest.token })).text(), BOOK)
  await server.call('DELETE', `/books/${ID}`, { token: guest.token })
  assert.equal((await server.call('GET', `/books/${ID}`, { token: guest.token })).status, 404)
})

test('a book the friend deleted can be shared again, and one they already had stays theirs', async t => {
  const { server, anna, guest } = await friends(t)
  await server.upload(guest.token, BOOK, 'mine.epub')
  assert.equal((await anna.share('guest')).status, 204)
  assert.deepEqual((await guest.books()).map(b => [b.name, b.from]), [['mine.epub', null]])
  await server.call('DELETE', `/books/${ID}`, { token: guest.token })
  await anna.share('guest')
  assert.deepEqual((await guest.books()).map(b => [b.name, b.from]), [['Alice.epub', 'anna']])
  await server.call('DELETE', `/books/${ID}`, { token: guest.token })
  await server.upload(guest.token, BOOK, 'mine.epub')
  assert.equal((await guest.books())[0].from, null)
})

test('only friends can be given books, and only books you have', async t => {
  const { server, anna, guest, olya } = await friends(t)
  await anna.invite('Оля')
  assert.equal((await anna.share('Оля')).status, 403, 'not accepted yet')
  assert.equal((await olya.share('anna')).status, 403)
  assert.equal((await anna.share('nobody')).status, 403)
  assert.equal((await guest.share('anna')).status, 404, 'guest does not have this book')
  assert.deepEqual([(await olya.books()).length, (await guest.books()).length], [0, 0])
  await server.call('DELETE', `/books/${ID}`, { token: anna.token })
  assert.equal((await anna.share('guest')).status, 404)
})

test('the other person hears about invitations and shared books at once', async t => {
  const { server, anna, guest } = await friends(t)
  const stop = new AbortController()
  t.after(() => stop.abort())
  const res = await fetch(`${server.url}/events`, { headers: { authorization: `Bearer ${guest.token}` }, signal: stop.signal })
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  await reader.read()
  for (const act of [() => anna.share('guest'), () => anna.remove('guest'), () => anna.invite('guest')]) {
    await act()
    assert.match((await reader.read()).value, /changed/)
  }
})

test('names cannot be collected by trying many', async t => {
  const { anna } = await setup(t)
  const answers = []
  for (let i = 0; i < 31; i++) answers.push((await anna.invite(`name${i}`)).status)
  assert.deepEqual(answers.slice(-2), [404, 429])
})
