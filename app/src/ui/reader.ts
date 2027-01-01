import type { App } from '../app.ts'
import { colorsOf, isDark, loadAppearance, saveAppearance } from '../appearance.ts'
import { openBook } from '../formats.ts'
import type { Move, ReaderView, ViewHandlers } from '../reader/types.ts'
import type { Place } from '../store.ts'
import type { PlaceEvent } from '../sync.ts'
import { appearancePanel } from './appearance-panel.ts'
import { h, messageOf, percent, toast } from './dom.ts'
import { fetchBook, titleOf } from './library.ts'

/** How long opening a book waits to hear whether another device has read further. */
const CHECK_MS = 2500

/** Opens a book and returns a function that closes it. */
export function showReader(root: HTMLElement, app: App, id: string, onBack: () => void) {
  let appearance = loadAppearance()
  let view: ReaderView | null = null
  let type: 'flow' | 'pages' = 'flow'
  let now: Move | null = null
  let unsent: Place | null = null
  /** Where this device was before others started moving it. */
  let own: string | null = null
  let saving: Promise<unknown> = Promise.resolve()
  let prompt: { close: () => void } | null = null
  const stop = new AbortController()
  const { signal } = stop

  const title = h('span', { className: 'reader-title' })
  const label = h('span', { className: 'chapter' })
  const amount = h('output', { className: 'amount' })
  const slider = h('input', {
    type: 'range', min: 0, max: 1, step: 'any', value: 0, 'aria-label': 'Place in the book',
    onInput: () => { amount.textContent = percent(slider.valueAsNumber) },
    onChange: () => void view?.goToFraction(slider.valueAsNumber),
  })
  const contents = h('button', { className: 'button quiet', onClick: () => toggle('contents') }, 'Contents')
  const looks = h('button', { className: 'button quiet', onClick: () => toggle('appearance') }, 'Appearance')
  const message = h('div', { className: 'reader-message' }, h('p', {}, 'Opening…'))
  const page = h('div', { className: 'reader-page' }, message)
  const side = h('div', { className: 'reader-side' })
  const screen = h('main', { className: 'reader bars' },
    page,
    h('header', { className: 'reader-top' },
      h('button', { className: 'button quiet', onClick: onBack }, 'Library'), title, contents, looks),
    h('footer', { className: 'reader-bottom' }, label, slider, amount),
    side)
  contents.disabled = looks.disabled = true

  const handlers: ViewHandlers = {
    onMove(move) {
      now = move
      label.textContent = move.label
      amount.textContent = percent(move.fraction)
      slider.value = String(move.fraction)
      slider.style.setProperty('--read', String(move.fraction))
      if (move.byReader) save(move)
    },
    onTap(zone) {
      if (side.childElementCount) return toggle(null)
      if (zone === 'middle' || (type === 'flow' && appearance.flow === 'scroll')) screen.classList.toggle('bars')
      else void (zone === 'left' ? view?.prev() : view?.next())
    },
    onKey,
    onLink(target) {
      const from = now?.locator
      // Looking at a footnote is not reading on, so the saved place stays.
      void view?.show(target)
      if (from) offer('Followed a link', 'Go back', () => void view?.show(from))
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

  function offer(text: string, action: string, run: () => void) {
    prompt?.close()
    prompt = toast(text, { label: action, run })
  }

  /** Goes somewhere the reader chose, and saves it as the place. */
  async function choose(locator: string) {
    await view?.show(locator)
    if (now) save({ ...now, locator })
  }

  function onPlace({ detail: { type, id: book, place } }: CustomEvent<PlaceEvent>) {
    if (book !== id || !view) return
    if (type === 'other')
      return offer(`${place.device} was at ${percent(place.fraction)}`, 'Go there', () => void choose(place.locator))
    unsent = null
    const from = own ??= now?.locator ?? null
    void view.show(place.locator)
    if (from) offer(`Moved to where you stopped on ${place.device}`, 'Go back', () => void choose(from))
  }

  function onKey(event: KeyboardEvent) {
    if (event.ctrlKey || event.altKey || event.metaKey) return
    if (event.target instanceof HTMLElement && event.target.closest('input, select, button')) {
      if (event.key === 'Escape') toggle(null)
      return
    }
    const scrolling = type === 'flow' && appearance.flow === 'scroll'
    const action = {
      ArrowRight: () => view?.next(), PageDown: () => view?.next(), ' ': () => event.shiftKey ? view?.prev() : view?.next(),
      ArrowLeft: () => view?.prev(), PageUp: () => view?.prev(),
      ArrowDown: () => view?.next(), ArrowUp: () => view?.prev(),
      Home: () => view?.goToFraction(0), End: () => view?.goToFraction(1),
      Escape: () => side.childElementCount ? toggle(null) : onBack(),
      Enter: () => screen.classList.toggle('bars'),
    }[event.key]
    if (!action || (scrolling && event.key.startsWith('Arrow') && event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    event.preventDefault()
    void action()
  }

  let open: 'contents' | 'appearance' | null = null
  function toggle(name: 'contents' | 'appearance' | null) {
    open = name === open ? null : name
    contents.setAttribute('aria-expanded', String(open === 'contents'))
    looks.setAttribute('aria-expanded', String(open === 'appearance'))
    side.replaceChildren(...open === 'appearance' ? [appearancePanel(appearance, type, change => {
      appearance = { ...appearance, ...change }
      saveAppearance(appearance)
      paint()
      view?.apply(appearance)
    }, () => toggle(null))] : open === 'contents' ? [h('nav', { className: 'panel', 'aria-label': 'Contents' },
      h('header', {}, h('h2', {}, 'Contents'), h('button', { className: 'button quiet', onClick: () => toggle(null) }, 'Done')),
      view!.toc.length ? h('ol', { className: 'toc' }, view!.toc.map(item => h('li', { style: `--depth: ${item.depth}` },
        h('button', { onClick: () => { toggle(null); void view?.goToTarget(item.target) } }, item.label))))
        : h('p', {}, 'This book has no table of contents.'))] : [])
  }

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
    await view.open(book.place?.locator ?? null, book.place?.fraction ?? 0)
    message.remove()
    contents.disabled = looks.disabled = false
    if (book.place) screen.classList.remove('bars')
    // The place may have changed while the book was being laid out.
    const latest = (await app.store.get(id))?.place
    if (latest && !unsent && latest.locator !== book.place?.locator) await view.show(latest.locator)
  }

  paint()
  root.replaceChildren(screen)
  addEventListener('keydown', onKey, { signal })
  app.addEventListener('place', onPlace as EventListener, { signal })
  app.addEventListener('change', async () => {
    if (view && !await app.store.get(id) && !signal.aborted) {
      toast('This book was deleted on another device')
      onBack()
    }
  }, { signal })
  const sendNow = () => { if (unsent) app.sync.sendLast(id, unsent) }
  addEventListener('pagehide', sendNow, { signal })
  // Android may freeze the app as soon as it is out of sight.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') sendNow() }, { signal })
  start().catch(error => {
    if (signal.aborted) return
    console.error(error)
    message.replaceChildren(h('p', {}, messageOf(error)), h('button', { className: 'button primary', onClick: onBack }, 'Back to library'))
  })

  return async () => {
    stop.abort()
    prompt?.close()
    view?.destroy()
    await saving
    app.syncSoon(0)
  }
}
