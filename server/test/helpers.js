import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDb } from '../src/db.js'
import { Accounts } from '../src/accounts.js'
import { createApp } from '../src/app.js'

export const PASSWORD = 'correct horse'
export const INVITE = 'kmpt-7w4x'
export const NO_FRIENDS = { friends: [], received: [], sent: [] }
/** What the library also says, for an account that uses none of it. */
export const NOTHING_MORE = { friends: NO_FRIENDS, notes: 0, progress: false }
export const sha256 = data => createHash('sha256').update(data).digest('hex')

/** `close` runs first: Windows cannot delete files that are still open. */
export function tempDir(t, close = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'syncreader-'))
  t.after(async () => {
    await close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  return dir
}

/** A real server on a random port, with accounts "anna" and "guest" and a clock tests can move. */
export async function startServer(t, options = {}) {
  const dir = tempDir(t, async () => {
    server.endLive()
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
    db.close()
  })
  const db = openDb(join(dir, 'syncreader.db'))
  const accounts = new Accounts(db)
  await accounts.create('anna', PASSWORD)
  await accounts.create('guest', PASSWORD)
  const clock = { now: 1_800_000_000_000 }
  const server = createApp({ db, dir, now: () => clock.now, inviteCode: INVITE, ...options })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const url = `http://127.0.0.1:${port}/api`

  const call = (method, path, { token, json, body, headers } = {}) => fetch(url + path, {
    method,
    headers: { ...token && { authorization: `Bearer ${token}` }, ...headers },
    body: json === undefined ? body : JSON.stringify(json),
  })
  const login = async (username = 'anna', device = 'PC') => {
    const res = await call('POST', '/login', { json: { username, password: PASSWORD, device } })
    return (await res.json()).token
  }
  const upload = (token, data, name = 'book.fb2') =>
    call('PUT', `/books/${sha256(data)}?name=${encodeURIComponent(name)}`, { token, body: data })
  const library = async token => (await call('GET', '/library', { token })).json()
  return { server, dir, db, accounts, clock, port, url, call, login, upload, library }
}
