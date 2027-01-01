import type { Friends } from '../api.ts'
import type { App } from '../app.ts'
import type { Book } from '../store.ts'
import { h, messageOf, toast } from './dom.ts'

/** A dialog that `fill` draws again whenever something changes, here or on a friend's device. */
function open(parent: HTMLElement, app: App, title: string, fill: (friends: Friends) => (Node | string)[], ...top: Node[]) {
  const body = h('div', { className: 'people' })
  let shown = ''
  const draw = () => {
    const friends = app.sync.friends ?? { friends: [], received: [], sent: [] }
    if (shown === (shown = JSON.stringify(friends))) return // keeps the keyboard focus
    body.replaceChildren(...fill(friends))
  }
  const stop = new AbortController()
  app.addEventListener('change', draw, { signal: stop.signal })
  const dialog = h('dialog', { className: 'dialog account', onClose: () => { stop.abort(); dialog.remove() } },
    h('header', {}, h('h2', {}, title), h('button', { className: 'button quiet', onClick: () => dialog.close() }, 'Close')),
    ...top, body)
  draw()
  parent.append(dialog)
  dialog.showModal()
  return dialog
}

/** A button that waits for its work, and can be used again if that fails. */
function action(label: string, name: string, work: () => Promise<unknown>, className = 'button') {
  const button = h('button', { className, 'aria-label': name, onClick: async () => {
    button.disabled = true
    try { await work() } catch (error) { toast(messageOf(error)); button.disabled = false }
  } }, label)
  return button
}

const row = (name: string, ...buttons: Node[]) => h('div', { className: 'person' }, h('span', {}, name), ...buttons)

const accept = (app: App, name: string) =>
  action('Accept', `Accept ${name}`, async () => { await app.api.invite(name); await app.sync.refresh() }, 'button primary')
const remove = (app: App, name: string, label: string) =>
  action(label, `${label} ${name}`, async () => { await app.api.removeFriend(name); await app.sync.refresh() })

export function showFriends(parent: HTMLElement, app: App) {
  const error = h('p', { className: 'form-error', role: 'alert' })
  const nickname = h('input', { name: 'nickname', required: true, maxLength: 32, autocomplete: 'off', autocapitalize: 'none', spellcheck: false })
  const submit = h('button', { className: 'button primary' }, 'Invite')
  const form = h('form', { className: 'invite', onSubmit: async (event: SubmitEvent) => {
    event.preventDefault()
    error.textContent = ''
    submit.disabled = true
    try {
      const { username, friends } = await app.api.invite(nickname.value.trim())
      nickname.value = ''
      if (friends) toast(`You and ${username} are friends`)
      await app.sync.refresh()
    } catch (reason) { error.textContent = messageOf(reason) }
    submit.disabled = false
  } }, h('label', { className: 'field' }, h('span', {}, 'Nickname'), nickname), submit, error)
  const progress = h('input', { type: 'checkbox', checked: app.sync.showsProgress, onChange: async () => {
    progress.disabled = true
    try { await app.api.showProgress(progress.checked); await app.sync.refresh() }
    catch (reason) { progress.checked = !progress.checked; toast(messageOf(reason)) }
    progress.disabled = false
  } })

  const group = (title: string, names: string[], buttons: (name: string) => Node[]) =>
    names.length ? [h('h3', {}, title), ...names.map(name => row(name, ...buttons(name)))] : []
  open(parent, app, 'Friends', ({ friends, received, sent }) => {
    const groups = [
      ...group('Want to be friends', received, name => [remove(app, name, 'Decline'), accept(app, name)]),
      ...group('Your friends', friends, name => [remove(app, name, 'Remove')]),
      ...group('Waiting for an answer', sent, name => [remove(app, name, 'Cancel')]),
    ]
    return groups.length ? groups : [h('p', {}, 'No friends yet. Type the nickname of someone who uses this server.')]
  }, form, ...app.sync.showsProgress === null ? [] : [h('label', { className: 'toggle' }, progress,
    h('span', {}, 'Show friends how far I am in books they have too, and see the same of those who show it'))])
}

export function showShare(parent: HTMLElement, app: App, book: Book, title: string) {
  const dialog = open(parent, app, `Share "${title}"`, ({ friends }) => [
    h('p', {}, friends.length
      ? 'It appears in their library, and they keep it even if you delete yours.'
      : 'You can share books with friends on this server.'),
    ...friends.map(name => {
      const button = action('Share', `Share with ${name}`, async () => {
        await app.api.share(book.id, name)
        button.replaceWith(h('span', { className: 'done', role: 'status' }, 'Shared'))
      }, 'button primary')
      return row(name, button)
    }),
    h('button', { className: 'button', onClick: () => { dialog.close(); showFriends(parent, app) } }, 'Find a friend'),
  ])
}

/** Invitations waiting for an answer, shown above the library. */
export const invitations = (app: App) => (app.sync.friends?.received ?? []).map(name =>
  h('div', { className: 'notice' }, h('p', {}, `${name} wants to be friends`), remove(app, name, 'Decline'), accept(app, name)))
