import { showAccount } from './account.ts'
import type { App } from '../app.ts'
import { ACCEPT, detailsOf, kindOf, openBook } from '../formats.ts'
import type { Book } from '../store.ts'
import { hashOf } from '../sync.ts'
import { invitations, showFriends, showShare } from './friends.ts'
import { newNotes } from './notes.ts'
import { updates } from '../updates.ts'
import { ago, confirm, h, messageOf, percent, toast } from './dom.ts'

// Android does not know what FB2 files are, and would show them greyed out.
const IS_ANDROID = /Android/.test(navigator.userAgent)
/** A guess from the letters, so that long words on a cover are split where that language allows it. */
const languageOf = (text: string) => /[іїєґ]/i.test(text) ? 'uk' : /[а-я]/i.test(text) ? 'ru' : 'en'
const CLOTH = ['#24483e', '#6b2430', '#22375a', '#7a5a1c', '#4a2f52', '#45525b']
const SORTS = {
  recent: { label: 'Recently read', compare: (a: Book, b: Book) => lastUsed(b) - lastUsed(a) },
  title: { label: 'Title', compare: (a: Book, b: Book) => titleOf(a).localeCompare(titleOf(b)) },
  author: { label: 'Author', compare: (a: Book, b: Book) => (a.author ?? '\uffff').localeCompare(b.author ?? '\uffff') || titleOf(a).localeCompare(titleOf(b)) },
}
const lastUsed = (book: Book) => Math.max(book.place?.readAt ?? 0, book.addedAt)
export const titleOf = (book: Book) => book.title ?? book.name.replace(/\.(fb2\.zip|fbz|zip|fb2|epub|txt|pdf)$/i, '').replaceAll('_', ' ')

