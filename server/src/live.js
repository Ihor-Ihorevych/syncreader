/** Connections kept open by running apps, so they hear at once when something changes. */
export class Live {
  #open = new Map() // response -> { userId, token }
  #beat

  /** `isValid` is asked at every beat, because a password change comes from another process. */
  constructor({ isValid, beatMs = 25_000 }) {
    this.#beat = setInterval(() => {
      for (const [res, { token }] of this.#open) {
        if (isValid(token)) res.write(':\n\n') // keeps routers and proxies from dropping a quiet connection
        else res.end()
      }
    }, beatMs).unref()
  }

  add(res, userId, token) {
    res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' })
    this.#open.set(res, { userId, token })
    res.on('close', () => this.#open.delete(res))
    res.write('data: hello\n\n')
  }

  /** Tells the account's other devices. What changed, they find out by syncing. */
  changed(userId, byToken) {
    for (const [res, to] of this.#open) if (to.userId === userId && to.token !== byToken) res.write('data: changed\n\n')
  }

  end(token) {
    for (const [res, to] of this.#open) if (to.token === token) res.end()
  }

  endOthers(userId, token) {
    for (const [res, to] of this.#open) if (to.userId === userId && to.token !== token) res.end()
  }

  close() {
    clearInterval(this.#beat)
    for (const res of this.#open.keys()) res.end()
  }
}
