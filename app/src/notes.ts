import { openDB, type DBSchema, type IDBPDatabase } from 'idb'
import { RefusedError, type Api } from './api.ts'

export const COLORS = { yellow: '#e8b500', green: '#3fa45b', blue: '#3d86d8', pink: '#d9528f' }
export type Color = keyof typeof COLORS

export interface Reply {
  id: string
  /** Null for this account's own. */
  by: string | null
  text: string
  at: number
}
export interface RemoteNote {
  id: string
  /** SHA-256 of the book's file. */
  book: string
  /** The marked text, or the page of a PDF. */
  locator: string
  fraction: number
  /** The marked words. Empty for a page and for a bookmark, which has the first words of its page as `text`. */
  quote: string
  text: string
  color: Color | 'bookmark'
  editedAt: number
  /** The friend who shared it. Null for this account's own. */
  by: string | null
  sharedWith: string[]
  replies: Reply[]
}
export interface Note extends RemoteNote {
  /** Not sent yet. */
  pending: boolean
  deleted: boolean
  /** Has something from a friend that was not looked at yet. */
  unread: boolean
  newReplies: Reply[]
  removedReplies: string[]
}
export const isBookmark = (note: Pick<RemoteNote, 'color'>) => note.color === 'bookmark'
export const colorOf = ({ color }: Pick<RemoteNote, 'color'>) => color === 'bookmark' ? 'var(--ribbon)' : COLORS[color]

export type Draft = Pick<Note, 'book' | 'locator' | 'fraction' | 'quote' | 'text' | 'color'>

interface Schema extends DBSchema {
  notes: { key: string; value: Note; indexes: { book: string } }
  meta: { key: string; value: boolean }
}

