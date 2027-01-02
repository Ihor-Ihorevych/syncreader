import '../../vendor/foliate-js/view.js'
import { bookCss, type Appearance } from '../appearance.ts'
import type { Spot } from '../pace.ts'
import { excerpt, findAll, PageText } from './find.ts'
import { zoneOf, type FlowBook, type FlowTocItem, type Hit, type Mark, type ReaderView, type TocItem, type ViewHandlers } from './types.ts'

interface Renderer extends HTMLElement {
  userActed: boolean
  setStyles?: (css: string) => void
  start: number
  end: number
  viewSize: number
  size: number
  getContents(): { index: number; doc: Document; overlayer?: Overlayer }[]
}
/** Draws over the text, and again whenever the layout changes. */
interface Overlayer {
  add(key: string, range: Range, draw: (rects: Iterable<DOMRect>) => SVGElement): void
  remove(key: string): void
}
type Resolved = { index: number; anchor?: (doc: Document) => Element | Range | null } | null | undefined
interface FoliateView extends HTMLElement {
  renderer: Renderer
  lastLocation: { cfi: string; range: Range; fraction?: number; tocItem?: { label?: string } } | null
  open(book: FlowBook): Promise<void>
  init(options: { lastLocation?: string }): Promise<void>
  goTo(target: string): Promise<unknown>
  goToFraction(fraction: number): Promise<void>
  next(): Promise<void>
  prev(): Promise<void>
  close(): void
  getCFI(index: number, range: Range): string
  resolveNavigation(target: string): Resolved
}

const MAX_FOOTNOTE = 2000
const MAX_TOP = 120
/** The name under which the line for the same text is drawn. */
const SAME = 'same-text'

const hasSelection = (doc: Document) => {
  const selection = doc.getSelection()
  return selection?.type === 'Range' && !!selection.toString().trim()
}

/** Links that look like footnotes: marked as such, raised, or just a number or a star. */
const isNoteLink = (a: HTMLAnchorElement) =>
  (a.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ?? '').includes('noteref') || !!a.closest('sup') || !!a.querySelector('sup')
  || /^[[({*]?\s*(\d{1,4}|\*{0,3})\s*[\])}*]?$/.test(a.textContent.trim())

/** The marked words. If they are not where they were, for example after a change in how books are shown, looks for them. */
function rangeOf(doc: Document, { anchor }: NonNullable<Resolved>, quote: string) {
  const same = (a: string, b: string) => a.replace(/\s/g, '').startsWith(b.replace(/\s/g, ''))
  let range: Range | null = null
  try { const found = anchor?.(doc); if (found && 'toString' in found && 'cloneRange' in found) range = found } catch { /* looked for below */ }
  if (range && same(range.toString(), quote)) return range
  const page = new PageText(doc.body), [span] = findAll(page.text, quote)
  return span ? page.range(span) : null
}

const svg = (tag: string, attributes: Record<string, string | number>) => {
  const element = document.createElementNS('http://www.w3.org/2000/svg', tag) as SVGElement
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value))
  return element
}

function drawMark(rects: Iterable<DOMRect>, { color, style, commented }: Mark) {
  const group = svg('g', { fill: color, 'data-style': style })
  const all = [...rects].filter(r => r.width > 0)
  if (style !== 'line') for (const { left, top, width, height } of all)
    group.append(svg('rect', { x: left, y: top, width, height, 'fill-opacity': style === 'hit' ? 0.45 : 0.32 }))
  // Comments can be told from plain marks by their line.
  if (style === 'line' || commented) for (const { left, bottom, width } of all)
    group.append(svg('rect', { x: left, y: bottom - 2, width, height: 2 }))
  return group
}

const LINE = 3
/** A line in the margin beside this text, in every column it is in. */
function drawLine(rects: Iterable<DOMRect>, doc: Document, pageWidth: number, scrolled: boolean) {
  const { paddingLeft, columnWidth, columnGap } = doc.defaultView!.getComputedStyle(doc.documentElement)
  const margin = parseFloat(paddingLeft)
  const column = pageWidth / Math.max(1, Math.round(pageWidth / (parseFloat(columnWidth) + parseFloat(columnGap))))
  const spans = new Map<number, { top: number; bottom: number }>()
  for (const { left, top, bottom, width, height } of rects) {
    if (!width || !height) continue
    const at = scrolled ? 0 : Math.floor(left / column), span = spans.get(at)
    spans.set(at, { top: Math.min(top, span?.top ?? top), bottom: Math.max(bottom, span?.bottom ?? bottom) })
  }
  const group = svg('g', { 'data-same': '' })
  // Lighter on dark pages.
  group.style.fill = 'light-dark(#b3263a, #e0596c)'
  for (const [at, { top, bottom }] of spans) {
    const text = scrolled ? doc.body.getBoundingClientRect().left : at * column + margin
    group.append(svg('rect', { x: text - LINE - Math.min(9, (margin - LINE) / 2), y: top, width: LINE, height: bottom - top, rx: LINE / 2 }))
  }
  return group
}

