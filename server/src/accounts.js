import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const scryptAsync = promisify(scrypt)
const COST = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }
const hashToken = token => createHash('sha256').update(token).digest('hex')

async function hashPassword(password, salt = randomBytes(16)) {
  const key = await scryptAsync(password, salt, 32, COST)
  return `${salt.toString('hex')}:${key.toString('hex')}`
}

async function matches(password, stored) {
  const salt = Buffer.from(stored.split(':')[0], 'hex')
  return timingSafeEqual(Buffer.from(await hashPassword(password, salt)), Buffer.from(stored))
}

// Checked when the username is unknown, so both failures take equally long.
const DUMMY = `${'00'.repeat(16)}:${'00'.repeat(32)}`

function checkPassword(password) {
  if (password.length < 4) throw new InvalidError('Password must have at least 4 characters')
}

/** The chosen username or password cannot be used. The message says why. */
export class InvalidError extends Error {}

export class Accounts {
  #db
  constructor(db) { this.#db = db }

  async create(username, password) {
    if (!/^[\p{L}\p{N}._-]{1,32}$/u.test(username))
      throw new InvalidError('Username may use letters, digits, dot, dash and underscore (up to 32)')
    checkPassword(password)
    const hash = await hashPassword(password)
    const { changes } = this.#db.prepare(
      'INSERT INTO users (username, password) VALUES (?, ?) ON CONFLICT DO NOTHING').run(username, hash)
    if (!changes) throw new InvalidError(`Account "${username}" already exists`)
  }

  async setPassword(username, password) {
    checkPassword(password)
    const hash = await hashPassword(password)
    const user = this.#db.prepare(
      'UPDATE users SET password = ? WHERE username = ? RETURNING id').get(hash, username)
    if (!user) throw new Error(`No account named "${username}"`)
    this.#db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id)
  }

  /** Changes the password and ends all sessions but this one. False if `current` is wrong. */
  async changePassword(userId, current, next, token) {
    const user = this.#db.prepare('SELECT password FROM users WHERE id = ?').get(userId)
    if (!user || !await matches(current, user.password)) return false
    checkPassword(next)
    this.#db.prepare('UPDATE users SET password = ? WHERE id = ?').run(await hashPassword(next), userId)
    this.#db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(userId, hashToken(token))
    return true
  }

  list() {
    return this.#db.prepare('SELECT username FROM users ORDER BY username').all().map(u => u.username)
  }

  /** Returns a new session token, or null if the username or password is wrong. */
  async login(username, password, device) {
    const user = this.#db.prepare('SELECT id, password FROM users WHERE username = ?').get(username)
    const ok = await matches(password, user?.password ?? DUMMY)
    if (!user || !ok) return null
    const token = randomBytes(32).toString('base64url')
    this.#db.prepare('INSERT INTO sessions (token_hash, user_id, device) VALUES (?, ?, ?)')
      .run(hashToken(token), user.id, device)
    return token
  }

  /** Returns {userId, device}, or undefined if the token is not valid. */
  session(token) {
    return this.#db.prepare('SELECT user_id AS userId, device FROM sessions WHERE token_hash = ?')
      .get(hashToken(token))
  }

  logout(token) {
    this.#db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token))
  }
}