/** The notes on this device. Apart from the books, so that those never need converting. */
export class NoteStore {
  #db: IDBPDatabase<Schema>
  private constructor(db: IDBPDatabase<Schema>) { this.#db = db }

  static async open(name: string) {
    return new NoteStore(await openDB<Schema>(name, 1, {
      upgrade(db) {
        db.createObjectStore('notes', { keyPath: 'id' }).createIndex('book', 'book')
        db.createObjectStore('meta')
      },
    }))
  }

  close() { this.#db.close() }
  get(id: string) { return this.#db.get('notes', id) }
  all() { return this.#db.getAll('notes') }
  of(book: string) { return this.#db.getAllFromIndex('notes', 'book', book) }

  /** Whether the server's notes have been here before. */
  async started() { return !!await this.#db.get('meta', 'started') }
  async start() { await this.#db.put('meta', true, 'started') }

  /** Changes or removes (null) a note as one step that nothing can interrupt. */
  async change(id: string, change: (old: Note | undefined) => Note | null | undefined) {
    const tx = this.#db.transaction('notes', 'readwrite')
    const note = change(await tx.store.get(id))
    if (note) await tx.store.put(note)
    else if (note === null) await tx.store.delete(id)
    await tx.done
    return note
  }
}

interface Handlers {
  /** A friend shared a note or replied to one. */
  onNews?: (note: Note, what: 'note' | 'reply') => void
  onChange?: () => void
  /** Something was changed here, and waits to be sent. */
  onEdit?: () => void
}

const local = { pending: false, deleted: false, unread: false, newReplies: [], removedReplies: [] } satisfies Partial<Note>

/** Marked text and comments: kept here, and exchanged with the server. */
export class Notes {
  #store: NoteStore
  #api: Api
  #on: Handlers
  #rev: number | null = null
  /** Whether the server knows notes. Without that they stay on this device. */
  synced = false

  constructor(store: NoteStore, api: Api, handlers: Handlers = {}) {
    this.#store = store
    this.#api = api
    this.#on = handlers
  }

  get(id: string) { return this.#store.get(id) }

  /** In the order of the text. */
  async list(book: string) {
    return (await this.#store.of(book)).filter(n => !n.deleted)
      .sort((a, b) => a.fraction - b.fraction || a.locator.localeCompare(b.locator, 'en', { numeric: true }) || a.editedAt - b.editedAt)
  }

  /** Whether something here has not reached the server. */
  async waiting() { return this.synced && (await this.#store.all()).some(n => n.pending || n.newReplies.length > 0 || n.removedReplies.length > 0) }

  async unread() { return (await this.#store.all()).filter(n => n.unread && !n.deleted) }

  async add(draft: Draft) {
    const note: Note = { ...local, ...draft, id: crypto.randomUUID(), editedAt: Date.now(), by: null, sharedWith: [], replies: [], pending: true }
    await this.#store.change(note.id, () => note)
    this.#on.onChange?.()
    this.#on.onEdit?.()
    return note
  }

  edit(id: string, change: Partial<Pick<Note, 'text' | 'color'>>) {
    return this.#change(id, note => ({ ...note, ...change, editedAt: Date.now(), pending: true }))
  }

  remove(id: string) { return this.#change(id, note => ({ ...note, deleted: true, pending: true })) }

  reply(id: string, text: string) {
    const reply: Reply = { id: crypto.randomUUID(), by: null, text, at: Date.now() }
    return this.#change(id, note => ({ ...note, replies: [...note.replies, reply], newReplies: [...note.newReplies, reply] }))
  }

  removeReply(id: string, replyId: string) {
    return this.#change(id, note => ({
      ...note, replies: note.replies.filter(r => r.id !== replyId), newReplies: note.newReplies.filter(r => r.id !== replyId),
      removedReplies: [...note.removedReplies, replyId],
    }))
  }

  async seen(ids: string[]) {
    for (const id of ids) await this.#store.change(id, note => note && { ...note, unread: false })
    if (ids.length) this.#on.onChange?.()
  }

  /** Needs the server, unlike everything above. */
  async share(id: string, name: string) {
    await this.#send(id)
    await this.#api.shareNote(id, name)
    await this.#fetch()
  }
  async unshare(id: string, name: string) {
    await this.#api.unshareNote(id, name)
    await this.#fetch()
  }

  /** Sends what is new here, and fetches the rest if `rev` shows that something changed. */
  async exchange(rev: number | undefined) {
    this.synced = rev !== undefined
    if (rev === undefined) return
    let sent = false
    for (const note of await this.#store.all()) {
      if (!note.pending && !note.newReplies.length && !note.removedReplies.length) continue
      sent = true
      try {
        await this.#send(note.id)
      } catch (error) {
        // One note the server does not want must not hold up the others.
        if (!(error instanceof RefusedError)) throw error
        console.warn('Note not sent:', error)
      }
    }
    if (sent || rev !== this.#rev) await this.#fetch()
  }

  async #change(id: string, change: (note: Note) => Note) {
    await this.#store.change(id, note => note && change(note))
    this.#on.onChange?.()
    this.#on.onEdit?.()
  }

  async #send(id: string) {
    const note = await this.#store.get(id)
    if (!note) return
    if (note.deleted) {
      await this.#api.deleteNote(id)
      await this.#store.change(id, () => null)
      return
    }
    if (note.pending) {
      const { note: stored } = await this.#api.saveNote(note)
      if (!stored) return void await this.#store.change(id, () => null) // deleted on another device
      await this.#store.change(id, now => {
        if (!now) return now
        // Changed again while this was on its way: that goes next.
        if (now.editedAt !== note.editedAt || now.deleted) return now
        const { text, color, editedAt, locator, fraction, quote } = stored
        return { ...now, text, color, editedAt, locator, fraction, quote, pending: false }
      })
    }
    for (const reply of note.newReplies) {
      await this.#api.reply(id, reply)
      await this.#store.change(id, now => now && { ...now, newReplies: now.newReplies.filter(r => r.id !== reply.id) })
    }
    for (const replyId of note.removedReplies) {
      await this.#api.removeReply(id, replyId)
      await this.#store.change(id, now => now && { ...now, removedReplies: now.removedReplies.filter(r => r !== replyId) })
    }
  }

  async #fetch() {
    // Noted before asking, so that notes written meanwhile are not mistaken for missing ones.
    const known = (await this.#store.all()).filter(n => !n.pending).map(n => n.id)
    const { rev, notes, deleted } = await this.#api.notes()
    const started = await this.#store.started()
    for (const remote of notes) {
      let what: 'note' | 'reply' | null = null
      const note = await this.#store.change(remote.id, old => {
        what = null
        if (!old) {
          if (remote.by && started) what = 'note'
          return { ...local, ...remote, unread: !!what }
        }
        const removed = new Set(old.removedReplies), had = new Set(old.replies.map(r => r.id)), listed = new Set(remote.replies.map(r => r.id))
        if (remote.replies.some(r => r.by && !had.has(r.id))) what = 'reply'
        const replies = [...remote.replies.filter(r => !removed.has(r.id)), ...old.newReplies.filter(r => !listed.has(r.id))]
        const mine = old.pending ? { text: old.text, color: old.color, editedAt: old.editedAt } : {}
        return { ...old, ...remote, ...mine, replies, unread: old.unread || !!what }
      })
      if (note && what) this.#on.onNews?.(note, what)
    }
    const listed = new Set(notes.map(n => n.id)), gone = new Set(deleted)
    for (const id of known) if (!listed.has(id)) await this.#store.change(id, note => {
      if (!note || note.pending) return note
      // The server lost it, for example because a backup was restored.
      return note.by || gone.has(id) ? null : { ...note, pending: true }
    })
    if (!started) await this.#store.start()
    this.#rev = rev
    this.#on.onChange?.()
  }
}
