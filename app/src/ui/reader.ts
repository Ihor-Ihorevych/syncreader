import { isTauri } from '@tauri-apps/api/core'
import type { App } from '../app.ts'
import { keepAwake } from '../awake.ts'
import { colorsOf, isDark, loadAppearance, saveAppearance } from '../appearance.ts'
import { openBook } from '../formats.ts'
import { COLORS, colorOf, isBookmark, type Color, type Draft, type Note } from '../notes.ts'
import { Pace, timeLeft } from '../pace.ts'
import type { Hit, Mark, Move, ReaderView, Selected, ViewHandlers } from '../reader/types.ts'
import type { Place } from '../store.ts'
import type { PlaceEvent } from '../sync.ts'
import { appearancePanel } from './appearance-panel.ts'
import { h, messageOf, percent, toast } from './dom.ts'
import { asText, notesPanel, showNote, swatch } from './notes.ts'
import { fetchBook, titleOf } from './library.ts'

/** How long opening a book waits to hear whether another device has read further. */
const CHECK_MS = 2500
const MAX_QUOTE = 1000
const MAX_HITS = 200
/** Android's web view cannot save files. */
const CAN_SAVE = !(isTauri() && /Android/.test(navigator.userAgent))
type Panel = 'contents' | 'notes' | 'appearance'

function stored(name: string): unknown {
  try { return JSON.parse(localStorage.getItem(name) ?? 'null') } catch { return null }
}

