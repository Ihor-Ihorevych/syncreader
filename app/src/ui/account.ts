import type { App } from '../app.ts'
import { showFriends } from './friends.ts'
import { h, messageOf, toast } from './dom.ts'

export const field = (name: string, label: string, props: Record<string, unknown> = {}) =>
  h('label', { className: 'field' }, h('span', {}, label), h('input', { name, required: true, ...props }))

export const newPassword = { type: 'password', autocomplete: 'new-password', minLength: 4, maxLength: 256 }

/** Shows who is logged in, with the ways to change the password or log out. */
export function showAccount(parent: HTMLElement, app: App, onLogout: () => void) {
  const error = h('p', { className: 'form-error', role: 'alert' })
  const submit = h('button', { className: 'button primary' }, 'Change password')

  async function onSubmit(event: SubmitEvent) {
    event.preventDefault()
    const data = new FormData(form)
    error.textContent = ''
    if (data.get('next') !== data.get('repeat')) return void (error.textContent = 'The two new passwords are different')
    submit.disabled = true
    try {
      await app.api.changePassword(String(data.get('current')), String(data.get('next')))
      dialog.close()
      toast('Password changed. Your other devices need to log in again.')
    } catch (reason) {
      error.textContent = messageOf(reason)
      submit.disabled = false
    }
  }

  const form = h('form', { className: 'account-form', onSubmit },
    // Lets password managers know whose password this is.
    h('input', { name: 'username', value: app.session.username, autocomplete: 'username', readOnly: true, hidden: true }),
    field('current', 'Current password', { type: 'password', autocomplete: 'current-password' }),
    field('next', 'New password', newPassword),
    field('repeat', 'Repeat new password', newPassword),
    error, submit)
  const dialog = h('dialog', { className: 'dialog account', onClose: () => dialog.remove() },
    h('header', {}, h('h2', {}, app.session.username),
      h('button', { className: 'button quiet', onClick: () => dialog.close() }, 'Close')),
    form,
    app.sync.friends && h('button', { className: 'button', onClick: () => { dialog.close(); showFriends(parent, app) } }, 'Friends'),
    h('button', { className: 'button', onClick: () => { dialog.close(); onLogout() } }, 'Log out'),
    h('p', { className: 'version' }, `SyncReader ${__VERSION__}`))
  parent.append(dialog)
  dialog.showModal()
}
