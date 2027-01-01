import type { Place } from './store.ts'

export class AuthError extends Error {}
/** The server answered, but refused the request. */
export class RefusedError extends Error {}

export interface RemoteBook { id: string; name: string; size: number; addedAt: number; position: Place | null }
export interface RemoteLibrary { books: RemoteBook[]; deleted: string[] }

const QUICK = 15_000
/** The server sends something every 25 seconds, so a longer silence means the connection is dead. */
const SILENCE = 60_000

export class Api {
  server: string
  token: string | null
  fetch: typeof fetch = (...args) => globalThis.fetch(...args)

  constructor(server: string, token: string | null = null) {
    this.server = server.replace(/\/+$/, '')
    this.token = token
  }

  async login(username: string, password: string, device: string) {
    await this.#enter('/login', { username, password, device })
  }

  async register(username: string, password: string, device: string, code: string) {
    await this.#enter('/register', { username, password, device, code })
  }

  async #enter(path: string, body: object) {
    const res = await this.#call('POST', path, { body: JSON.stringify(body), signal: AbortSignal.timeout(QUICK) })
    this.token = (await res.json()).token as string
  }

  async changePassword(current: string, next: string) {
    await this.#call('POST', '/password', { body: JSON.stringify({ current, next }), signal: AbortSignal.timeout(QUICK) })
  }

  async logout() {
    await this.#call('POST', '/logout', { signal: AbortSignal.timeout(QUICK) })
  }

  async library(): Promise<RemoteLibrary> {
    return (await this.#call('GET', '/library', { signal: AbortSignal.timeout(QUICK) })).json()
  }

  /** Calls `onChange` whenever another device changed something, and once at the start. Returns when the connection ends. */
  async listen(onChange: () => void, signal: AbortSignal) {
    const silent = new AbortController()
    let timer = setTimeout(() => silent.abort(), SILENCE)
    try {
      const res = await this.#call('GET', '/events', { signal: AbortSignal.any([signal, silent.signal]) })
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
      for (let unread = ''; ;) {
        const { done, value } = await reader.read()
        if (done) return
        clearTimeout(timer)
        timer = setTimeout(() => silent.abort(), SILENCE)
        const messages = (unread + value).split('\n\n')
        unread = messages.pop()!
        if (messages.some(m => m.startsWith('data:'))) onChange()
      }
    } finally { clearTimeout(timer) }
  }

  async upload(id: string, name: string, file: Blob) {
    await this.#call('PUT', `/books/${id}?name=${encodeURIComponent(name)}`, { body: file })
  }

  async download(id: string): Promise<Blob> {
    return (await this.#call('GET', `/books/${id}`)).blob()
  }

  async delete(id: string) {
    await this.#call('DELETE', `/books/${id}`, { signal: AbortSignal.timeout(QUICK) }, [404])
  }

  /** `last` lets the request finish even if the app is being closed. */
  async savePlace(id: string, place: Place, { last = false } = {}): Promise<{ accepted: boolean; position: Place }> {
    const { locator, fraction, readAt } = place
    const body = JSON.stringify({ locator, fraction, ageMs: Math.max(0, Date.now() - readAt) })
    const init = last ? { body, keepalive: true } : { body, signal: AbortSignal.timeout(QUICK) }
    return (await this.#call('PUT', `/positions/${id}`, init)).json()
  }

  async #call(method: string, path: string, init: RequestInit = {}, accept: number[] = []) {
    const headers: Record<string, string> = this.token ? { authorization: `Bearer ${this.token}` } : {}
    const res = await this.fetch(`${this.server}/api${path}`, { method, headers, ...init })
    if (res.ok || accept.includes(res.status)) return res
    const message = await res.json().then(body => body.error, () => null) ?? `The server answered ${res.status}`
    if (res.status === 401) throw new AuthError(message)
    // 5xx usually means the server is restarting, so callers treat it like being offline.
    throw res.status >= 500 ? new Error(message) : new RefusedError(message)
  }
}
