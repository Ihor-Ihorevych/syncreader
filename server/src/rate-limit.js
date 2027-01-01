/** Counts attempts per key in fixed windows. In memory, so a restart clears it. */
export class RateLimit {
  #hits = new Map()
  constructor({ max, windowMs, now }) { Object.assign(this, { max, windowMs, now }) }

  /** Records an attempt and says whether it is allowed. */
  allow(key) {
    const now = this.now()
    for (const [k, v] of this.#hits) if (v.until <= now) this.#hits.delete(k)
    const hit = this.#hits.get(key) ?? { count: 0, until: now + this.windowMs }
    this.#hits.set(key, hit)
    return ++hit.count <= this.max
  }
}
