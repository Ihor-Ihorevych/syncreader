import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'

export class TooLargeError extends Error {}
export class MismatchError extends Error {}

/** Book files, each account's list of books, and the reading positions. */
export class Library {
  #db; #books; #tmp; #now

  constructor(db, dir, { now = Date.now } = {}) {
    this.#db = db
    this.#now = now
    this.#books = join(dir, 'books')
    this.#tmp = join(dir, 'tmp')
    rmSync(this.#tmp, { recursive: true, force: true }) // uploads a crash left unfinished
    mkdirSync(this.#books, { recursive: true })
    mkdirSync(this.#tmp)
  }

  list(userId) {
    const books = this.#db.prepare(`
      SELECT b.id, b.name, b.size, b.added_at, p.locator, p.fraction, p.read_at, p.device, u.username AS sharer
      FROM books b LEFT JOIN positions p ON p.user_id = b.user_id AND p.book_id = b.id
        LEFT JOIN shared s ON s.user_id = b.user_id AND s.book_id = b.id LEFT JOIN users u ON u.id = s.from_id
      WHERE b.user_id = ? AND NOT b.deleted ORDER BY b.added_at DESC, b.name`).all(userId)
    const deleted = this.#db.prepare('SELECT id FROM books WHERE user_id = ? AND deleted').all(userId)
    return {
      books: books.map(b => ({
        id: b.id, name: b.name, size: b.size, addedAt: b.added_at, from: b.sharer,
        position: b.locator === null ? null : toPosition(b),
      })),
      deleted: deleted.map(b => b.id),
    }
  }

  /** Stores the bytes from `chunks`. Returns false if the account already had this book. */
  async add(userId, id, name, chunks, maxSize) {
    const tmp = join(this.#tmp, randomUUID())
    try {
      const size = await receive(tmp, id, chunks, maxSize)
      // No awaits from here on, so a simultaneous upload or delete cannot interleave.
      if (!existsSync(this.#path(id))) renameSync(tmp, this.#path(id))
      return this.#list(userId, id, name, size)
    } finally {
      rmSync(tmp, { force: true })
    }
  }

  /** Puts a book into someone else's library as well, unless they have it. False if the account has no such book. */
  share(fromId, toId, id) {
    const book = this.#db.prepare('SELECT name, size FROM books WHERE user_id = ? AND id = ? AND NOT deleted').get(fromId, id)
    if (!book) return false
    if (this.#list(toId, id, book.name, book.size))
      this.#db.prepare('INSERT INTO shared (user_id, book_id, from_id) VALUES (?, ?, ?)').run(toId, id, fromId)
    return true
  }

  /** Adds a stored file to an account's list. Returns false if it was there already. */
  #list(userId, id, name, size) {
    const { changes } = this.#db.prepare(`
      INSERT INTO books (user_id, id, name, size, added_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET name = excluded.name, size = excluded.size, added_at = excluded.added_at, deleted = 0
      WHERE deleted`).run(userId, id, name, size, this.#now())
    if (changes) this.#db.prepare('DELETE FROM shared WHERE user_id = ? AND book_id = ?').run(userId, id)
    return changes > 0
  }

  /** Returns an open file handle and its size, or null if the account has no such book. */
  async open(userId, id) {
    const book = this.#db.prepare(
      'SELECT size FROM books WHERE user_id = ? AND id = ? AND NOT deleted').get(userId, id)
    return book ? { size: book.size, file: await open(this.#path(id)) } : null
  }

  /** Returns false if the account has no such book. The position is kept in case it is added again. */
  remove(userId, id) {
    const { changes } = this.#db.prepare(
      'UPDATE books SET deleted = 1 WHERE user_id = ? AND id = ? AND NOT deleted').run(userId, id)
    if (!changes) return false
    const used = this.#db.prepare('SELECT 1 FROM books WHERE id = ? AND NOT deleted').get(id)
    if (!used) rmSync(this.#path(id), { force: true })
    return true
  }

  /** Keeps whichever reading is the most recent and returns it. */
  savePosition(userId, id, { locator, fraction, ageMs, device }) {
    const readAt = Math.round(this.#now() - ageMs)
    const { changes } = this.#db.prepare(`
      INSERT INTO positions (user_id, book_id, locator, fraction, read_at, device) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET locator = excluded.locator, fraction = excluded.fraction,
        read_at = excluded.read_at, device = excluded.device
      WHERE excluded.read_at >= read_at`).run(userId, id, locator, fraction, readAt, device)
    const current = this.#db.prepare(
      'SELECT locator, fraction, read_at, device FROM positions WHERE user_id = ? AND book_id = ?').get(userId, id)
    return { accepted: changes > 0, position: toPosition(current) }
  }

  #path(id) { return join(this.#books, id) }
}

const toPosition = row =>
  ({ locator: row.locator, fraction: row.fraction, readAt: row.read_at, device: row.device })

async function receive(path, id, chunks, maxSize) {
  const hash = createHash('sha256')
  let size = 0
  const file = await open(path, 'wx')
  try {
    for await (const chunk of chunks) {
      size += chunk.length
      if (size > maxSize) throw new TooLargeError()
      hash.update(chunk)
      await file.writeFile(chunk)
    }
    if (hash.digest('hex') !== id) throw new MismatchError()
    await file.sync()
  } finally {
    await file.close()
  }
  return size
}
