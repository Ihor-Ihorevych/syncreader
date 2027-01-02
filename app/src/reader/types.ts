import type { Appearance } from '../appearance.ts'
import type { Spot } from '../pace.ts'

export interface TocItem { label: string; depth: number; target: string }

export interface Move {
  locator: string
  fraction: number
  /** Chapter name or page number. */
  label: string
  /** True only if the reader moved, rather than the app or a new layout. Only these moves are saved. */
  byReader: boolean
}

export interface ViewHandlers {
  onMove: (move: Move) => void
  onTap: (zone: 'left' | 'middle' | 'right') => void
  onKey: (event: KeyboardEvent) => void
  /** A link to another spot in the book, such as a footnote. */
  onLink: (target: string) => void
  /** A footnote, short enough to show over the page. */
  onFootnote: (text: string, target: string) => void
  /** Text was selected, or no longer is. */
  onSelect: (selected: Selected | null) => void
  /** A tap on marked text. */
  onMark: (locator: string) => void
  onExternalLink: (url: string) => void
}

export interface Selected {
  locator: string
  text: string
  /** Where it is in the window. */
  box: { top: number; bottom: number; left: number; right: number }
}
export interface Mark {
  locator: string
  /** The words it was put on, in case the locator no longer leads to them. */
  quote: string
  color: string
  /** `line` is a friend's, `hit` a search result. */
  style: 'mark' | 'line' | 'hit'
  commented?: boolean
}
export interface Hit { locator: string; before: string; match: string; after: string }

/** What the reading screen needs from a page view, whatever the format. */
export interface ReaderView {
  readonly element: HTMLElement
  readonly toc: TocItem[]
  /** Shows the book at `locator`, or near `fraction` if the locator cannot be found. */
  open(locator: string | null, fraction: number): Promise<void>
  next(): Promise<void>
  prev(): Promise<void>
  /** Moves without counting as reading. */
  show(locator: string): Promise<void>
  goToFraction(fraction: number): Promise<void>
  goToTarget(target: string): Promise<void>
  apply(appearance: Appearance): void
  setMarks(marks: Mark[]): void
  /** Draws a line beside the text that was on another device's screen, or removes it. */
  setSameText(locator: string | null): void
  /** Whether any of this text is on the screen. */
  shows(locator: string): boolean
  /** The first word on the screen, to put a bookmark on, and the words that follow it. Pages have no words. */
  top(): { locator: string; text: string } | null
  /** Where in the text the screen is, or null where that says nothing about reading. */
  spot(): Spot | null
  /** Whether the start of this text is in the lower half of the screen. */
  isLow(locator: string): boolean
  /** The matches, one chapter or page at a time. */
  search(query: string): AsyncGenerator<Hit[]>
  deselect(): void
  destroy(): void
}

/** The parts of a foliate-js book that this app uses or provides. */
export interface FlowBook {
  metadata?: { title?: unknown; author?: unknown; language?: unknown; belongsTo?: { series?: unknown } }
  sections: { id: unknown; load: () => unknown; createDocument: () => unknown; size: number; linear?: string }[]
  toc?: FlowTocItem[] | null
  rendition?: { layout?: string }
  getCover?: () => Promise<Blob | null> | Blob | null
  resolveHref: (href: string) => { index: number; anchor?: (doc: Document) => Element | Range | null } | null | undefined
  splitTOCHref?: (href: string) => unknown
  getTOCFragment?: (doc: Document, id: unknown) => unknown
  isExternal?: (href: string) => boolean
  destroy?: () => void
}
export interface FlowTocItem { label?: string; href?: string; subitems?: FlowTocItem[] | null }

/** A book made of fixed pages, such as a PDF. Pages are numbered from 1. */
export interface PageSource {
  count: number
  toc: TocItem[]
  title: string | null
  author: string | null
  size(page: number): Promise<{ width: number; height: number }>
  text(page: number): Promise<string>
  render(page: number, canvas: HTMLCanvasElement, scale: number): { done: Promise<void>; cancel: () => void }
  destroy(): void
}

export function zoneOf(x: number, element: HTMLElement) {
  const { left, width } = element.getBoundingClientRect()
  const at = (x - left) / width
  return at < 0.3 ? 'left' : at > 0.7 ? 'right' : 'middle'
}
