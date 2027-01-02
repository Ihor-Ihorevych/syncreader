/** Where the page is in the text, counted in letters. */
export interface Spot {
  section: number
  start: number
  end: number
  /** Of the whole section. */
  length: number
  /** From the top of the page to the end of the chapter, or null if the book names no chapters. */
  left: number | null
}

const PAGES = 10
/** Older pages count less and less beyond this many, so that it follows a change. */
const MEMORY = 40
const MIN_MS = 3000
const SLOWEST = 200, FASTEST = 5000 // letters a minute

/** How fast somebody reads, learnt from how long they stay on each page. */
export class Pace {
  #letters = 0
  #ms = 0
  #pages = 0
  #last: { spot: Spot; at: number } | null = null

  constructor(saved?: unknown) {
    const { letters, ms, pages } = (saved ?? {}) as Record<string, unknown>
    if (![letters, ms, pages].every(n => typeof n === 'number' && n > 0 && Number.isFinite(n))) return
    this.#letters = letters as number; this.#ms = ms as number; this.#pages = pages as number
  }
  toJSON() { return { letters: this.#letters, ms: this.#ms, pages: this.#pages } }

  /** The reader has just come to this spot. True if that taught something. */
  at(spot: Spot, now: number) {
    const last = this.#last
    const read = last && advance(last.spot, spot), page = last ? last.spot.end - last.spot.start : 0
    const ms = last ? now - last.at : 0
    const reading = !!read && read > 0 && read <= page * 1.2 + 50
    // Too short to tell: counts together with the next one.
    if (reading && ms < MIN_MS) return false
    this.#last = { spot, at: now }
    const speed = reading ? read / ms * 60_000 : 0
    if (!reading || speed < SLOWEST || speed > FASTEST) return false
    this.#letters += read; this.#ms += ms; this.#pages += Math.min(1, read / page)
    if (this.#pages > MEMORY) {
      const less = MEMORY / this.#pages
      this.#letters *= less; this.#ms *= less; this.#pages = MEMORY
    }
    return true
  }

  /** The time until the next page is not reading time. */
  pause() { this.#last = null }

  /** How long that many letters take, or null if it is too early to say. */
  minutes(letters: number) { return this.#pages >= PAGES - 1e-6 ? letters * this.#ms / this.#letters / 60_000 : null }
}

/** How many letters were read between the tops of these pages, or null after a jump. */
function advance(from: Spot, to: Spot) {
  if (from.section === to.section) return to.start - from.start
  return to.section > from.section && from.end >= from.length - 5 && to.start <= 5 ? from.length - from.start : null
}

export function timeLeft(minutes: number) {
  const whole = Math.max(1, Math.round(minutes)), hours = Math.floor(whole / 60)
  const time = [hours && `${hours} h`, whole % 60 && `${whole % 60} min`].filter(Boolean).join(' ')
  return `${time} left in this chapter`
}
