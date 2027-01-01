import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'
import { startServer, tempDir, sha256, PASSWORD } from './helpers.js'
import { backup } from '../src/backup.js'

const src = join(import.meta.dirname, '..', 'src')

function cli(dir, args, input = '') {
  return spawnSync(process.execPath, [join(src, 'cli.js'), ...args],
    { input, encoding: 'utf8', env: { ...process.env, DATA_DIR: dir } })
}

/** Starts the real program and waits until it accepts connections. */
async function run(dir, env = {}) {
  const child = spawn(process.execPath, [join(src, 'main.js')],
    { env: { ...process.env, DATA_DIR: dir, PORT: '0', ...env }, stdio: ['ignore', 'pipe', 'inherit'] })
  let output = ''
  for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
    output += chunk
    const url = /http:\/\/\S+/.exec(output)?.[0]
    if (url) {
      child.stdout.resume()
      return { url, stop: async () => { if (child.exitCode === null && child.kill()) await once(child, 'exit') } }
    }
  }
  throw new Error(`Server stopped early: ${output}`)
}

const post = (url, json) => fetch(url, { method: 'POST', body: JSON.stringify(json) })

test('a restored backup has the accounts, books and places', async t => {
  const s = await startServer(t), token = await s.login()
  await s.upload(token, 'text', 'book.txt')
  await s.call('PUT', `/positions/${sha256('text')}`, { token, json: { locator: 'here', fraction: 0.5, ageMs: 0 } })
  const dest = join(s.dir, 'backup')
  await backup(s.db, s.dir, dest, { now: () => Date.UTC(2027, 0, 1) })
  assert.deepEqual(readdirSync(dest).sort(), ['books', 'syncreader-2027-01-01.db'])

  const restored = tempDir(t, () => server?.stop())
  cpSync(dest, restored, { recursive: true })
  renameSync(join(restored, 'syncreader-2027-01-01.db'), join(restored, 'syncreader.db'))
  const server = await run(restored)
  const login = await post(`${server.url}/api/login`, { username: 'anna', password: PASSWORD, device: 'PC' })
  const headers = { authorization: `Bearer ${(await login.json()).token}` }
  const { books } = await (await fetch(`${server.url}/api/library`, { headers })).json()
  assert.deepEqual([books[0].name, books[0].position.locator], ['book.txt', 'here'])
  assert.equal(await (await fetch(`${server.url}/api/books/${sha256('text')}`, { headers })).text(), 'text')
})

test('only the newest database copies are kept, and other files are left alone', async t => {
  const s = await startServer(t)
  const dest = join(s.dir, 'backup')
  mkdirSync(dest)
  writeFileSync(join(dest, 'notes.txt'), 'mine')
  for (let day = 1; day <= 4; day++)
    await backup(s.db, s.dir, dest, { now: () => Date.UTC(2027, 0, day), keep: 2 })
  assert.deepEqual(readdirSync(dest).sort(),
    ['books', 'notes.txt', 'syncreader-2027-01-03.db', 'syncreader-2027-01-04.db'])
})

test('admin commands create an account, list it and reset its password', async t => {
  const dir = tempDir(t, () => server?.stop())
  assert.equal(cli(dir, ['add-user', 'olena'], 'first password\n').status, 0)
  const server = await run(dir) // the later commands run while the server is up
  const login = password => post(`${server.url}/api/login`, { username: 'olena', password, device: 'PC' })
  assert.equal((await login('first password')).status, 200)
  assert.equal(cli(dir, ['list-users']).stdout.trim(), 'olena')
  assert.equal(cli(dir, ['set-password', 'olena'], 'second password\n').status, 0)
  assert.equal((await login('first password')).status, 401)
  assert.equal((await login('second password')).status, 200)
})

test('one more address can be allowed to use the server, beside the app', async t => {
  const dir = tempDir(t, () => server?.stop())
  const server = await run(dir, { ALLOW_ORIGIN: 'http://localhost:1420' })
  for (const origin of ['http://localhost:1420', 'http://tauri.localhost']) {
    const res = await fetch(`${server.url}/api/library`, { method: 'OPTIONS', headers: { origin } })
    assert.equal(res.headers.get('access-control-allow-origin'), origin)
  }
})

test('admin command mistakes are explained without a stack trace', async t => {
  const dir = tempDir(t)
  for (const [args, input, message] of [
    [['add-user', 'olena'], 'abc\n', /at least 4/],
    [['set-password', 'nobody'], 'long enough password\n', /No account/],
    [['add-user'], '', /Usage/],
    [['nonsense'], '', /Usage/],
  ]) {
    const { status, stderr } = cli(dir, args, input)
    assert.equal(status, 1)
    assert.match(stderr, message)
    assert.doesNotMatch(stderr, /\n\s+at /)
  }
})

test('the server keeps its data when it is killed and restarted, and backs up on start', async t => {
  const dir = tempDir(t, () => server?.stop())
  cli(dir, ['add-user', 'olena'], `${PASSWORD}\n`)
  let server = await run(dir)
  const { token } = await (await post(`${server.url}/api/login`, { username: 'olena', password: PASSWORD, device: 'PC' })).json()
  const headers = { authorization: `Bearer ${token}` }
  await fetch(`${server.url}/api/books/${sha256('text')}?name=a.txt`, { method: 'PUT', body: 'text', headers })
  await server.stop()
  server = await run(dir)
  const { books } = await (await fetch(`${server.url}/api/library`, { headers })).json()
  assert.equal(books[0].name, 'a.txt')
  for (let i = 0; i < 100 && !readdirSync(dir).includes('backup'); i++) await new Promise(r => setTimeout(r, 20))
  assert.ok(readdirSync(join(dir, 'backup')).some(f => f.startsWith('syncreader-')))
})
