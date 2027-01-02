/** Marked text and comments, who they are shared with, and the replies. */
export class Notes {
  #db; #now
  constructor(db, { now = Date.now } = {}) { this.#db = db; this.#now = now }

  /** Changes whenever something in `list` does, so apps know when to ask for it. */
  rev(userId) {
    return this.#db.prepare('SELECT rev FROM note_revs WHERE user_id = ?').get(userId)?.rev ?? 0
  }

  /** The account's own notes, and those friends shared with it. */
  list(userId) {
    const rows = this.#db.prepare(`
      SELECT n.*, u.username FROM notes n JOIN users u ON u.id = n.user_id
      WHERE NOT n.deleted AND (n.user_id = ?1 OR EXISTS (SELECT 1 FROM note_shares s WHERE s.note_id = n.id AND s.user_id = ?1))
      ORDER BY n.book_id, n.fraction, n.id`).all(userId)
    const deleted = this.#db.prepare('SELECT id FROM notes WHERE user_id = ? AND deleted').all(userId)
    return { rev: this.rev(userId), notes: rows.map(n => this.#view(n, userId)), deleted: deleted.map(n => n.id) }
  }

  /**
   * Keeps whichever edit is the most recent. Returns null if the note is someone else's;
   * `note` is null if it was deleted, which is final.
   */
  save(userId, id, { book, locator, fraction, quote, text, color, ageMs }) {
    const { changes } = this.#db.prepare(`
      INSERT INTO notes (id, user_id, book_id, locator, fraction, quote, text, color, edited_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT DO UPDATE SET locator = excluded.locator, fraction = excluded.fraction, quote = excluded.quote,
        text = excluded.text, color = excluded.color, edited_at = excluded.edited_at
      WHERE user_id = excluded.user_id AND NOT deleted AND excluded.edited_at >= edited_at`)
      .run(id, userId, book, locator, fraction, quote, text, color, Math.round(this.#now() - ageMs))
    const row = this.#db.prepare('SELECT n.*, u.username FROM notes n JOIN users u ON u.id = n.user_id WHERE n.id = ?').get(id)
    if (row.user_id !== userId) return null
    const audience = changes ? this.#changed(id) : []
    return { accepted: changes > 0, note: row.deleted ? null : this.#view(row, userId), audience }
  }

  /** The book of an account's own note, or undefined. */
  bookOf(userId, id) {
    return this.#db.prepare('SELECT book_id FROM notes WHERE id = ? AND user_id = ? AND NOT deleted').get(id, userId)?.book_id
  }

  isBookmark(id) { return this.#db.prepare('SELECT color FROM notes WHERE id = ?').get(id)?.color === 'bookmark' }

  /** These return who has to hear about it, or null if there was nothing to change. */
  remove(userId, id) {
    if (!this.bookOf(userId, id)) return null
    const audience = this.#changed(id)
    this.#db.prepare("UPDATE notes SET deleted = 1, locator = '', quote = '', text = '' WHERE id = ?").run(id)
    this.#db.prepare('DELETE FROM note_shares WHERE note_id = ?').run(id)
    this.#db.prepare('DELETE FROM note_replies WHERE note_id = ?').run(id)
    return audience
  }

  share(id, toId) {
    this.#db.prepare('INSERT INTO note_shares (note_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING').run(id, toId)
    return this.#changed(id)
  }

  unshare(userId, id, fromId) {
    if (!this.bookOf(userId, id)) return null
    const audience = this.#changed(id)
    const { changes } = this.#db.prepare('DELETE FROM note_shares WHERE note_id = ? AND user_id = ?').run(id, fromId)
    return changes ? audience : null
  }

  /** After a friendship: neither sees the other's notes any more. */
  unshareAll(a, b) {
    const { changes } = this.#db.prepare(`
      DELETE FROM note_shares WHERE (user_id = ?1 AND note_id IN (SELECT id FROM notes WHERE user_id = ?2))
        OR (user_id = ?2 AND note_id IN (SELECT id FROM notes WHERE user_id = ?1))`).run(a, b)
    if (changes) this.#bump([a, b])
  }

  reply(userId, id, replyId, { text, ageMs }) {
    if (!this.#canSee(userId, id)) return null
    this.#db.prepare('INSERT INTO note_replies (id, note_id, user_id, text, at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
      .run(replyId, id, userId, text, Math.round(this.#now() - ageMs))
    return this.#changed(id)
  }

  removeReply(userId, id, replyId) {
    const { changes } = this.#db.prepare('DELETE FROM note_replies WHERE id = ? AND note_id = ? AND user_id = ?').run(replyId, id, userId)
    return changes ? this.#changed(id) : null
  }

  #canSee(userId, id) {
    return !!this.#db.prepare(`
      SELECT 1 FROM notes n WHERE n.id = ?1 AND NOT n.deleted
        AND (n.user_id = ?2 OR EXISTS (SELECT 1 FROM note_shares s WHERE s.note_id = n.id AND s.user_id = ?2))`).get(id, userId)
  }

  /** Everyone who sees the note. Marks their notes as changed. */
  #changed(id) {
    const ids = this.#db.prepare('SELECT user_id FROM notes WHERE id = ?1 UNION SELECT user_id FROM note_shares WHERE note_id = ?1').all(id).map(r => r.user_id)
    this.#bump(ids)
    return ids
  }

  #bump(userIds) {
    const bump = this.#db.prepare('INSERT INTO note_revs (user_id, rev) VALUES (?, 1) ON CONFLICT DO UPDATE SET rev = rev + 1')
    for (const id of userIds) bump.run(id)
  }

  /** As `userId` sees it: their own name is null, and left out of `sharedWith`. */
  #view(n, userId) {
    const names = this.#db.prepare(`
      SELECT u.username FROM note_shares s JOIN users u ON u.id = s.user_id
      WHERE s.note_id = ? AND s.user_id <> ? ORDER BY u.username COLLATE NOCASE`).all(n.id, userId)
    const replies = this.#db.prepare(`
      SELECT r.id, r.user_id, r.text, r.at, u.username FROM note_replies r JOIN users u ON u.id = r.user_id
      WHERE r.note_id = ? ORDER BY r.at, r.rowid`).all(n.id)
    const nameFor = row => row.user_id === userId ? null : row.username
    return {
      id: n.id, book: n.book_id, locator: n.locator, fraction: n.fraction, quote: n.quote, text: n.text, color: n.color,
      editedAt: n.edited_at, by: nameFor(n), sharedWith: names.map(r => r.username),
      replies: replies.map(r => ({ id: r.id, by: nameFor(r), text: r.text, at: r.at })),
    }
  }
}
