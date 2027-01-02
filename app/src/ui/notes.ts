import type { App } from '../app.ts'
import { COLORS, colorOf, isBookmark, type Color, type Draft, type Note } from '../notes.ts'
import type { Book } from '../store.ts'
import { ago, h, messageOf, percent, toast } from './dom.ts'
import { showFriends } from './friends.ts'

const pageOf = (note: Draft) => /^page:(\d+)$/.exec(note.locator)?.[1]
const whereOf = (note: Draft) => pageOf(note) ? `Page ${pageOf(note)}` : percent(note.fraction)

export const swatch = (color: Color, props: Record<string, unknown> = {}) =>
  h('button', { className: 'mark-color', type: 'button', style: `--mark: ${COLORS[color]}`, 'aria-label': `Mark ${color}`, title: `Mark ${color}`, ...props })

/** Shows a note to write, change, share and answer. A draft is only kept once it is saved. */
export function showNote(parent: HTMLElement, app: App, source: Note | Draft) {
  const id = 'id' in source ? source.id : null
  const from = 'by' in source ? source.by : null
  const stop = new AbortController()
  let color = source.color

  const colors = h('div', { className: 'mark-colors' }, (Object.keys(COLORS) as Color[]).map(name =>
    swatch(name, { 'aria-pressed': String(name === color), onClick: (event: Event) => {
      color = name
      for (const other of colors.children) other.setAttribute('aria-pressed', String(other === event.currentTarget))
    } })))
  const text = h('textarea', { rows: 4, maxLength: 10_000, value: source.text })
  const form = h('form', { className: 'note-form', onSubmit: async (event: SubmitEvent) => {
    event.preventDefault()
    const changes = { text: text.value.trim(), color }
    if (id) await app.notes.edit(id, changes)
    else await app.notes.add({ ...source, ...changes })
    dialog.close()
  } },
    h('label', { className: 'field' }, h('span', {}, 'Comment'), text), colors,
    h('div', { className: 'row' },
      id && h('button', { className: 'button quiet', type: 'button', onClick: async () => {
        dialog.close()
        await app.notes.remove(id)
        const { book, locator, fraction, quote, text, color } = source
        toast('Note deleted', { label: 'Undo', run: () => void app.notes.add({ book, locator, fraction, quote, text, color }) })
      } }, 'Delete'),
      h('button', { className: 'button primary' }, 'Save')))

  const answer = h('textarea', { rows: 2, maxLength: 5000, required: true })
  const answering = h('form', { className: 'note-form', onSubmit: async (event: SubmitEvent) => {
    event.preventDefault()
    const reply = answer.value.trim()
    if (!reply) return
    answer.value = ''
    await app.notes.reply(id!, reply)
  } },
    h('label', { className: 'field' }, h('span', {}, 'Your reply'), answer),
    h('div', { className: 'row' }, h('button', { className: 'button primary' }, 'Send')))
  const comment = h('p', { className: 'note-text' })
  const thread = h('div', { className: 'thread' })
  const people = h('div', { className: 'people' })

  function sharing(note: Note) {
    const friends = app.sync.friends?.friends ?? []
    return [
      h('h3', {}, 'Share this note'),
      h('p', {}, friends.length ? "If they don't have this book, they get it too." : 'You can share notes with friends on this server.'),
      ...friends.map(name => {
        const shared = note.sharedWith.includes(name)
        const button = h('button', { className: shared ? 'button' : 'button primary', type: 'button', 'aria-label': `${shared ? 'Stop sharing' : 'Share'} with ${name}`, onClick: async () => {
          button.disabled = true
          try { await (shared ? app.notes.unshare(note.id, name) : app.notes.share(note.id, name)) }
          catch (error) { button.disabled = false; problem.textContent = messageOf(error) }
        } }, shared ? 'Stop sharing' : 'Share')
        return h('div', { className: 'person' }, h('span', {}, name), button)
      }),
      problem,
      !friends.length && h('button', { className: 'button', type: 'button', onClick: () => { dialog.close(); showFriends(parent, app) } }, 'Find a friend'),
    ].filter(Boolean) as Node[]
  }
  const problem = h('p', { className: 'form-error', role: 'alert' })

  let shown = ''
  async function draw() {
    const note = id ? await app.notes.get(id) : null
    if (stop.signal.aborted || !id) return
    if (!note || note.deleted) { dialog.close(); return toast(from ? `${from} took this note back` : 'This note was deleted on another device') }
    if (note.unread) void app.notes.seen([id])
    const state = JSON.stringify([note.text, note.sharedWith, note.replies, app.sync.friends])
    if (state === shown) return
    shown = state
    comment.textContent = note.text
    thread.replaceChildren(...note.replies.map(reply => h('div', { className: 'reply' },
      h('p', { className: 'note-meta' }, `${reply.by ?? 'You'}, ${ago(reply.at)}`, !reply.by && h('button', { type: 'button', 'aria-label': 'Delete your reply', onClick: () => void app.notes.removeReply(id, reply.id) }, 'Delete')),
      h('p', { className: 'note-text' }, reply.text))))
    answering.hidden = !note.by && !note.sharedWith.length && !note.replies.length
    if (note.by) people.replaceChildren(note.sharedWith.length ? h('p', {}, `Also shared with ${note.sharedWith.join(', ')}. They see your replies too.`) : '')
    else people.replaceChildren(...app.notes.synced && app.sync.friends ? sharing(note) : [])
  }

  const dialog = h('dialog', { className: 'dialog account note-dialog', onClose: () => { stop.abort(); dialog.remove() } },
    h('header', {}, h('h2', {}, from ? `From ${from}` : id ? 'Your note' : 'New comment'),
      h('button', { className: 'button quiet', type: 'button', onClick: () => dialog.close() }, 'Close')),
    source.quote ? h('blockquote', { style: `--mark: ${colorOf(source)}` }, source.quote) : h('p', { className: 'note-meta' }, whereOf(source)),
    from ? comment : form, id && thread, id && answering, id && people)
  app.addEventListener('change', () => void draw(), { signal: stop.signal })
  parent.append(dialog)
  dialog.showModal()
  if (!from) text.focus()
  void draw()
}

