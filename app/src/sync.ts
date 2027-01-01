import { AuthError, RefusedError, type Api, type Friends, type Reader } from './api.ts'
import type { Notes } from './notes.ts'
import type { Book, Place, Store } from './store.ts'

export type Status = 'synced' | 'offline' | 'signed-out'

/**
 * moved: another device read more recently, so this device's place was replaced.
 * other: another device had moved, but the reading on this device is newer.
 */
export interface PlaceEvent { type: 'moved' | 'other'; id: string; place: Place }

interface Handlers { onPlace?: (event: PlaceEvent) => void; onChange?: () => void; onShared?: (book: Book) => void }

/** Names the upload after the book, so other devices can show a proper title before downloading it. */
function uploadName({ title, name }: Book) {
  const extension = /(\.fb2)?\.\w+$/i.exec(name)?.[0] ?? ''
  return title ? title.replace(/[\\/]/g, '-').slice(0, 200) + extension : name
}

export const hashOf = async (file: Blob) => {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}

export class Sync {
  #store: Store
  #api: Api
  #on: Handlers
  status: Status = 'synced'
  /** Books the server refused, with its reason. Tried again after a restart. */
  problems = new Map<string, string>()

  /** Null until the server has answered, or if it is too old to know friends. */
  friends: Friends | null = null
  /** Whether friends and this account see each other's progress. Null if the server cannot do that. */
  showsProgress: boolean | null = null
  /** How far friends are, by book. */
  readers = new Map<string, Reader[]>()
  notes: Notes | null = null
  #caughtUp = false

  constructor(store: Store, api: Api, handlers: Handlers = {}) {
    this.#store = store
    this.#api = api
    this.#on = handlers
  }

  /** Fetches the library and exchanges reading places. Quick, so it never waits for uploads. */
  refresh = oneAtATime(() => this.#attempt(async () => {
    // Noted before asking, so books uploaded meanwhile are not mistaken for missing ones.
    const known = new Set((await this.#store.all()).filter(b => b.onServer).map(b => b.id))
    const remote = await this.#api.library()
    const overtaken = new Map<string, Place>()
    this.readers = new Map(remote.books.map(b => [b.id, b.readers ?? []]))
    for (const { position, readers: _, ...book } of remote.books) {
      const old = await this.#store.get(book.id)
      if (old?.deleting) continue
      if (!old || !old.onServer || old.name !== book.name || old.addedAt !== book.addedAt || (old.from ?? null) !== (book.from ?? null)) {
        const added = await this.#store.addRemote(book, position)
        if (!old && book.from && this.#caughtUp) this.#on.onShared?.(added)
      }
      if (old && position) await this.#receivePlace(book.id, position, overtaken)
    }
    for (const id of remote.deleted) if (known.has(id)) await this.#store.forget(id)
    const listed = new Set([...remote.deleted, ...remote.books.map(b => b.id)])
    for (const id of known) if (!listed.has(id)) {
      // The server lost it, for example because a backup was restored.
      const book = await this.#store.get(id)
      if (book?.hasFile) await this.#store.update(id, () => ({ onServer: false }))
      else await this.#store.forget(id)
    }
    for (const book of await this.#store.list())
      if (book.pending && book.place) await this.#sendPlace(book.id, book.place, overtaken.get(book.id))
    // Said only here: `transfer` may have had nothing to send, which proves nothing.
    this.status = 'synced'
    this.friends = remote.friends ?? null
    this.showsProgress = remote.progress ?? null
    await this.notes?.exchange(remote.notes)
    this.#caughtUp = true
  }))

  /** Sends deletions and new books. */
  transfer = oneAtATime(() => this.#attempt(async () => {
    for (const book of await this.#store.all()) {
      if (this.problems.has(book.id)) continue
      try {
        if (book.deleting) {
          await this.#api.delete(book.id)
          // Unless it was added again in the meantime.
          if ((await this.#store.get(book.id))?.deleting) await this.#store.forget(book.id)
          else await this.#store.update(book.id, () => ({ onServer: false }))
        } else if (!book.onServer && book.hasFile) {
          const file = await this.#store.file(book.id)
          if (!file) continue
          await this.#api.upload(book.id, uploadName(book), file)
          await this.#store.update(book.id, () => ({ onServer: true }))
          this.#on.onChange?.()
        }
      } catch (error) {
        if (!(error instanceof RefusedError)) throw error
        this.problems.set(book.id, error.message)
      }
    }
  }))

  async download(id: string) {
    const file = await this.#api.download(id)
    if (await hashOf(file) !== id) throw new Error('The book was damaged on the way. Try again.')
    await this.#store.addFile(id, file)
    return file
  }

  /** Last chance to send a place while the app is closing. If it fails, it is sent next time. */
  sendLast(id: string, place: Place) {
    this.#api.savePlace(id, place, { last: true }).catch(() => {})
  }

  async #receivePlace(id: string, place: Place, overtaken: Map<string, Place>) {
    let moved = false
    await this.#store.update(id, book => {
      if (place.readAt === book.serverReadAt) return {}
      // Older than what the server once had: it was restored from a backup, so send ours again.
      if (place.readAt < book.serverReadAt) return { pending: true, serverReadAt: place.readAt }
      if (book.pending) {
        overtaken.set(id, place)
        return { serverReadAt: place.readAt }
      }
      moved = place.locator !== book.place?.locator
      return { place, serverReadAt: place.readAt }
    })
    if (moved) this.#on.onPlace?.({ type: 'moved', id, place })
  }

  async #sendPlace(id: string, sent: Place, overtaken: Place | undefined) {
    const { accepted, position } = await this.#api.savePlace(id, sent)
    let moved = false
    await this.#store.update(id, book => {
      const serverReadAt = position.readAt
      // A page was turned while this one was on its way: that one goes next.
      if (book.place?.readAt !== sent.readAt || book.place.locator !== sent.locator) return { serverReadAt }
      moved = position.locator !== sent.locator
      return { place: position, pending: false, serverReadAt }
    })
    if (moved) this.#on.onPlace?.({ type: 'moved', id, place: position })
    else if (accepted && overtaken && overtaken.locator !== sent.locator)
      this.#on.onPlace?.({ type: 'other', id, place: overtaken })
  }

  async #attempt(work: () => Promise<void>) {
    try {
      await work()
    } catch (error) {
      this.status = error instanceof AuthError ? 'signed-out' : 'offline'
      if (!(error instanceof AuthError) && !isNetworkError(error)) console.warn('Sync failed:', error)
    }
    this.#on.onChange?.()
  }
}

const isNetworkError = (error: unknown) =>
  error instanceof TypeError || error instanceof DOMException && error.name === 'TimeoutError'

/** Calls made during a run share one more run afterwards, so the newest changes are always covered. */
function oneAtATime(work: () => Promise<void>) {
  let running: Promise<void> | null = null
  let next: Promise<void> | null = null
  return function run(): Promise<void> {
    if (!running) return running = work().finally(() => { running = null })
    return next ??= running.then(() => { next = null; return run() })
  }
}
