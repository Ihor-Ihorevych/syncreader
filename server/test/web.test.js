import test from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startServer, tempDir } from './helpers.js'

function site(t) {
  const dir = tempDir(t), web = join(dir, 'web')
  mkdirSync(join(web, 'assets'), { recursive: true })
  writeFileSync(join(dir, 'secret.txt'), 'secret')
  writeFileSync(join(web, 'index.html'), '<title>SyncReader</title>')
  writeFileSync(join(web, 'assets', 'app-1a2b.js'), 'start()')
  writeFileSync(join(web, 'assets', 'worker-1a2b.mjs'), 'work()')
  return web
}

/** Sends the path as it is; fetch would tidy it up first. */
const raw = (port, path, method = 'GET') => new Promise((resolve, reject) => {
  request({ port, host: '127.0.0.1', path, method }, async res => {
    let body = ''
    for await (const chunk of res) body += chunk
    resolve({ status: res.statusCode, headers: res.headers, body })
  }).on('error', reject).end()
})

test('sends the web version, and keeps scripts inside books from running', async t => {
  const s = await startServer(t, { webDir: site(t) })
  const page = await raw(s.port, '/')
  assert.equal(page.status, 200)
  assert.equal(page.body, '<title>SyncReader</title>')
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8')
  assert.equal(page.headers['cache-control'], 'no-cache') // a new version shows up at once
  assert.equal(page.headers['x-robots-tag'], 'noindex')
  const rules = Object.fromEntries(page.headers['content-security-policy'].split('; ').map(r => [r.split(' ')[0], r.split(' ').slice(1).join(' ')]))
  assert.equal(rules['script-src'], "'self' 'wasm-unsafe-eval'")
  assert.equal(rules['connect-src'], "'self' blob: data:")
  // No other site may show it in a frame. As a rule in the policy, this would stop Safari from showing books.
  assert.equal(page.headers['x-frame-options'], 'DENY')
  assert.equal(rules['frame-ancestors'], undefined)

  const script = await raw(s.port, '/assets/app-1a2b.js')
  assert.equal(script.body, 'start()')
  assert.equal(script.headers['content-type'], 'text/javascript; charset=utf-8')
  assert.equal(script.headers['cache-control'], 'public, max-age=31536000, immutable')
  assert.equal((await raw(s.port, '/assets/worker-1a2b.mjs')).headers['content-type'], 'text/javascript; charset=utf-8')
  const head = await raw(s.port, '/', 'HEAD')
  assert.deepEqual([head.status, head.body, head.headers['content-length']], [200, '', '25'])
})

test('sends nothing from outside the web folder', async t => {
  const s = await startServer(t, { webDir: site(t) })
  for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/..%5csecret.txt', '/assets/..%2f..%2fsecret.txt',
    '/assets', '/assets/', '/missing.js', '/%00', '/%', '/index.html%00.js', '/C:%5cWindows%5cwin.ini']) {
    const res = await raw(s.port, path)
    assert.equal(res.status, 404, path)
    assert.doesNotMatch(res.body, /secret/, path)
  }
  assert.doesNotMatch((await raw(s.port, '//secret.txt')).body, /secret/)
  assert.equal((await raw(s.port, '/', 'POST')).status, 404)
  assert.equal((await raw(s.port, '/api/library')).status, 401)
  assert.equal((await raw(s.port, '/api/nothing')).status, 404)
})

test('has no web version unless one is there', async t => {
  assert.equal((await raw((await startServer(t)).port, '/')).status, 404)
  assert.equal((await raw((await startServer(t, { webDir: join(tempDir(t), 'none') })).port, '/')).status, 404)
})