/** Shows the library and returns a function that stops it. */
export function showLibrary(root: HTMLElement, app: App, { onOpen, onLogout }: { onOpen: (id: string, panel?: 'notes') => void; onLogout: () => void }) {
  let query = ''
  let sort = (localStorage.getItem('sort') ?? 'recent') as keyof typeof SORTS
  const covers = new Map<string, string>()
  const stop = new AbortController()

  const picker = h('input', {
    type: 'file', multiple: true, accept: IS_ANDROID ? undefined : ACCEPT, hidden: true,
    onChange: () => { void addBooks(app, [...picker.files!]); picker.value = '' },
  })
  const pick = () => picker.click()
  const status = h('span', { className: 'status' })
  const search = h('input', {
    type: 'search', placeholder: 'Search title or author', 'aria-label': 'Search title or author',
    onInput: () => { query = search.value.trim().toLowerCase(); void render() },
  })
  const sorter = h('select', { 'aria-label': 'Sort books', onChange: () => {
    sort = sorter.value as keyof typeof SORTS
    localStorage.setItem('sort', sort)
    void render()
  } }, Object.entries(SORTS).map(([value, { label }]) => h('option', { value, selected: value === sort }, label)))
  const content = h('div')
  const update = h('div')
  const invited = h('div')
  const friends = h('button', { className: 'button quiet wide-only', hidden: true, onClick: () => showFriends(main, app) }, 'Friends')
  const showUpdate = () => {
    const button = h('button', { className: 'button primary', onClick: async () => {
      button.disabled = true
      try { await updates.install() } catch (error) { toast(messageOf(error)) }
      button.disabled = false
    } }, 'Update')
    update.replaceChildren(updates.ready ? h('div', { className: 'notice' }, h('p', {}, `SyncReader ${updates.ready} is ready`), button) : '')
  }
  updates.addEventListener('change', showUpdate, { signal: stop.signal })
  showUpdate()

  const main = h('main', { className: 'library' },
    h('header', { className: 'library-bar' },
      h('h1', {}, 'SyncReader'), status, friends,
      h('button', { className: 'button quiet who', 'aria-label': `Account ${app.session.username}`, onClick: () => showAccount(main, app, onLogout) }, app.session.username),
      h('button', { className: 'button primary', onClick: pick }, 'Add books')),
    update, invited, content, picker)

  addEventListener('dragover', e => { e.preventDefault(); main.classList.add('dropping') }, { signal: stop.signal })
  addEventListener('dragleave', e => { if (!e.relatedTarget) main.classList.remove('dropping') }, { signal: stop.signal })
  addEventListener('drop', e => {
    e.preventDefault()
    main.classList.remove('dropping')
    void addBooks(app, [...e.dataTransfer?.files ?? []])
  }, { signal: stop.signal })
  app.addEventListener('change', () => void render(), { signal: stop.signal })

  async function coverUrl(id: string) {
    if (!covers.has(id)) {
      const blob = await app.store.cover(id)
      if (blob) covers.set(id, URL.createObjectURL(blob))
    }
    return covers.get(id)
  }

  const cover = (book: Book, url: string | undefined) => h('span', { className: 'cover', style: `--cloth: ${CLOTH[parseInt(book.id.slice(0, 4), 16) % CLOTH.length]}` },
    url ? h('img', { src: url, alt: '' }) : h('span', { className: 'cloth', lang: languageOf(titleOf(book)) }, h('b', {}, titleOf(book)), book.author && h('span', {}, book.author)),
    book.place && h('span', { className: 'ribbon', style: `--read: ${book.place.fraction}` }))

  const progress = (book: Book) => book.from && !book.place ? `From ${book.from}` :
    app.sync.problems.get(book.id) ? `Not uploaded: ${app.sync.problems.get(book.id)}`
      : book.place ? `${percent(book.place.fraction)} read`
      : book.hasFile ? 'Not started' : 'Not on this device yet'

  const readers = (book: Book) => (app.sync.readers.get(book.id) ?? []).map(({ name, fraction }) => `${name} is at ${percent(fraction)}`).join(', ')

  function menu(book: Book) {
    const id = `menu-${book.id}`
    const act = (work: () => Promise<unknown>) => async () => {
      panel.hidePopover()
      try { await work() } catch (error) { toast(messageOf(error)) }
      void render()
    }
    const panel = h('div', { id, popover: 'auto', className: 'menu' },
      book.hasFile && book.onServer && h('button', { onClick: act(() => app.store.removeFile(book.id)) }, 'Remove from this device'),
      !book.hasFile && h('button', { onClick: act(async () => { await fetchBook(app, book); toast(`Downloaded "${titleOf(book)}"`) }) }, 'Download'),
      book.onServer && app.sync.friends && h('button', { onClick: () => { panel.hidePopover(); showShare(main, app, book, titleOf(book)) } }, 'Share with friends'),
      h('button', { className: 'danger', onClick: act(async () => {
        if (!await confirm(`Delete "${titleOf(book)}" everywhere?`, 'It will be removed from the server and from all your devices. Friends you shared it with keep it.', 'Delete everywhere')) return
        await app.store.deleteEverywhere(book.id)
        void app.sync.transfer()
      }) }, 'Delete everywhere'))
    const button = h('button', { className: 'more', popovertarget: id, 'aria-label': `More for ${titleOf(book)}` }, '⋯')
    panel.addEventListener('toggle', e => { if ((e as ToggleEvent).newState === 'closed') void render() })
    panel.addEventListener('beforetoggle', e => {
      if ((e as ToggleEvent).newState !== 'open') return
      const { right, bottom } = button.getBoundingClientRect()
      panel.style.top = `${Math.min(bottom + 4, innerHeight - 150)}px`
      panel.style.right = `${document.documentElement.clientWidth - right}px`
    })
    return [button, panel]
  }

  let rendering = 0
  let shownState = ''
  async function render() {
    const turn = ++rendering
    const all = await app.store.list(), unread = await app.notes.unread()
    const urls = new Map(await Promise.all(all.map(async b => [b.id, await coverUrl(b.id)] as const)))
    // A newer render started meanwhile, or a menu is open and would be torn down.
    if (turn !== rendering || stop.signal.aborted || content.querySelector(':popover-open')) return
    // Syncing often changes nothing. Rebuilding then would only steal the keyboard focus.
    const state = JSON.stringify([all, query, sort, app.sync.status, [...app.sync.problems], app.sync.friends, unread, [...app.sync.readers]])
    if (state === shownState) return
    shownState = state

    friends.hidden = !app.sync.friends
    invited.replaceChildren(...invitations(app), ...newNotes(unread, all, titleOf, id => onOpen(id, 'notes')))
    status.textContent = { synced: '', offline: 'Offline. Changes will sync later.', 'signed-out': 'Logged out' }[app.sync.status]
    if (!all.length) {
      content.replaceChildren(h('div', { className: 'empty' },
        h('h2', {}, 'Your library is empty'),
        h('p', {}, 'Add FB2, EPUB, TXT or PDF files, or drop them anywhere on this window.'),
        h('button', { className: 'button primary', onClick: pick }, 'Add books')))
      return
    }
    const current = all.filter(b => b.place && b.place.fraction < 1).sort((a, b) => b.place!.readAt - a.place!.readAt)[0]
    const shown = all
      .filter(b => `${titleOf(b)} ${b.author ?? ''}`.toLowerCase().includes(query))
      .sort(SORTS[sort].compare)
    const focused = document.activeElement === search
    content.replaceChildren(
      current && !query ? h('section', { className: 'current', 'aria-label': 'Continue reading' },
        h('button', { className: 'current-cover', tabIndex: -1, 'aria-hidden': 'true', onClick: () => onOpen(current.id) }, cover(current, urls.get(current.id))),
        h('div', {},
          h('h2', {}, titleOf(current)),
          current.author && h('p', {}, current.author),
          h('p', { className: 'stopped' }, `You stopped at ${percent(current.place!.fraction)} on ${current.place!.device}, ${ago(current.place!.readAt)}.`),
          readers(current) && h('p', { className: 'friends-at' }, `${readers(current)}.`),
          h('button', { className: 'button primary', onClick: () => onOpen(current.id) }, 'Continue reading'))) : '',
      h('div', { className: 'shelf-bar' }, h('h2', {}, all.length === 1 ? '1 book' : `${all.length} books`), search, sorter),
      shown.length ? h('ul', { className: 'shelf' }, shown.map(book => h('li', {},
        h('button', { className: 'book', onClick: () => onOpen(book.id), title: titleOf(book) },
          cover(book, urls.get(book.id)),
          h('span', { className: 'book-title' }, titleOf(book)),
          h('span', { className: 'book-note' }, progress(book)),
          readers(book) && h('span', { className: 'book-note' }, readers(book))),
        menu(book))))
        : h('p', { className: 'nothing' }, `Nothing matches "${search.value.trim()}".`))
    if (focused) search.focus()
  }

  root.replaceChildren(main)
  void render()
  return () => {
    stop.abort()
    for (const url of covers.values()) URL.revokeObjectURL(url)
  }
}

