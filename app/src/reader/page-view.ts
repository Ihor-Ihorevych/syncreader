import type { Appearance } from '../appearance.ts'
import { excerpt, findAll } from './find.ts'
import { zoneOf, type Hit, type PageSource, type ReaderView, type TocItem, type ViewHandlers } from './types.ts'

const MAX_PIXELS = 16_000_000

/** PDF and comics: pages with a fixed layout, shown one at a time. */
export class PageView implements ReaderView {
  readonly element = document.createElement('div')
  readonly toc: TocItem[]
  #source: PageSource
  #on: ViewHandlers
  #appearance: Appearance
  #page = 1
  #cancel: (() => void) | null = null
  #drawing = 0
  #lastTurn = 0
  #resizes: ResizeObserver

  constructor(source: PageSource, appearance: Appearance, handlers: ViewHandlers) {
    this.#source = source
    this.#appearance = appearance
    this.#on = handlers
    this.toc = source.toc
    this.element.className = 'page-view'
    this.element.tabIndex = -1
    let width = 0, height = 0
    this.#resizes = new ResizeObserver(([{ contentRect: r }]) => {
      if (width && (r.width !== width || r.height !== height)) void this.#draw()
      width = r.width; height = r.height
    })
  }

  async open(locator: string | null, fraction: number) {
    this.element.addEventListener('click', e => this.#on.onTap(zoneOf(e.clientX, this.element)))
    this.element.addEventListener('wheel', e => this.#onWheel(e), { passive: true })
    this.#resizes.observe(this.element)
    await this.#turnTo(pageOf(locator) ?? this.#pageAt(fraction), false)
  }

  async next() {
    const { scrollTop, clientHeight, scrollHeight } = this.element
    if (scrollTop + clientHeight < scrollHeight - 2) this.element.scrollTop += clientHeight * 0.9
    else if (this.#page < this.#source.count) await this.#turnTo(this.#page + 1, true)
  }

  async prev() {
    const { scrollTop, clientHeight } = this.element
    if (scrollTop > 2) this.element.scrollTop -= clientHeight * 0.9
    else if (this.#page > 1) await this.#turnTo(this.#page - 1, true, 'bottom')
  }

  show(locator: string) { return this.#turnTo(pageOf(locator) ?? this.#page, false) }
  goToTarget(target: string) { return this.#turnTo(pageOf(target) ?? this.#page, true) }
  goToFraction(fraction: number) { return this.#turnTo(this.#pageAt(fraction), true) }

  apply(appearance: Appearance) {
    this.#appearance = appearance
    void this.#draw()
  }

  // The pages are pictures, so nothing in them can be selected or marked.
  setMarks() {}
  deselect() {}
  top() { return { locator: `page:${this.#page}`, text: '' } }
  spot() { return null }
  isLow() { return false }
  // Pages are the same on every device.
  setSameText() {}
  shows(locator: string) { return pageOf(locator) === this.#page }

  async *search(query: string): AsyncGenerator<Hit[]> {
    for (let page = 1; page <= this.#source.count; page++) {
      const text = await this.#source.text(page)
      yield findAll(text, query).map(span => ({ locator: `page:${page}`, ...excerpt(text, span) }))
    }
  }

  destroy() {
    this.#resizes.disconnect()
    this.#drawing++
    this.#cancel?.()
    this.element.remove()
    this.#source.destroy()
  }

  #pageAt(fraction: number) { return 1 + Math.round(fraction * (this.#source.count - 1)) }

  async #turnTo(page: number, byReader: boolean, edge: 'top' | 'bottom' = 'top') {
    const { count } = this.#source
    this.#page = Math.min(count, Math.max(1, page))
    this.#on.onMove({
      locator: `page:${this.#page}`,
      fraction: count > 1 ? (this.#page - 1) / (count - 1) : 1,
      label: `Page ${this.#page} of ${count}`,
      byReader,
    })
    await this.#draw(edge)
  }

  /** Draws the current page. If another is asked for meanwhile, this one is dropped. */
  async #draw(edge?: 'top' | 'bottom') {
    const drawing = ++this.#drawing
    this.#cancel?.()
    const page = this.#page
    const { pageZoom } = this.#appearance
    try {
      const { width, height } = await this.#source.size(page)
      if (drawing !== this.#drawing) return
      const whole = Math.min(this.element.offsetWidth / width, this.element.offsetHeight / height)
      const scale = pageZoom === 'page' ? whole
        : pageZoom === 'width' ? this.element.clientWidth / width
        : whole * pageZoom
      const sharpness = Math.min(devicePixelRatio, Math.sqrt(MAX_PIXELS / (width * height * scale ** 2)))
      const canvas = document.createElement('canvas')
      canvas.style.width = `${Math.floor(width * scale)}px`
      canvas.style.height = `${Math.floor(height * scale)}px`
      canvas.setAttribute('role', 'img')
      canvas.setAttribute('aria-label', `Page ${page}`)
      canvas.classList.toggle('inverted', this.#appearance.pageInvert)
      const { done, cancel } = this.#source.render(page, canvas, scale * sharpness)
      this.#cancel = cancel
      await done
      if (drawing !== this.#drawing) return
      this.element.replaceChildren(canvas)
      if (edge) this.element.scrollTop = edge === 'top' ? 0 : this.element.scrollHeight
    } catch (error) {
      if (drawing !== this.#drawing) return
      console.error(error)
      this.element.replaceChildren(Object.assign(document.createElement('p'), { textContent: `Page ${page} can't be shown.` }))
    }
  }

  #onWheel(event: WheelEvent) {
    if (event.ctrlKey || Math.abs(event.deltaY) < 8 || event.timeStamp - this.#lastTurn < 300) return
    const { scrollTop, clientHeight, scrollHeight } = this.element
    const atEdge = event.deltaY > 0 ? scrollTop + clientHeight >= scrollHeight - 2 : scrollTop <= 2
    this.#lastTurn = event.timeStamp
    if (atEdge) void (event.deltaY > 0 ? this.next() : this.prev())
  }
}

const pageOf = (locator: string | null) => {
  const match = /^page:(\d+)$/.exec(locator ?? '')
  return match ? Number(match[1]) : null
}