/** Opens a book and returns a function that closes it. */
export function showReader(root: HTMLElement, app: App, id: string, onBack: () => void, startWith: Panel | null = null) {
  let appearance = loadAppearance()
  let view: ReaderView | null = null
  let type: 'flow' | 'pages' = 'flow'
  let now: Move | null = null
  let unsent: Place | null = null
  /** Where this device was before others started moving it. */
  let own: string | null = null
  let saving: Promise<unknown> = Promise.resolve()
  let prompt: { close: () => void } | null = null
  let notes: Note[] = []
  let hit: Mark | null = null
  /** The match or note that is being shown. */
  let visiting: string | null = null
  /** What another device had on its screen, until the reader has read past it. */
  let sameText: string | null = null
  /** How far this reader is, for hiding what friends wrote further on. */
  let reached = 0
  let hideAhead = localStorage.getItem('hideAhead') !== 'no'
  const revealed = new Set<string>()
  let query = ''
  let selected: Selected | null = null
  let marker: HTMLElement | null = null
  let footnote: HTMLElement | null = null
  const stop = new AbortController()
  const { signal } = stop
  const reading = keepAwake(signal)
  const pace = new Pace(stored('pace'))

  const title = h('span', { className: 'reader-title' })
  const label = h('span', { className: 'chapter' })
  const amount = h('output', { className: 'amount' })
  const left = h('span', { className: 'time-left' })
  const slider = h('input', {
    type: 'range', min: 0, max: 1, step: 'any', value: 0, 'aria-label': 'Place in the book',
    onInput: () => { amount.textContent = percent(slider.valueAsNumber) },
    onChange: () => void view?.goToFraction(slider.valueAsNumber),
  })
  const contents = h('button', { className: 'button quiet', onClick: () => toggle('contents') }, 'Contents')
  const noted = h('button', { className: 'button quiet', onClick: () => toggle('notes') }, 'Notes')
  const looks = h('button', { className: 'button quiet', onClick: () => toggle('appearance') }, 'Appearance')
  const message = h('div', { className: 'reader-message' }, h('p', {}, 'Opening…'))
  const page = h('div', { className: 'reader-page' }, message)
  const side = h('div', { className: 'reader-side' })
  const corner = h('button', {
    className: 'ribbon-corner', disabled: true, 'aria-label': 'Bookmark this page', title: 'Bookmark this page (B)', 'aria-pressed': 'false',
    // Without taking the focus, so that the keys go on turning pages.
    onMousedown: (event: Event) => event.preventDefault(), onClick: () => void toggleBookmark(),
  })
  const onPage = h('button', { className: 'button on-page', hidden: true, onClick: () => toggle('notes') })
  const screen = h('main', { className: 'reader bars' },
    page,
    h('header', { className: 'reader-top' },
      h('button', { className: 'button quiet', onClick: onBack }, 'Library'), title, contents, noted, looks),
    h('footer', { className: 'reader-bottom' }, label, slider, left, amount),
    corner, onPage, side)
  contents.disabled = noted.disabled = looks.disabled = true

  const handlers: ViewHandlers = {
    onMove(move) {
      now = move
      if (move.byReader) reached = Math.max(reached, move.fraction)
      footnote?.remove()
      if (move.byReader) {
        reading()
        visiting = null
        if (sameText && !view?.shows(sameText)) setSame(null)
      }
      keepClear()
      showOnPage()
      showTime(move.byReader)
      label.textContent = move.label
      amount.textContent = percent(move.fraction)
      slider.value = String(move.fraction)
      slider.style.setProperty('--read', String(move.fraction))
      if (move.byReader) save(move)
    },
    onTap(zone) {
      reading()
      if (footnote?.isConnected) return footnote.remove()
      if (side.childElementCount) return toggle(null)
      if (zone === 'middle' || (type === 'flow' && appearance.flow === 'scroll')) screen.classList.toggle('bars')
      else void (zone === 'left' ? view?.prev() : view?.next())
    },
    onKey,
    onLink(target) {
      void visit(target, 'Followed a link')
    },
    onFootnote(text, target) {
      footnote?.remove()
      const shown = footnote = h('aside', { className: 'footnote', 'aria-label': 'Footnote' }, h('p', {}, text),
        h('div', { className: 'row' },
          h('button', { className: 'button quiet', onClick: () => { shown.remove(); void visit(target, 'Followed a link') } }, 'Go there'),
          h('button', { className: 'button', onClick: () => shown.remove() }, 'Close')))
      screen.append(shown)
    },
    onSelect(selection) {
      selected = selection
      marker?.remove()
      marker = null
      if (selection) showMarker(selection)
    },
    onMark(locator) {
      const here = notes.filter(n => n.locator === locator)
      if (here.length === 1) { revealed.add(here[0].id); showNote(screen, app, here[0]) }
      else if (here.length) { for (const note of here) revealed.add(note.id); toggle('notes', true) }
    },
    onExternalLink(url) {
      toast(url, { label: 'Copy link', run: () => void navigator.clipboard.writeText(url) })
    },
  }

  function save({ locator, fraction }: Move) {
    unsent = { locator, fraction, readAt: Date.now(), device: app.session.device }
    own = null
    saving = app.store.savePlace(id, { locator, fraction }, app.session.device).then(() => app.syncSoon())
  }

  /** Messages go to the top while they would cover what is being shown. Fonts that load late can still move that. */
  const keepClear = () => document.getElementById('toasts')!.classList.toggle('high', !!visiting && !!view?.isLow(visiting))

  function offer(text: string, action: string, run: () => void) {
    prompt?.close()
    visiting = null
    keepClear()
    prompt = toast(text, { label: action, run })
  }

  function setSame(locator: string | null) {
    sameText = locator
    view?.setSameText(locator)
  }
  /** Keeps messages off the first words of it. */
  const showStart = (locator: string) => { visiting = locator; keepClear() }

  /** Shows another spot without counting it as reading, so the saved place stays. */
  async function visit(target: string, text: string) {
    const from = now?.locator
    await view?.show(target)
    if (!from || signal.aborted) return
    offer(text, 'Go back', () => { visiting = null; setHit(null); void view?.show(from) })
    showStart(target)
  }

  /** What can be done with the selected text: beside it, or at the bottom on a phone, clear of Android's own menu. */
  function showMarker({ box, text, locator }: Selected) {
    const done = () => { view?.deselect(); handlers.onSelect(null) }
    const draft = (color: Color): Draft => ({ book: id, locator, fraction: now?.fraction ?? 0, quote: text.slice(0, MAX_QUOTE), text: '', color })
    const mine = () => notes.find((n): n is Note & { color: Color } => !n.by && n.locator === locator && !isBookmark(n))
    const mark = async (color: Color) => {
      const note = mine()
      if (!note) return app.notes.add(draft(color))
      await app.notes.edit(note.id, { color })
      return { ...note, color }
    }
    marker = h('div', { className: 'marker', role: 'toolbar', 'aria-label': 'Selected text' },
      (Object.keys(COLORS) as Color[]).map(color => swatch(color, { onClick: () => { void mark(color); done() } })),
      h('button', { className: 'button quiet', onClick: () => { const note = mine() ?? draft('yellow'); done(); showNote(screen, app, note) } }, 'Comment'),
      app.sync.friends && app.notes.synced && h('button', { className: 'button quiet', onClick: async () => { const note = await mark(mine()?.color ?? 'yellow'); done(); showNote(screen, app, note) } }, 'Share'),
      h('button', { className: 'button quiet', onClick: () => { void navigator.clipboard.writeText(text).then(() => toast('Copied'), error => toast(messageOf(error))); done() } }, 'Copy'))
    screen.append(marker)
    if (matchMedia('(pointer: coarse)').matches) return marker.classList.add('low')
    const { offsetWidth: width, offsetHeight: height } = marker
    const top = box.top - height - 10
    marker.style.top = `${top > 8 ? top : Math.min(box.bottom + 10, innerHeight - height - 8)}px`
    marker.style.left = `${Math.max(8, Math.min((box.left + box.right - width) / 2, innerWidth - width - 8))}px`
  }

  const isAhead = (note: Note) => !!note.by && hideAhead && !revealed.has(note.id) && note.fraction > reached
  const paintMarks = () => view?.setMarks([
    ...notes.filter(n => n.quote).map(n => ({ locator: n.locator, quote: n.quote, color: colorOf(n), style: n.by ? 'line' : 'mark', commented: !!n.text }) as const),
    ...hit ? [hit] : [],
  ])
  function setHit(found: Hit | null) {
    if (!hit && !found) return
    hit = found && { locator: found.locator, quote: found.match, color: '#e0662f', style: 'hit' }
    paintMarks()
  }
  const bookmarksHere = () => notes.filter(n => isBookmark(n) && view?.shows(n.locator))
  let marking = false
  async function toggleBookmark() {
    if (marking) return
    marking = true
    try {
      const here = bookmarksHere(), top = view?.top()
      if (here.length) await removeBookmarks(here)
      else if (top && now) await app.notes.add({ book: id, locator: top.locator, fraction: now.fraction, quote: '', text: top.text, color: 'bookmark' })
      await loadNotes()
    } finally { marking = false }
  }
  async function removeBookmarks(gone: Note[]) {
    for (const note of gone) await app.notes.remove(note.id)
    toast(gone.length === 1 ? 'Bookmark removed' : `${gone.length} bookmarks removed`, { label: 'Undo', run: () => {
      for (const { book, locator, fraction, quote, text, color } of gone) void app.notes.add({ book, locator, fraction, quote, text, color })
    } })
  }

  function showTime(byReader: boolean) {
    const spot = view?.spot()
    if (!spot) return void (left.textContent = '')
    if (!byReader) pace.pause()
    if (pace.at(spot, performance.now())) localStorage.setItem('pace', JSON.stringify(pace))
    const minutes = spot.left && pace.minutes(spot.left)
    left.textContent = minutes ? timeLeft(minutes) : ''
  }

  /** The ribbon on a page with a bookmark. Also says so if a page that is a picture has notes. */
  function showOnPage() {
    corner.setAttribute('aria-pressed', String(bookmarksHere().length > 0))
    const here = type === 'pages' ? notes.filter(n => n.locator === now?.locator && !isBookmark(n)).length : 0
    onPage.hidden = !here
    onPage.textContent = here === 1 ? '1 note on this page' : `${here} notes on this page`
  }

  let shownNotes = ''
  async function loadNotes() {
    const list = await app.notes.list(id)
    if (signal.aborted) return
    if (open === 'notes') void app.notes.seen(list.filter(n => n.unread).map(n => n.id))
    const state = JSON.stringify(list.map(n => ({ ...n, unread: false, pending: false })))
    if (state === shownNotes) return
    shownNotes = state
    notes = list
    paintMarks()
    showOnPage()
    if (open === 'notes') drawSide()
  }

  async function exportNotes() {
    const book = await app.store.get(id)
    if (!book) return
    const text = asText(titleOf(book), book.author, notes.filter(n => !isAhead(n)))
    if (!CAN_SAVE) return void navigator.clipboard.writeText(text).then(() => toast('All notes copied'), error => toast(messageOf(error)))
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
    h('a', { href: url, download: `${titleOf(book).replace(/[\\/:*?"<>|]/g, '-').slice(0, 120)} - notes.txt` }).click()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  }

  const closing = () => h('button', { className: 'button quiet', onClick: () => toggle(null) }, 'Done')

  function contentsPanel() {
    const toc = view!.toc.length ? h('ol', { className: 'toc' }, view!.toc.map(item => h('li', { style: `--depth: ${item.depth}` },
      h('button', { onClick: () => { toggle(null); void view?.goToTarget(item.target) } }, item.label))))
      : h('p', {}, 'This book has no table of contents.')
    const results = h('div', { className: 'results' })
    let turn = 0
    async function run() {
      const mine = ++turn
      query = field.value
      toc.hidden = !!query.trim()
      results.replaceChildren()
      if (!query.trim()) return
      const state = h('p', { className: 'nothing', role: 'status' }, 'Searching…'), list = h('ul')
      results.append(state, list)
      let count = 0
      for await (const hits of view!.search(query)) {
        if (mine !== turn || !results.isConnected) return
        for (const found of hits.slice(0, MAX_HITS - count)) list.append(h('li', {}, h('button', { className: 'hit', onClick: () => {
          toggle(null)
          setHit(found)
          void visit(found.locator, 'Showing a match')
        } }, found.before, h('mark', {}, found.match), found.after)))
        count += hits.length
        if (count >= MAX_HITS) break
      }
      state.textContent = !count ? 'Nothing found' : count > MAX_HITS ? `The first ${MAX_HITS} matches` : count === 1 ? '1 match' : `${count} matches`
    }
    let timer: ReturnType<typeof setTimeout>
    const field = h('input', { type: 'search', value: query, placeholder: 'Search in this book', 'aria-label': 'Search in this book',
      onInput: () => { turn++; clearTimeout(timer); timer = setTimeout(() => void run(), 250) } })
    if (query) setTimeout(() => void run())
    return h('nav', { className: 'panel', 'aria-label': 'Contents' }, h('header', {}, h('h2', {}, 'Contents'), closing()), field, results, toc)
  }

  function drawSide() {
    side.replaceChildren(...open === 'appearance' ? [appearancePanel(appearance, type, change => {
      appearance = { ...appearance, ...change }
      saveAppearance(appearance)
      paint()
      view?.apply(appearance)
    }, () => toggle(null))] : open === 'contents' ? [contentsPanel()] : open === 'notes' ? [notesPanel({
      notes, isAhead, hideAhead,
      onHideAhead: on => { hideAhead = on; localStorage.setItem('hideAhead', on ? 'yes' : 'no'); drawSide() },
      onReveal: note => { revealed.add(note.id); drawSide() },
      onGo: note => { toggle(null); void visit(note.locator, isBookmark(note) ? 'Showing a bookmark' : 'Showing a note') },
      onOpen: note => showNote(screen, app, note),
      onRemoveBookmark: note => void removeBookmarks([note]),
      onAddHere: type === 'pages' ? () => showNote(screen, app, { book: id, locator: now!.locator, fraction: now!.fraction, quote: '', text: '', color: 'yellow' }) : null,
      onExport: () => void exportNotes(), exportLabel: CAN_SAVE ? 'Save as text file' : 'Copy all notes',
      onClose: () => toggle(null),
    })] : [])
  }

  /** Goes somewhere the reader chose, and saves it as the place. */
  async function choose(locator: string, fromOther = false) {
    setSame(fromOther ? locator : null)
    await view?.show(locator)
    if (now) save({ ...now, locator })
  }

  function onPlace({ detail: { type, id: book, place } }: CustomEvent<PlaceEvent>) {
    if (book !== id || !view) return
    if (type === 'other')
      return offer(`${place.device} was at ${percent(place.fraction)}`, 'Go there', () => void choose(place.locator, true))
    unsent = null
    reached = Math.max(reached, place.fraction)
    const from = own ??= now?.locator ?? null
    setSame(place.locator)
    void view.show(place.locator)
    if (!from) return
    offer(`Moved to where you stopped on ${place.device}`, 'Go back', () => void choose(from))
    showStart(place.locator)
  }

  function onKey(event: KeyboardEvent) {
    if (event.ctrlKey || event.altKey || event.metaKey || document.querySelector('dialog[open]')) return
    if (event.target instanceof HTMLElement && event.target.closest('input, select, button, textarea, dialog')) {
      if (event.key === 'Escape' && !event.target.closest('dialog')) toggle(null)
      return
    }
    if (event.code === 'KeyB' && !event.repeat && view) return void toggleBookmark()
    const scrolling = type === 'flow' && appearance.flow === 'scroll'
    const action = {
      ArrowRight: () => view?.next(), PageDown: () => view?.next(), ' ': () => event.shiftKey ? view?.prev() : view?.next(),
      ArrowLeft: () => view?.prev(), PageUp: () => view?.prev(),
      ArrowDown: () => view?.next(), ArrowUp: () => view?.prev(),
      Home: () => view?.goToFraction(0), End: () => view?.goToFraction(1),
      Escape: () => footnote?.isConnected ? footnote.remove() : selected ? (view?.deselect(), handlers.onSelect(null)) : side.childElementCount ? toggle(null) : onBack(),
      Enter: () => screen.classList.toggle('bars'),
    }[event.key]
    if (!action || (scrolling && event.key.startsWith('Arrow') && event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    event.preventDefault()
    void action()
  }

  let open: Panel | null = null
  function toggle(name: Panel | null, stay = false) {
    open = name === open && !stay ? null : name
    for (const [button, panel] of [[contents, 'contents'], [noted, 'notes'], [looks, 'appearance']] as const)
      button.setAttribute('aria-expanded', String(open === panel))
    drawSide()
    // One step in the history while something is open, so that Back closes it.
    if (open && !history.state?.over) history.pushState({ ...history.state, over: true }, '')
    else if (!open && history.state?.over) history.back()
    if (open === 'notes') void app.notes.seen(notes.filter(n => n.unread).map(n => n.id))
  }

  addEventListener('popstate', () => {
    if (!open || history.state?.book !== id || history.state.over) return
    for (const dialog of screen.querySelectorAll('dialog')) dialog.close()
    toggle(null)
  }, { signal })

  function paint() {
    const { bg, fg } = colorsOf(appearance)
    screen.style.cssText = `--bg: ${bg}; --fg: ${fg}; color-scheme: ${isDark(bg) ? 'dark' : 'light'}`
  }

  async function start() {
    let book = await app.store.get(id)
    if (!book) throw new Error('This book is no longer in your library')
    title.textContent = titleOf(book)
    const checked = app.sync.refresh()
    if (!book.hasFile) {
      message.firstElementChild!.textContent = 'Downloading…'
      await fetchBook(app, book)
    }
    await Promise.race([checked, new Promise(resolve => setTimeout(resolve, CHECK_MS))])
    const file = await app.store.file(id)
    book = await app.store.get(id)
    if (!book?.kind || !file) throw new Error('This book is no longer in your library')
    title.textContent = titleOf(book)
    const opened = await openBook(file, book.kind, book.name)
    if (signal.aborted) return opened.type === 'flow' ? opened.book.destroy?.() : opened.source.destroy()
    type = opened.type
    if (opened.type === 'flow') {
      const { FlowView } = await import('../reader/flow-view.ts')
      view = new FlowView(opened.book, appearance, handlers)
    } else {
      const { PageView } = await import('../reader/page-view.ts')
      view = new PageView(opened.source, appearance, handlers)
    }
    page.prepend(view.element)
    reached = book.place?.fraction ?? 0
    await view.open(book.place?.locator ?? null, book.place?.fraction ?? 0)
    await loadNotes()
    paintMarks()
    message.remove()
    contents.disabled = noted.disabled = looks.disabled = corner.disabled = false
    if (startWith) toggle(startWith)
    if (book.place) screen.classList.remove('bars')
    // The place may have changed while the book was being laid out.
    const latest = (await app.store.get(id))?.place
    if (!latest || unsent) return
    if (latest.device !== app.session.device) setSame(latest.locator)
    if (latest.locator !== book.place?.locator) await view.show(latest.locator)
  }

  paint()
  root.replaceChildren(screen)
  addEventListener('keydown', onKey, { signal })
  addEventListener('pointerdown', reading, { signal })
  app.addEventListener('place', onPlace as EventListener, { signal })
  app.addEventListener('change', async () => {
    if (view) void loadNotes()
    if (view && !await app.store.get(id) && !signal.aborted) {
      toast('This book was deleted on another device')
      onBack()
    }
  }, { signal })
  const sendNow = () => { if (unsent) app.sync.sendLast(id, unsent) }
  addEventListener('pagehide', sendNow, { signal })
  // Android may freeze the app as soon as it is out of sight.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') sendNow(); pace.pause() }, { signal })
  start().catch(error => {
    if (signal.aborted) return
    console.error(error)
    message.replaceChildren(h('p', {}, messageOf(error)), h('button', { className: 'button primary', onClick: onBack }, 'Back to library'))
  })

  return async () => {
    stop.abort()
    prompt?.close()
    visiting = null
    keepClear()
    view?.destroy()
    await saving
    app.syncSoon(0)
  }
}
