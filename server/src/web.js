import { open } from 'node:fs/promises'
import { extname, join, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.png': 'image/png', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8',
}

// Books are shown in frames that share these rules. Without them, a script inside a book could take the login.
const CSP = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "style-src 'self' 'unsafe-inline' blob:",
  "img-src 'self' blob: data:", "font-src 'self' blob: data:", "media-src 'self' blob: data:", "connect-src 'self' blob: data:",
  'frame-src blob:', "worker-src 'self' blob:", "object-src 'none'", "base-uri 'self'", "form-action 'none'",
].join('; ')

/** Sends a file of the web version. False if there is no such file, or no web version. */
export async function sendPage(req, res, dir, pathname) {
  if (!dir || (req.method !== 'GET' && req.method !== 'HEAD')) return false
  let path
  try { path = decodeURIComponent(pathname) } catch { return false }
  if (/[\\:\0]/.test(path)) return false
  const root = resolve(dir), full = join(root, path === '/' ? 'index.html' : path)
  if (!full.startsWith(root + sep)) return false

  const file = await open(full).catch(() => null)
  if (!file) return false
  try {
    const stat = await file.stat()
    if (!stat.isFile()) return false
    const etag = `"${stat.size.toString(36)}-${Math.trunc(stat.mtimeMs).toString(36)}"`
    res.setHeader('content-type', TYPES[extname(full)] ?? 'application/octet-stream')
    res.setHeader('content-security-policy', CSP)
    res.setHeader('x-frame-options', 'DENY') // Safari would apply frame-ancestors to the books as well
    res.setHeader('referrer-policy', 'no-referrer')
    res.setHeader('x-robots-tag', 'noindex')
    res.setHeader('etag', etag)
    // The names in assets change with their content.
    res.setHeader('cache-control', path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
    if (req.headers['if-none-match'] === etag) { res.writeHead(304).end(); return true }
    res.writeHead(200, { 'content-length': stat.size })
    if (req.method === 'HEAD') res.end()
    else await pipeline(file.createReadStream({ autoClose: false }), res)
    return true
  } finally { await file.close() }
}
