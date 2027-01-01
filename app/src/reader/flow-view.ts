import '../../vendor/foliate-js/view.js'
import { bookCss, type Appearance } from '../appearance.ts'
import { zoneOf, type FlowBook, type FlowTocItem, type ReaderView, type TocItem, type ViewHandlers } from './types.ts'

interface Renderer extends HTMLElement {
  userActed: boolean
  setStyles?: (css: string) => void
  start: number
  end: number
  viewSize: number
}
interface FoliateView extends HTMLElement {
  renderer: Renderer
  lastLocation: { cfi: string; fraction?: number; tocItem?: { label?: string } } | null
  open(book: FlowBook): Promise<void>
  init(options: { lastLocation?: string }): Promise<void>
  goTo(target: string): Promise<unknown>
  goToFraction(fraction: number): Promise<void>
  next(): Promise<void>
  prev(): Promise<void>
  close(): void
}

/** FB2, EPUB and TXT: text that is laid out to fit the screen. */
export class FlowView implements ReaderView {
  readonly element = document.createElement('foliate-view') as FoliateView
  readonly toc: TocItem[]
  #book: FlowBook
  #on: ViewHandlers
  #appearance: Appearance
  #resizes = new ResizeObserver(() => this.#setActing(false))
  #acting = false
  #lastWheel = 0
  /** Whether the page was at an end of the chapter when it last came to rest. */
  #edges = { start: false, end: false }

  constructor(book: FlowBook, appearance: Appearance, handlers: ViewHandlers) {
    this.#book = book
    this.#appearance = appearance
    this.#on = handlers
    this.toc = flatten(book.toc ?? [])
  }

  async open(locator: string | null, fraction: number) {
    const view = this.element
    view.addEventListener('load', e => this.#onLoad((e as CustomEvent<{ doc: Document }>).detail.doc))
    view.addEventListener('link', e => {
      e.preventDefault()
      this.#on.onLink((e as CustomEvent<{ href: string }>).detail.href)
    })
    view.addEventListener('external-link', e => {
      e.preventDefault()
      this.#on.onExternalLink((e as CustomEvent<{ href_: string }>).detail.href_)
    })
    await view.open(this.#book)
    view.renderer.addEventListener('relocate', e => this.#onRelocate((e as CustomEvent<{ reason: string }>).detail.reason))
    // Dragging the scrollbar happens outside the book's own document.
    view.addEventListener('pointerdown', () => { if (this.#scrolled) this.#setActing(true) })
    view.addEventListener('wheel', e => this.#onWheel(e), { passive: true })
    view.addEventListener('click', e => this.#on.onTap(zoneOf(e.clientX, view)))
    this.#resizes.observe(view)
    this.apply(this.#appearance)
    if (locator) await view.init({ lastLocation: locator }).catch(console.error)
    if (!view.lastLocation) await (fraction > 0 ? view.goToFraction(fraction) : view.init({}))
  }

  next() { this.#setActing(true); return this.element.next() }
  prev() { this.#setActing(true); return this.element.prev() }
  goToFraction(fraction: number) { this.#setActing(true); return this.element.goToFraction(fraction) }
  async goToTarget(target: string) { this.#setActing(true); await this.element.goTo(target) }
  async show(target: string) { this.#setActing(false); await this.element.goTo(target) }

  apply(appearance: Appearance) {
    this.#appearance = appearance
    this.#setActing(false)
    const { renderer } = this.element
    const { margins } = appearance
    const attributes = {
      flow: this.#scrolled ? 'scrolled' : 'paginated',
      gap: `${4 + margins * 3}%`,
      // At the medium setting and above, the bars never cover the text.
      margin: `${32 + margins * 11}px`,
      'max-inline-size': `${900 - margins * 80}px`,
      'max-column-count': appearance.twoColumns ? '2' : '1',
    }
    for (const [name, value] of Object.entries(attributes))
      if (renderer.getAttribute(name) !== value) renderer.setAttribute(name, value)
    renderer.setStyles?.(bookCss(appearance))
  }

  destroy() {
    this.#resizes.disconnect()
    this.element.close()
    this.element.remove()
    this.#book.destroy?.()
  }

  get #scrolled() { return this.#appearance.flow === 'scroll' }

  /** Remembers whether the next moves come from the reader. Layout changes and jumps by the app do not. */
  #setActing(acting: boolean) {
    this.#acting = acting
    if (this.element.renderer) this.element.renderer.userActed = acting
  }

  #onRelocate(reason: string) {
    const location = this.element.lastLocation
    if (!location) return
    const { start, end, viewSize } = this.element.renderer
    this.#edges = { start: start <= 2, end: end >= viewSize - 2 }
    this.#on.onMove({
      locator: location.cfi,
      fraction: Math.min(1, Math.max(0, location.fraction ?? 0)),
      label: location.tocItem?.label ?? '',
      byReader: this.#acting && reason !== 'anchor' && reason !== 'selection',
    })
  }

  #onWheel(event: WheelEvent) {
    if (event.ctrlKey) return
    const delta = event.deltaY || event.deltaX
    const pause = event.timeStamp - this.#lastWheel
    if (this.#scrolled) {
      this.#setActing(true)
      // Only a new flick leaves the chapter, so the tail of the last one cannot run through several.
      this.#lastWheel = event.timeStamp
      if (pause > 250) this.#leaveChapter(delta)
      return
    }
    // One turn per flick: touchpads send dozens of events for each.
    if (Math.abs(delta) < 8 || pause < 250) return
    this.#lastWheel = event.timeStamp
    void (delta > 0 ? this.next() : this.prev())
  }

  /** In scrolling mode, goes on to the next or previous chapter if this one has no more to scroll. */
  #leaveChapter(direction: number) {
    if (direction > 0 ? this.#edges.end : this.#edges.start) void (direction > 0 ? this.next() : this.prev())
  }

  #onLoad(doc: Document) {
    doc.addEventListener('wheel', e => this.#onWheel(e), { passive: true })
    doc.addEventListener('touchmove', () => this.#setActing(true), { passive: true })
    let touchY = 0, swiping = false
    doc.addEventListener('touchstart', e => {
      touchY = e.touches[0].screenY
      swiping = this.#scrolled && e.touches.length === 1
    }, { passive: true })
    doc.addEventListener('touchend', e => {
      const moved = touchY - e.changedTouches[0].screenY
      if (swiping && Math.abs(moved) > 60) this.#leaveChapter(moved)
    })
    doc.addEventListener('keydown', e => {
      if (this.#scrolled && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        this.#setActing(true)
        if (!e.repeat) this.#leaveChapter(e.key === 'ArrowDown' ? 1 : -1)
      }
      this.#on.onKey(e)
    })
    doc.addEventListener('click', e => {
      if ((e.target as Element).closest?.('a[href]') || doc.getSelection()?.type === 'Range') return
      const frame = doc.defaultView!.frameElement!.getBoundingClientRect()
      this.#on.onTap(zoneOf(frame.left + e.clientX, this.element))
    })
  }
}

const flatten = (items: FlowTocItem[], depth = 0): TocItem[] => items.flatMap(item => [
  ...item.label?.trim() && item.href ? [{ label: item.label.trim(), depth, target: item.href }] : [],
  ...flatten(item.subitems ?? [], depth + 1),
])