/** FB2, EPUB, Kindle and TXT: text that is laid out to fit the screen. */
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
  #marks: Mark[] = []
  #sameText: string | null = null
  /** What the table of contents leads to, by chapter file. Worked out when first needed. */
  #entries: Map<number, NonNullable<Resolved>[]> | null = null
  /** Set while a tap is handled: it put a selection away, or it was on marked text. */
  #hadSelection = false
  #onMarked = false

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
      const { a, href } = (e as CustomEvent<{ a: HTMLAnchorElement; href: string }>).detail
      void (isNoteLink(a) ? this.#footnote(href) : Promise.resolve(null)).catch(() => null)
        .then(text => text ? this.#on.onFootnote(text, href) : this.#on.onLink(href))
    })
    view.addEventListener('create-overlay', () => setTimeout(() => this.#drawMarks(this.#marks)))
    view.addEventListener('show-annotation', e => {
      const { value } = (e as CustomEvent<{ value: string }>).detail
      if (!this.#marks.some(m => m.locator === value && m.style !== 'hit')) return
      this.#onMarked = true
      this.#on.onMark(value)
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

  setMarks(marks: Mark[]) {
    const old = this.#marks
    this.#marks = marks
    const overlayer = this.element.renderer?.getContents()[0]?.overlayer
    for (const { locator } of old) overlayer?.remove(locator)
    this.#drawMarks(marks)
  }

  setSameText(locator: string | null) {
    this.#sameText = locator
    this.setMarks(this.#marks)
  }

  shows(locator: string) {
    const range = this.#rangeHere(locator), page = this.element.lastLocation?.range
    return !!range && page?.startContainer.ownerDocument === range.startContainer.ownerDocument
      && range.compareBoundaryPoints(Range.END_TO_START, page) < 0 && range.compareBoundaryPoints(Range.START_TO_END, page) > 0
  }

  /** The text at this address, if it is in the chapter on screen. */
  #rangeHere(locator: string) {
    const [shown] = this.element.renderer?.getContents() ?? [], resolved = this.element.resolveNavigation(locator)
    return shown && resolved?.index === shown.index ? rangeOf(shown.doc, resolved, '') : null
  }

  #drawMarks(marks: Mark[]) {
    const [shown] = this.element.renderer?.getContents() ?? []
    if (!shown?.overlayer) return
    // Before the marks, because a tap finds the last one drawn.
    shown.overlayer.remove(SAME)
    const same = this.#sameText && this.#rangeHere(this.#sameText)
    if (same) shown.overlayer.add(SAME, same, rects => drawLine(rects, shown.doc, this.element.renderer.size, this.#scrolled))
    for (const mark of marks) {
      const resolved = this.element.resolveNavigation(mark.locator)
      if (resolved?.index !== shown.index) continue
      const range = rangeOf(shown.doc, resolved, mark.quote)
      if (range) shown.overlayer.add(mark.locator, range, rects => drawMark(rects, mark))
    }
  }

  top() {
    const [shown] = this.element.renderer?.getContents() ?? [], location = this.element.lastLocation
    if (!shown || location?.range.startContainer.ownerDocument !== shown.doc) return null
    const { range, cfi } = location, page = new PageText(shown.doc.body)
    const start = page.at(range.startContainer, range.startOffset), here = page.text.slice(start, page.at(range.endContainer, range.endOffset))
    const word = /\S+/.exec(here)
    if (!word) return { locator: cfi, text: '' } // a picture
    const from = start + word.index, text = here.slice(word.index).replace(/\s+/g, ' ').trim()
    return {
      locator: this.element.getCFI(shown.index, page.range({ start: from, end: from + word[0].length })),
      text: text.length > MAX_TOP ? `${text.slice(0, MAX_TOP).replace(/\s\S*$/, '')}…` : text,
    }
  }

  spot(): Spot | null {
    const [shown] = this.element.renderer?.getContents() ?? [], page = this.element.lastLocation?.range
    if (!shown || page?.startContainer.ownerDocument !== shown.doc) return null
    const { index: section, doc } = shown
    const at = (node: Node, offset: number) => {
      const before = doc.createRange()
      before.setStart(doc.body, 0)
      before.setEnd(node, offset)
      return before.toString().length
    }
    const start = at(page.startContainer, page.startOffset), end = at(page.endContainer, page.endOffset), length = doc.body.textContent.length
    return { section, start, end, length, left: this.#chapterEnd(shown, at, end, length) - start || null }
  }

  /** Where the chapter ends, counted from the start of this file: at the next entry in the table of contents, which may be files away. */
  #chapterEnd({ index, doc }: { index: number; doc: Document }, at: (node: Node, offset: number) => number, end: number, length: number) {
    if (!this.toc.length) return NaN
    if (!this.#entries) {
      this.#entries = new Map()
      for (const { target } of this.toc) {
        const entry = this.element.resolveNavigation(target)
        if (entry && entry.index >= 0) this.#entries.set(entry.index, [...this.#entries.get(entry.index) ?? [], entry])
      }
    }
    const next = (this.#entries.get(index) ?? []).flatMap(({ anchor }) => {
      const found = anchor?.(doc)
      return !found ? [] : 'startContainer' in found ? at(found.startContainer, found.startOffset) : at(found, 0)
    }).filter(place => place >= end)
    if (next.length) return Math.min(...next)
    const { sections } = this.#book
    let size = 0
    for (let i = index + 1; i < sections.length && !this.#entries.has(i) && sections[i].linear !== 'no'; i++) size += sections[i].size
    return length + size * length / Math.max(1, sections[index].size)
  }

  isLow(locator: string) {
    const [shown] = this.element.renderer?.getContents() ?? [], resolved = this.element.resolveNavigation(locator)
    if (!shown || resolved?.index !== shown.index) return false
    const box = [...resolved.anchor?.(shown.doc)?.getClientRects() ?? []].find(r => r.width && r.height), { top } = shown.doc.defaultView!.frameElement!.getBoundingClientRect()
    return !!box && top + box.bottom > innerHeight / 2
  }

  deselect() { this.element.renderer?.getContents()[0]?.doc.getSelection()?.removeAllRanges() }

  async *search(query: string): AsyncGenerator<Hit[]> {
    for (const [index, section] of this.#book.sections.entries()) {
      const page = new PageText(((await section.createDocument()) as Document).body)
      yield findAll(page.text, query).map(span => ({ locator: this.element.getCFI(index, page.range(span)), ...excerpt(page.text, span) }))
      await new Promise(resolve => setTimeout(resolve)) // lets the page react in between
    }
  }

  async #footnote(href: string) {
    const resolved = this.#book.resolveHref(href)
    if (!resolved) return null
    const target = resolved.anchor?.(await this.#book.sections[resolved.index].createDocument() as Document)
    const element = target && 'closest' in target ? target.closest('li, p, aside, dd, td, div, section') : null
    const text = element ? new PageText(element).text.trim() : ''
    return text.length <= MAX_FOOTNOTE ? text : null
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
    let timer: ReturnType<typeof setTimeout>
    doc.addEventListener('selectionchange', () => {
      clearTimeout(timer)
      timer = setTimeout(() => this.#onSelection(doc), 200)
    })
    doc.addEventListener('pointerdown', () => {
      this.#hadSelection = hasSelection(doc)
      this.#onMarked = false
    })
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
      if ((e.target as Element).closest?.('a[href]') || hasSelection(doc)) return
      if (this.#hadSelection) return this.#on.onSelect(null)
      const frame = doc.defaultView!.frameElement!.getBoundingClientRect()
      const zone = zoneOf(frame.left + e.clientX, this.element)
      setTimeout(() => { if (!this.#onMarked) this.#on.onTap(zone) }) // the marks hear of the same tap
    })
  }

  #onSelection(doc: Document) {
    const [shown] = this.element.renderer?.getContents() ?? []
    if (shown?.doc !== doc) return
    if (!hasSelection(doc)) return this.#on.onSelect(null)
    const selection = doc.getSelection()!, range = selection.getRangeAt(0)
    const rects = [...range.getClientRects()], frame = doc.defaultView!.frameElement!.getBoundingClientRect()
    const view = this.element.getBoundingClientRect()
    // Only what is on this page: a selection may go on over the next ones.
    const visible = rects.filter(r => frame.left + r.right > view.left && frame.left + r.left < view.right && frame.top + r.bottom > view.top && frame.top + r.top < view.bottom)
    if (!visible.length) return
    this.#on.onSelect({
      locator: this.element.getCFI(shown.index, range), text: selection.toString().replace(/\s+/g, ' ').trim(),
      box: {
        top: frame.top + Math.min(...visible.map(r => r.top)), bottom: frame.top + Math.max(...visible.map(r => r.bottom)),
        left: frame.left + Math.min(...visible.map(r => r.left)), right: frame.left + Math.max(...visible.map(r => r.right)),
      },
    })
  }
}

const flatten = (items: FlowTocItem[], depth = 0): TocItem[] => items.flatMap(item => [
  ...item.label?.trim() && item.href ? [{ label: item.label.trim(), depth, target: item.href }] : [],
  ...flatten(item.subitems ?? [], depth + 1),
])
