import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { Accounts, InvalidError } from './accounts.js'
import { Friends } from './friends.js'
import { Library, MismatchError, TooLargeError } from './library.js'
import { Live } from './live.js'
import { Notes } from './notes.js'
import { RateLimit } from './rate-limit.js'
import { sendPage } from './web.js'

const MAX_JSON = 64 * 1024
const MAX_BOOK = 500 * 1024 * 1024
const WINDOW_MS = 15 * 60_000
/** What a note looks like. A bookmark is a note without a colour. */
const COLORS = ['yellow', 'green', 'blue', 'pink', 'bookmark']
/** Where the packaged Windows and Android apps load their pages from. */
export const APP_ORIGINS = ['http://tauri.localhost', 'https://tauri.localhost', 'tauri://localhost']

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size <= MAX_JSON) chunks.push(chunk)
  }
  if (size > MAX_JSON) throw new HttpError(413, 'Request is too large')
  let value
  try { value = JSON.parse(Buffer.concat(chunks).toString()) } catch { /* reported below */ }
  if (!value || typeof value !== 'object') throw new HttpError(400, 'Expected a JSON object')
  return value
}

/** The last part of a path, without control characters. Null if nothing usable is left. */
function cleanName(name) {
  const clean = (name ?? '').split(/[\\/]/).at(-1).replace(/\p{Cc}/gu, '').trim()
  return isText(clean, 255) ? clean : null
}

/** Forgiving about spaces and capitals, which phones like to add. */
function sameCode(a, b) {
  const digest = code => createHash('sha256').update(code.trim().toLowerCase()).digest()
  return timingSafeEqual(digest(a), digest(b))
}

const isText = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max

