/** Who is friends with whom, and who has been invited. An invitation is a friendship that is not accepted yet. */
export class Friends {
  #db
  constructor(db) { this.#db = db }

  /** The account with this name, as {id, username}. Capitals do not matter unless they tell two accounts apart. */
  find(name) {
    const exact = this.#db.prepare('SELECT id, username FROM users WHERE username = ?').get(name)
    if (exact) return exact
    // SQLite itself only knows the capitals of the Latin alphabet.
    const same = this.#db.prepare('SELECT id, username FROM users').all()
      .filter(u => u.username.toLowerCase() === name.toLowerCase())
    return same.length === 1 ? same[0] : undefined
  }

  list(userId) {
    const rows = this.#db.prepare(`
      SELECT u.username, f.accepted, f.from_id = ?1 AS mine
      FROM friends f JOIN users u ON u.id = CASE f.from_id WHEN ?1 THEN f.to_id ELSE f.from_id END
      WHERE ?1 IN (f.from_id, f.to_id) ORDER BY u.username COLLATE NOCASE`).all(userId)
    const names = which => rows.filter(which).map(r => r.username)
    return {
      friends: names(r => r.accepted),
      received: names(r => !r.accepted && !r.mine),
      sent: names(r => !r.accepted && r.mine),
    }
  }

  /** Invites someone, or accepts if they had invited first. Returns whether the two are friends now. */
  invite(userId, otherId) {
    const { changes } = this.#db.prepare('UPDATE friends SET accepted = 1 WHERE from_id = ? AND to_id = ?').run(otherId, userId)
    if (!changes) this.#db.prepare('INSERT INTO friends (from_id, to_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(userId, otherId)
    return this.areFriends(userId, otherId)
  }

  /** Declines or takes back an invitation, or ends a friendship. False if there was none. */
  remove(userId, otherId) {
    return this.#db.prepare('DELETE FROM friends WHERE (from_id = ?1 AND to_id = ?2) OR (from_id = ?2 AND to_id = ?1)')
      .run(userId, otherId).changes > 0
  }

  showsProgress(userId) {
    return !!this.#db.prepare('SELECT 1 FROM progress_shown WHERE user_id = ?').get(userId)
  }

  showProgress(userId, on) {
    this.#db.prepare(on ? 'INSERT INTO progress_shown (user_id) VALUES (?) ON CONFLICT DO NOTHING' : 'DELETE FROM progress_shown WHERE user_id = ?').run(userId)
  }

  /** How far friends are in the books this account has too. Only among those who all show it. */
  readers(userId) {
    const books = new Map()
    if (!this.showsProgress(userId)) return books
    const rows = this.#db.prepare(`
      SELECT p.book_id, p.fraction, u.username FROM friends f
        JOIN users u ON u.id = CASE f.from_id WHEN ?1 THEN f.to_id ELSE f.from_id END
        JOIN progress_shown s ON s.user_id = u.id
        JOIN positions p ON p.user_id = u.id
        JOIN books b ON b.user_id = u.id AND b.id = p.book_id AND NOT b.deleted
        JOIN books mine ON mine.user_id = ?1 AND mine.id = p.book_id AND NOT mine.deleted
      WHERE f.accepted AND ?1 IN (f.from_id, f.to_id) ORDER BY u.username COLLATE NOCASE`).all(userId)
    for (const { book_id, username, fraction } of rows) books.set(book_id, [...books.get(book_id) ?? [], { name: username, fraction }])
    return books
  }

  areFriends(a, b) {
    return !!this.#db.prepare(
      'SELECT 1 FROM friends WHERE accepted AND ((from_id = ?1 AND to_id = ?2) OR (from_id = ?2 AND to_id = ?1))').get(a, b)
  }
}
