import test from 'node:test'
import assert from 'node:assert/strict'
import { get } from 'node:http'
import { NO_FRIENDS, startServer, INVITE, PASSWORD } from './helpers.js'

test('a login token opens the library', async t => {
  const s = await startServer(t)
  const res = await s.call('GET', '/library', { token: await s.login() })
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), { books: [], deleted: [], friends: NO_FRIENDS })
})

test('a wrong password and an unknown user get the same answer', async t => {
  const s = await startServer(t)
  const wrong = await s.call('POST', '/login', { json: { username: 'anna', password: 'wrong password', device: 'PC' } })
  const unknown = await s.call('POST', '/login', { json: { username: 'nobody', password: PASSWORD, device: 'PC' } })
  assert.equal(wrong.status, 401)
  assert.equal(unknown.status, 401)
  assert.deepEqual(await wrong.json(), await unknown.json())
})

test('usernames ignore letter case', async t => {
  const s = await startServer(t)
  assert.ok(await s.login('ANNA'))
  await assert.rejects(s.accounts.create('Anna', PASSWORD), /already exists/)
})

test('the library is closed without a valid token', async t => {
  const s = await startServer(t)
  assert.equal((await s.call('GET', '/library')).status, 401)
  assert.equal((await s.call('GET', '/library', { token: 'made-up' })).status, 401)
})

test('logging out ends only that device', async t => {
  const s = await startServer(t)
  const pc = await s.login('anna', 'PC'), phone = await s.login('anna', 'Phone')
  assert.equal((await s.call('POST', '/logout', { token: pc })).status, 204)
  assert.equal((await s.call('GET', '/library', { token: pc })).status, 401)
  assert.equal((await s.call('GET', '/library', { token: phone })).status, 200)
})

test('the 11th login attempt from one address is refused until 15 minutes pass', async t => {
  const s = await startServer(t)
  const attempt = password => s.call('POST', '/login', { json: { username: 'anna', password, device: 'PC' } })
  // sent together, so the limit cannot be beaten by parallel guesses
  const statuses = (await Promise.all(Array.from({ length: 10 }, () => attempt('wrong password')))).map(r => r.status)
  assert.deepEqual(statuses, Array(10).fill(401))
  assert.equal((await attempt(PASSWORD)).status, 429)
  s.clock.now += 15 * 60_000 + 1
  assert.equal((await attempt(PASSWORD)).status, 200)
})

test('behind the proxy, attempts are counted per visitor using the address the proxy added', async t => {
  const s = await startServer(t, { trustProxy: true })
  const attempt = forwarded => s.call('POST', '/login', {
    json: { username: 'guest', password: 'wrong password', device: 'PC' }, headers: { 'x-forwarded-for': forwarded },
  })
  for (let i = 0; i < 10; i++) await attempt(`1.1.1.${i}, 9.9.9.9`) // first part is forged by the visitor
  assert.equal((await attempt('1.1.1.99, 9.9.9.9')).status, 429)
  assert.equal((await attempt('8.8.8.8')).status, 401)
})

test('changing the password ends existing sessions', async t => {
  const s = await startServer(t)
  const token = await s.login()
  await s.accounts.setPassword('anna', 'a brand new one')
  assert.equal((await s.call('GET', '/library', { token })).status, 401)
  assert.equal((await s.call('POST', '/login', { json: { username: 'anna', password: 'a brand new one', device: 'PC' } })).status, 200)
})

test('short passwords and odd usernames are refused', async t => {
  const s = await startServer(t)
  await assert.rejects(s.accounts.create('new', 'abc'), /at least 4/)
  await s.accounts.create('pin', '2580')
  await assert.rejects(s.accounts.create('a b', PASSWORD), /username/i)
  await assert.rejects(s.accounts.setPassword('nobody', PASSWORD), /no account/i)
})

test('passwords and tokens are not stored readably', async t => {
  const s = await startServer(t)
  const token = await s.login()
  const stored = JSON.stringify([s.db.prepare('SELECT * FROM users').all(), s.db.prepare('SELECT * FROM sessions').all()])
  assert.ok(!stored.includes(PASSWORD))
  assert.ok(!stored.includes(token))
})