interface PanelOptions {
  notes: Note[]
  /** Whether a friend's note is further on than this reader has got. */
  isAhead: (note: Note) => boolean
  hideAhead: boolean
  onHideAhead: (on: boolean) => void
  onReveal: (note: Note) => void
  onGo: (note: Note) => void
  onOpen: (note: Note) => void
  onRemoveBookmark: (note: Note) => void
  /** Comments on the page, where there is no text to mark. */
  onAddHere: (() => void) | null
  onExport: () => void
  exportLabel: string
  onClose: () => void
}

/** The list of a book's notes, beside the page. */
export function notesPanel(o: PanelOptions) {
  const item = (note: Note) => {
    if (o.isAhead(note)) return h('li', { className: 'note ahead' },
      h('p', {}, `${note.by} left a note at ${whereOf(note)}`),
      h('button', { className: 'button', onClick: () => o.onReveal(note) }, 'Show anyway'))
    if (isBookmark(note)) return h('li', { className: 'note bookmark', style: `--mark: ${colorOf(note)}` },
      h('button', { className: 'note-go', onClick: () => o.onGo(note) }, note.text || whereOf(note)),
      h('div', { className: 'note-meta' }, h('span', {}, `Bookmark${note.text ? `, ${whereOf(note)}` : ''}`), h('button', { onClick: () => o.onRemoveBookmark(note) }, 'Remove')))
    const meta = [
      whereOf(note), note.by && `from ${note.by}`, !note.by && note.sharedWith.length && `shared with ${note.sharedWith.join(', ')}`,
      note.replies.length && (note.replies.length === 1 ? '1 reply' : `${note.replies.length} replies`),
    ].filter(Boolean).join(', ')
    return h('li', { className: 'note', style: `--mark: ${colorOf(note)}` },
      h('button', { className: 'note-go', onClick: () => o.onGo(note) }, note.quote || whereOf(note)),
      note.text && h('p', { className: 'note-text' }, note.text),
      h('div', { className: 'note-meta' }, h('span', {}, meta), h('button', { onClick: () => o.onOpen(note) }, note.by ? 'Reply' : 'Edit')))
  }
  return h('section', { className: 'panel notes', 'aria-label': 'Notes' },
    h('header', {}, h('h2', {}, 'Notes'), h('button', { className: 'button quiet', onClick: o.onClose }, 'Done')),
    o.onAddHere && h('button', { className: 'button primary', onClick: o.onAddHere }, 'Comment on this page'),
    o.notes.length ? h('ul', {}, o.notes.map(item))
      : h('p', { className: 'nothing' }, `No notes yet. ${o.onAddHere ? '' : 'Select some text in the book to mark it or to write a comment. '}Tap the top right corner of a page to bookmark it.`),
    o.notes.some(n => n.by) && h('label', { className: 'toggle' },
      h('input', { type: 'checkbox', checked: o.hideAhead, onChange: (e: Event) => o.onHideAhead((e.target as HTMLInputElement).checked) }),
      "Hide friends' notes until I get there"),
    o.notes.length > 0 && h('button', { className: 'button', onClick: o.onExport }, o.exportLabel))
}

/** All notes of a book as plain text. */
export function asText(title: string, author: string | null, notes: Note[]) {
  const block = (note: Note) => [
    `${whereOf(note)}${note.by ? `, from ${note.by}` : isBookmark(note) ? ', bookmark' : ''}`,
    note.quote && `"${note.quote}"`, note.text,
    ...note.replies.map(r => `  ${r.by ?? 'You'}: ${r.text}`),
  ].filter(Boolean).join('\n')
  return `${title}${author ? `\n${author}` : ''}\n\n${notes.map(block).join('\n\n')}\n`
}

/** What friends wrote since the last look, one row per book, shown above the library. */
export function newNotes(notes: Note[], books: Book[], titleOf: (book: Book) => string, onShow: (book: string) => void) {
  return books.flatMap(book => {
    const unread = notes.filter(n => n.book === book.id)
    if (!unread.length) return []
    const [{ by }] = unread
    const what = unread.length > 1 ? `${unread.length} notes have something new` : by ? `New note from ${by}` : 'New reply to your note'
    return [h('div', { className: 'notice' }, h('p', {}, `${what} in "${titleOf(book)}"`),
      h('button', { className: 'button primary', onClick: () => onShow(book.id) }, 'Show'))]
  })
}
