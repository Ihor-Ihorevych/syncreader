import { Api, AuthError } from './api.ts'
import { Notes, NoteStore, type Note } from './notes.ts'
import { Store, type Book } from './store.ts'
import { Sync, type PlaceEvent } from './sync.ts'

export interface Session { server: string; username: string; device: string; token: string | null }

const KEY = 'session'
const RETRY_MS = 30_000
const RECONNECT_MS = [1000, 3000, 10_000, 30_000]

export function loadSession(): Session | null {
  try { return JSON.parse(localStorage.getItem(KEY) ?? 'null') } catch { return null }
}
export const saveSession = (session: Session) => localStorage.setItem(KEY, JSON.stringify(session))

/** One logged-in account on this device, and when it syncs. */
export class App extends EventTarget {
  session: Session
  api: Api
  store: Store
  sync: Sync
  notes: Notes
  #noteStore: NoteStore
  #stop = new AbortController()
  #soon: ReturnType<typeof setTimeout> | undefined
  #retry: ReturnType<typeof setInterval>
  #live: AbortController | null = null

  private constructor(session: Session, store: Store, noteStore: NoteStore) {
    super()
    this.session = session
    this.store = store
    this.api = new Api(session.server, session.token)
    this.sync = new Sync(store, this.api, {
      onPlace: event => this.dispatchEvent(new CustomEvent<PlaceEvent>('place', { detail: event })),
      onShared: book => this.dispatchEvent(new CustomEvent<Book>('shared', { detail: book })),
      onChange: () => this.dispatchEvent(new Event('change')),
    })
    this.#noteStore = noteStore
    this.notes = this.sync.notes = new Notes(noteStore, this.api, {
      onNews: note => this.dispatchEvent(new CustomEvent<Note>('news', { detail: note })),
      onChange: () => this.dispatchEvent(new Event('change')),
      onEdit: () => this.syncSoon(300),
    })
    const { signal } = this.#stop
    addEventListener('online', () => this.syncAll(), { signal })
    addEventListener('focus', () => this.syncSoon(0), { signal })
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') { this.syncSoon(0); void this.#listen() }
      else this.#live?.abort() // saves the phone's battery; coming back catches up
    }, { signal })
    void this.#listen()
    this.#retry = setInterval(() => { if (this.sync.status === 'offline') this.syncAll() }, RETRY_MS)
  }

  static async open(session: Session) {
    const name = `${session.server}:${session.username.toLowerCase()}`
    return new App(session, await Store.open(`syncreader:${name}`), await NoteStore.open(`syncreader-notes:${name}`))
  }

  syncAll() {
    void this.sync.refresh()
    void this.sync.transfer()
  }

  /** Syncs as soon as another device changes something, for as long as the app is on screen. */
  async #listen() {
    this.#live?.abort()
    const live = this.#live = new AbortController()
    for (let failures = 0; !live.signal.aborted; failures++) {
      try {
        await this.api.listen(() => { failures = 0; this.syncSoon(0) }, live.signal)
      } catch (error) {
        if (error instanceof AuthError) return this.syncSoon(0) // which reports it
      }
      await new Promise(resolve => setTimeout(resolve, RECONNECT_MS[Math.min(failures, RECONNECT_MS.length - 1)]))
    }
  }

  /** Exchanges places after a pause, so flipping through pages sends only the last one. */
  syncSoon(delay = 1000) {
    clearTimeout(this.#soon)
    this.#soon = setTimeout(() => void this.sync.refresh(), delay)
  }

  close() {
    this.#stop.abort()
    this.#live?.abort()
    clearTimeout(this.#soon)
    clearInterval(this.#retry)
    this.store.close()
    this.#noteStore.close()
  }
}