test('malformed requests get a 400 and unknown routes a 404', async t => {
  const s = await startServer(t)
  assert.equal((await s.call('POST', '/login', { body: '{oops' })).status, 400)
  assert.equal((await s.call('POST', '/login', { body: 'null' })).status, 400)
  assert.equal((await s.call('POST', '/login', { json: { username: 5 } })).status, 400)
  assert.equal((await s.call('POST', '/login', { body: 'x'.repeat(70_000) })).status, 413)
  assert.equal((await s.call('POST', '/nothing-here', { json: {} })).status, 404)
  const { statusCode } = await new Promise((resolve, reject) =>
    get({ host: '127.0.0.1', port: s.port, path: '//' }, res => resolve(res.resume())).on('error', reject))
  assert.equal(statusCode, 404)
})

test('only the app itself may call from another origin', async t => {
  const s = await startServer(t)
  const preflight = origin => s.call('OPTIONS', '/library', { headers: { origin } })
  const app = await preflight('http://tauri.localhost')
  assert.equal(app.status, 204)
  assert.equal(app.headers.get('access-control-allow-origin'), 'http://tauri.localhost')
  assert.match(app.headers.get('access-control-allow-headers'), /authorization/i)
  assert.equal((await preflight('https://evil.example')).headers.get('access-control-allow-origin'), null)
})

const register = (s, json) => s.call('POST', '/register', { json: { username: 'olena', password: 'her password', device: 'Phone', code: INVITE, ...json } })

test('the invite code makes an account that is logged in and separate', async t => {
  const s = await startServer(t)
  await s.upload(await s.login(), 'text')
  const res = await register(s, { code: ` ${INVITE.toUpperCase()} ` }) // as phones like to type it
  assert.equal(res.status, 201)
  const { token } = await res.json()
  assert.deepEqual(await s.library(token), { books: [], deleted: [], friends: NO_FRIENDS })
  assert.equal((await s.call('POST', '/login', { json: { username: 'olena', password: 'her password', device: 'PC' } })).status, 200)
})

test('no account without the right code, or when no code is set', async t => {
  const s = await startServer(t), off = await startServer(t, { inviteCode: '' })
  for (const code of ['wrong', '', undefined]) assert.equal((await register(s, { code })).status, 403)
  for (const code of ['', undefined, INVITE]) assert.equal((await register(off, { code })).status, 403)
  assert.deepEqual([...s.accounts.list(), ...off.accounts.list()], ['anna', 'guest', 'anna', 'guest'])
})

test('a taken name, a short password or an odd name is explained', async t => {
  const s = await startServer(t)
  for (const [json, reason] of [[{ username: 'ANNA' }, /already exists/], [{ password: 'abc' }, /at least 4/], [{ username: 'a b' }, /username may/i]]) {
    const res = await register(s, json)
    assert.equal(res.status, 400)
    assert.match((await res.json()).error, reason)
  }
  assert.ok(await s.login(), 'the existing account keeps its password')
})

test('invite codes cannot be guessed by trying many', async t => {
  const s = await startServer(t)
  for (let i = 0; i < 10; i++) await register(s, { code: `guess${i}` })
  assert.equal((await register(s)).status, 429)
})

test('changing your own password needs the current one and ends only the other sessions', async t => {
  const s = await startServer(t)
  const pc = await s.login('anna', 'PC'), phone = await s.login('anna', 'Phone'), guest = await s.login('guest')
  const change = (current, next) => s.call('POST', '/password', { token: pc, json: { current, next } })
  assert.equal((await s.call('POST', '/password', { json: { current: PASSWORD, next: 'brand new' } })).status, 401)
  assert.equal((await change('not this', 'brand new')).status, 403)
  assert.equal((await change(PASSWORD, 'abc')).status, 400)
  assert.equal((await s.call('GET', '/library', { token: phone })).status, 200)

  assert.equal((await change(PASSWORD, 'brand new')).status, 204)
  const statuses = await Promise.all([pc, phone, guest].map(async token => (await s.call('GET', '/library', { token })).status))
  assert.deepEqual(statuses, [200, 401, 200])
  const login = async password => (await s.call('POST', '/login', { json: { username: 'anna', password, device: 'PC' } })).status
  assert.deepEqual([await login(PASSWORD), await login('brand new')], [401, 200])
})

test('a stolen session cannot guess the current password', async t => {
  const s = await startServer(t), token = await s.login()
  const change = current => s.call('POST', '/password', { token, json: { current, next: 'brand new' } })
  for (let i = 0; i < 10; i++) await change(`guess${i}`)
  assert.equal((await change(PASSWORD)).status, 429)
})
