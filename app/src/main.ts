import { App, loadSession, saveSession, type Session } from './app.ts'
import { FONT_FACES } from './appearance.ts'
import type { Note } from './notes.ts'
import { openedFiles } from './opened.ts'
import type { Book } from './store.ts'
import { confirm, h, toast } from './ui/dom.ts'
import { addBooks, showLibrary, titleOf } from './ui/library.ts'
import { showLogin } from './ui/login.ts'
import { showReader } from './ui/reader.ts'
import { updates } from './updates.ts'
import './style.css'

const root = document.getElementById('app')!
document.head.append(h('style', {}, FONT_FACES))

let leave: () => unknown = () => {}

/** Each screen stops the one before it, and waits until it has saved everything. */
async function go(show: () => () => unknown) {
  const last = leave
  leave = () => {}
  await last()
  leave = show()
}

function login(session: Session | null, notice?: string) {
  void go(() => {
    const waiting = new AbortController()
    const done = (session: Session) => { waiting.abort(); return start(session) }
    // Another browser tab logged in.
    addEventListener('storage', () => {
      const other = loadSession()
      if (other?.token) void done(other)
    }, { signal: waiting.signal })
    showLogin(root, session, done, notice)
    return () => waiting.abort()
  })
}

async function start(session: Session) {
  const app = await App.open(session)
  void navigator.storage?.persist?.()
  let ended = false

  const end = async (notice?: string) => {
    if (ended) return
    ended = true
    removeEventListener('popstate', route)
    removeEventListener('opened-files', onOpened)
    // Another tab may have logged in again already.
    const newer = loadSession()
    const signedOut = { ...session, token: null }
    if (newer?.token === session.token) saveSession(signedOut)
    await leave()
    leave = () => {}
    app.close()
    history.replaceState(null, '')
    if (newer?.token && newer.token !== session.token) await start(newer)
    else login(signedOut, notice)
  }

  // Opening a book is a step in the browser history, so the Back button and gesture close it.
  // What is open over the book is one more step, which the reader looks after.
  let shown: string | null | undefined
  const route = () => {
    const id = (history.state?.book as string | undefined) ?? null
    if (id === shown) return
    shown = id
    void go(() => id
      ? showReader(root, app, id, leaveBook, history.state.panel)
      : showLibrary(root, app, {
        onOpen: open,
        onLogout: async () => {
          const waiting = (await app.store.all()).some(b => b.pending || b.deleting || (b.hasFile && !b.onServer)) || await app.notes.waiting()
          if (!await confirm('Log out?', waiting
            ? 'Some changes have not reached the server yet. They stay on this device and sync when you log in again.'
            : 'Your books stay on this device for when you log in again.', 'Log out')) return
          void app.api.logout().catch(() => {})
          await end()
        },
      }))
  }
  const leaveBook = () => history.go(history.state?.over ? -2 : -1)

  const open = async (book: string, panel?: 'notes') => {
    const last = history.state?.book as string | undefined
    if (last === book) return
    if (history.state?.over) await new Promise(done => { addEventListener('popstate', done, { once: true }); history.back() })
    // Back always leads to the library.
    if (last) history.replaceState({ book, panel }, '')
    else history.pushState({ book, panel }, '')
    route()
  }

  /** Books that were opened with the app, from the file manager for example. */
  async function takeOpened() {
    const files = await openedFiles()
    if (!files.length || ended) return
    const ids = await addBooks(app, files, files.length === 1)
    if (ended) return
    if (files.length > 1) { if (history.state?.book) leaveBook() }
    else if (ids.length) await open(ids[0])
  }
  let taking = Promise.resolve()
  const onOpened = () => { taking = taking.then(takeOpened).catch(console.error) }
  addEventListener('opened-files', onOpened)

  app.addEventListener('news', async event => {
    const note = (event as CustomEvent<Note>).detail
    const book = await app.store.get(note.book)
    if (!book || ended || !history.state?.book) return // the library shows it by itself
    const title = titleOf(book), by = note.replies.findLast(r => r.by)?.by
    toast(note.by && !note.replies.some(r => r.by) ? `${note.by} shared a note in "${title}"` : `${by ?? note.by} replied to a note in "${title}"`)
  })

  app.addEventListener('change', () => {
    if (app.sync.status === 'signed-out') void end('Please log in again. Your books and places are safe.')
  })
  app.addEventListener('shared', event => {
    const book = (event as CustomEvent<Book>).detail
    toast(`${book.from} shared "${titleOf(book)}" with you`)
  })
  addEventListener('popstate', route)
  route()
  if (history.state?.over) history.back() // from before a reload
  onOpened()
  app.syncAll()
}

addEventListener('unhandledrejection', event => {
  console.error(event.reason)
  if (event.reason?.name === 'QuotaExceededError') toast('This device has run out of space for books')
})

updates.watch()

const session = loadSession()
if (session?.token) start(session).catch(error => { console.error(error); login(session, 'Your library could not be opened. Try logging in again.') })
else login(session)