function send(res, status, body) {
  if (body === undefined) return res.writeHead(status).end()
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

export function createApp({
  db, dir, now = Date.now, maxBook = MAX_BOOK, trustProxy = false, origins = APP_ORIGINS, log = console.error, beatMs, inviteCode = '', webDir = '',
}) {
  const accounts = new Accounts(db)
  const friends = new Friends(db)
  const library = new Library(db, dir, { now })
  const notes = new Notes(db, { now })
  const live = new Live({ isValid: token => accounts.session(token), beatMs })
  const perAddress = new RateLimit({ max: 10, windowMs: WINDOW_MS, now })
  const perUsername = new RateLimit({ max: 50, windowMs: WINDOW_MS, now })
  const perAccount = new RateLimit({ max: 10, windowMs: WINDOW_MS, now })
  const invitations = new RateLimit({ max: 30, windowMs: WINDOW_MS, now })

  // The proxy appends the real address, so only the last entry can be trusted.
  const addressOf = req => (trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim())
    || req.socket.remoteAddress

  async function login({ req, res }) {
    const { username, password, device } = await readJson(req)
    if (!isText(username, 32) || !isText(password, 256) || !isText(device, 64))
      throw new HttpError(400, 'Username, password and device name are required')
    if (!perAddress.allow(addressOf(req)) || !perUsername.allow(username.toLowerCase()))
      throw new HttpError(429, 'Too many login attempts. Try again in 15 minutes.')
    const token = await accounts.login(username, password, device)
    if (!token) throw new HttpError(401, 'Wrong username or password')
    send(res, 200, { token })
  }

  async function register({ req, res }) {
    const { username, password, device, code } = await readJson(req)
    if (!inviteCode) throw new HttpError(403, 'This server does not take new accounts')
    if (!perAddress.allow(addressOf(req))) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.')
    if (!isText(code, 64) || !sameCode(code, inviteCode)) throw new HttpError(403, 'That invite code is not right')
    if (!isText(username, 32) || !isText(password, 256) || !isText(device, 64))
      throw new HttpError(400, 'Username, password and device name are required')
    await accounts.create(username, password)
    send(res, 201, { token: await accounts.login(username, password, device) })
  }

  async function changePassword({ req, res, token, session }) {
    const { current, next } = await readJson(req)
    if (!isText(current, 256) || !isText(next, 256)) throw new HttpError(400, 'The current and the new password are required')
    if (!perAccount.allow(session.userId)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.')
    // Not 401: that would tell the app that it has been logged out.
    if (!await accounts.changePassword(session.userId, current, next, token)) throw new HttpError(403, 'The current password is not right')
    live.endOthers(session.userId, token)
    send(res, 204)
  }

  function logout({ res, token }) {
    accounts.logout(token)
    live.end(token)
    send(res, 204)
  }

  function listen({ res, token, session }) {
    live.add(res, session.userId, token)
  }

  function listBooks({ res, session }) {
    const { books, deleted } = library.list(session.userId)
    const readers = friends.readers(session.userId)
    send(res, 200, {
      books: books.map(b => ({ ...b, readers: readers.get(b.id) ?? [] })), deleted,
      friends: friends.list(session.userId), notes: notes.rev(session.userId), progress: friends.showsProgress(session.userId),
    })
  }

  async function putBook({ req, res, url, token, session, id }) {
    const name = cleanName(url.searchParams.get('name'))
    if (!name) throw new HttpError(400, 'A file name of up to 255 characters is required')
    const tooLarge = () => new HttpError(413, `Books can be up to ${Math.floor(maxBook / 1024 / 1024)} MB`)
    if (Number(req.headers['content-length']) > maxBook) throw tooLarge()
    try {
      // Left open on failure, so the error can still be sent over the same connection.
      const chunks = req.iterator({ destroyOnReturn: false })
      const added = await library.add(session.userId, id, name, chunks, maxBook)
      live.changed(session.userId, token)
      send(res, added ? 201 : 200, { id })
    } catch (error) {
      if (error instanceof TooLargeError) throw tooLarge()
      if (error instanceof MismatchError) throw new HttpError(400, 'The file was damaged on the way. Try again.')
      throw error
    }
  }

  async function getBook({ res, session, id }) {
    const book = await library.open(session.userId, id)
    if (!book) throw new HttpError(404, 'No such book')
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': book.size })
    await pipeline(book.file.createReadStream(), res)
  }

  function deleteBook({ res, token, session, id }) {
    if (!library.remove(session.userId, id)) throw new HttpError(404, 'No such book')
    live.changed(session.userId, token)
    send(res, 204)
  }

  async function putPosition({ req, res, token, session, id }) {
    const { locator, fraction, ageMs } = await readJson(req)
    if (!isText(locator, 4096) || !(Number.isFinite(fraction) && fraction >= 0 && fraction <= 1)
      || !(Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= now()))
      throw new HttpError(400, 'Invalid reading position')
    const result = library.savePosition(session.userId, id, { locator, fraction, ageMs, device: session.device })
    if (result.accepted) live.changed(session.userId, token)
    send(res, 200, result)
  }

  /** The account a path names. */
  function named(part) {
    let name
    try { name = decodeURIComponent(part) } catch { throw new HttpError(400, 'That is not a name') }
    return { name, other: friends.find(name) }
  }

  function inviteFriend({ res, token, session, id }) {
    if (!invitations.allow(session.userId)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.')
    const { name, other } = named(id)
    if (!other) throw new HttpError(404, `No one called "${name}" is on this server`)
    if (other.id === session.userId) throw new HttpError(400, 'That is you')
    const accepted = friends.invite(session.userId, other.id)
    live.changed(session.userId, token)
    live.changed(other.id)
    send(res, 200, { username: other.username, friends: accepted })
  }

  function removeFriend({ res, token, session, id }) {
    const { other } = named(id)
    if (!other || !friends.remove(session.userId, other.id)) throw new HttpError(404, 'You are not friends')
    notes.unshareAll(session.userId, other.id)
    live.changed(session.userId, token)
    live.changed(other.id)
    send(res, 204)
  }

  function shareBook({ res, session, id, second }) {
    const { name, other } = named(second)
    if (!other || !friends.areFriends(session.userId, other.id)) throw new HttpError(403, `You and ${name} are not friends`)
    if (!library.share(session.userId, other.id, id)) throw new HttpError(404, 'No such book')
    live.changed(other.id)
    send(res, 204)
  }

  const showProgress = on => ({ res, token, session }) => {
    friends.showProgress(session.userId, on)
    live.changed(session.userId, token)
    send(res, 204)
  }

  /** Tells everyone who sees a note, or says that there is no such note. */
  function tell(audience, token) {
    if (!audience) throw new HttpError(404, 'No such note')
    for (const userId of audience) live.changed(userId, token)
  }

  const isAge = ageMs => Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= now()

  async function putNote({ req, res, token, session, id }) {
    const { book, locator, fraction, quote, text, color, ageMs } = await readJson(req)
    if (!/^[0-9a-f]{64}$/.test(book) || !isText(locator, 4096) || !(Number.isFinite(fraction) && fraction >= 0 && fraction <= 1)
      || typeof quote !== 'string' || quote.length > 2000 || typeof text !== 'string' || text.length > 10_000
      || !COLORS.includes(color) || !isAge(ageMs))
      throw new HttpError(400, 'Invalid note')
    const saved = notes.save(session.userId, id, { book, locator, fraction, quote, text, color, ageMs })
    tell(saved?.audience, token)
    send(res, 200, { accepted: saved.accepted, note: saved.note })
  }

  function deleteNote({ res, token, session, id }) {
    tell(notes.remove(session.userId, id), token)
    send(res, 204)
  }

  function shareNote({ res, token, session, id, second }) {
    const book = notes.bookOf(session.userId, id)
    if (!book || notes.isBookmark(id)) throw new HttpError(404, 'No such note')
    const { name, other } = named(second)
    if (!other || !friends.areFriends(session.userId, other.id)) throw new HttpError(403, `You and ${name} are not friends`)
    if (!library.share(session.userId, other.id, book)) throw new HttpError(404, 'The book of this note is not on the server')
    tell(notes.share(id, other.id), token)
    send(res, 204)
  }

  function unshareNote({ res, token, session, id, second }) {
    const { other } = named(second)
    tell(other && notes.unshare(session.userId, id, other.id), token)
    send(res, 204)
  }

  async function putReply({ req, res, token, session, id, second }) {
    const { text, ageMs } = await readJson(req)
    if (!isText(text, 5000) || !text.trim() || !isAge(ageMs)) throw new HttpError(400, 'Invalid reply')
    tell(notes.reply(session.userId, id, second, { text, ageMs }), token)
    send(res, 204)
  }

  function deleteReply({ res, token, session, id, second }) {
    tell(notes.removeReply(session.userId, id, second), token)
    send(res, 204)
  }

  const routes = [
    ['POST', /^\/api\/login$/, login, { open: true }],
    ['POST', /^\/api\/register$/, register, { open: true }],
    ['POST', /^\/api\/logout$/, logout],
    ['POST', /^\/api\/password$/, changePassword],
    ['GET', /^\/api\/library$/, listBooks],
    ['GET', /^\/api\/events$/, listen],
    ['PUT', /^\/api\/books\/([0-9a-f]{64})$/, putBook],
    ['GET', /^\/api\/books\/([0-9a-f]{64})$/, getBook],
    ['DELETE', /^\/api\/books\/([0-9a-f]{64})$/, deleteBook],
    ['PUT', /^\/api\/positions\/([0-9a-f]{64})$/, putPosition],
    ['PUT', /^\/api\/friends\/([^/]+)$/, inviteFriend],
    ['DELETE', /^\/api\/friends\/([^/]+)$/, removeFriend],
    ['PUT', /^\/api\/books\/([0-9a-f]{64})\/friends\/([^/]+)$/, shareBook],
    ['PUT', /^\/api\/progress$/, showProgress(true)],
    ['DELETE', /^\/api\/progress$/, showProgress(false)],
    ['GET', /^\/api\/notes$/, ({ res, session }) => send(res, 200, notes.list(session.userId))],
    ['PUT', /^\/api\/notes\/([0-9a-f-]{36})$/, putNote],
    ['DELETE', /^\/api\/notes\/([0-9a-f-]{36})$/, deleteNote],
    ['PUT', /^\/api\/notes\/([0-9a-f-]{36})\/friends\/([^/]+)$/, shareNote],
    ['DELETE', /^\/api\/notes\/([0-9a-f-]{36})\/friends\/([^/]+)$/, unshareNote],
    ['PUT', /^\/api\/notes\/([0-9a-f-]{36})\/replies\/([0-9a-f-]{36})$/, putReply],
    ['DELETE', /^\/api\/notes\/([0-9a-f-]{36})\/replies\/([0-9a-f-]{36})$/, deleteReply],
  ]

  async function handle(req, res) {
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('cache-control', 'no-store')
    res.setHeader('vary', 'origin')
    if (origins.includes(req.headers.origin)) {
      res.setHeader('access-control-allow-origin', req.headers.origin)
      res.setHeader('access-control-allow-headers', 'authorization, content-type')
      res.setHeader('access-control-allow-methods', 'GET, POST, PUT, DELETE')
      res.setHeader('access-control-max-age', '86400')
    }
    if (req.method === 'OPTIONS') return send(res, 204)

    const url = URL.parse(req.url, 'http://localhost')
    if (!url) throw new HttpError(404, 'Not found')
    for (const [method, pattern, handler, { open = false } = {}] of routes) {
      const match = req.method === method && pattern.exec(url.pathname)
      if (!match) continue
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
      const session = token && accounts.session(token)
      if (!open && !session) throw new HttpError(401, 'Please log in')
      return handler({ req, res, url, token, session, id: match[1], second: match[2] })
    }
    if (!url.pathname.startsWith('/api/') && await sendPage(req, res, webDir, url.pathname)) return
    throw new HttpError(404, 'Not found')
  }

  // Node's default of 5 minutes would cut off a large book on a slow connection.
  const server = createServer({ requestTimeout: 30 * 60_000 }, (req, res) => {
    handle(req, res).catch(error => {
      if (error instanceof InvalidError) error = new HttpError(400, error.message)
      const disconnected = req.errored || res.destroyed
      if (!(error instanceof HttpError) && !disconnected) log(error)
      if (res.headersSent || res.destroyed) return res.destroy()
      send(res, error.status ?? 500, { error: error instanceof HttpError ? error.message : 'Server error' })
      req.resume() // read what is left, so the client gets to see the answer
    })
  })
  server.endLive = () => live.close()
  return server
}