/** Downloads a book and reads its title and cover. */
export async function fetchBook(app: App, book: Book) {
  const file = await app.sync.download(book.id)
  const kind = await kindOf(file, book.name)
  if (!kind) throw new Error("This kind of file can't be opened")
  await app.store.addFile(book.id, file, { kind })
  const opened = await openBook(file, kind, book.name)
  const { cover, ...details } = await detailsOf(opened, book.name)
  close(opened)
  await app.store.addFile(book.id, file, { kind, ...details }, cover)
}

const close = (opened: Awaited<ReturnType<typeof openBook>>) =>
  opened.type === 'flow' ? opened.book.destroy?.() : opened.source.destroy()

export async function addBooks(app: App, files: File[]) {
  if (!files.length) return
  const note = toast('Adding books…', undefined, 3_600_000)
  const failed: string[] = []
  let added = 0
  for (const [i, file] of files.entries()) {
    if (files.length > 1) note.update(`Adding book ${i + 1} of ${files.length}…`)
    try {
      const id = await hashOf(file)
      const known = await app.store.get(id)
      if (known?.hasFile && !known.deleting) continue
      const kind = await kindOf(file, file.name)
      if (!kind) throw new Error('only FB2, EPUB, TXT and PDF files can be added')
      const opened = await openBook(file, kind, file.name)
      const { cover, ...details } = await detailsOf(opened, file.name)
      close(opened)
      // Copied, because the original may be moved or deleted later.
      await app.store.add({ id, kind, name: file.name, ...details }, new Blob([await file.arrayBuffer()]), cover)
      app.sync.problems.delete(id)
      added++
      app.dispatchEvent(new Event('change'))
    } catch (error) {
      failed.push(`${file.name}: ${messageOf(error)}`)
    }
  }
  note.close()
  if (failed.length) toast(failed.length === 1 ? `Couldn't add ${failed[0]}` : `Couldn't add ${failed.length} files. ${failed.slice(0, 3).join('; ')}`, undefined, 15_000)
  else toast(added === 0 ? 'Already in your library' : added === 1 ? 'Added 1 book' : `Added ${added} books`)
  void app.sync.transfer()
}
