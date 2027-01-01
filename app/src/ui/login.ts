import { Api } from '../api.ts'
import { saveSession, type Session } from '../app.ts'
import { field, newPassword } from './account.ts'
import { h, messageOf } from './dom.ts'

/** The web version always uses the server it came from. */
const WEB = import.meta.env.MODE === 'web'
const DEFAULT_SERVER = import.meta.env.VITE_SERVER ?? '' // from app/.env
const DEFAULT_DEVICE = (/Android|iPhone/.test(navigator.userAgent) ? 'Phone' : 'PC') + (WEB ? ' browser' : '')

export function showLogin(root: HTMLElement, last: Session | null, onDone: (session: Session) => void, notice = '') {
  let creating = false
  const error = h('p', { className: 'form-error', role: 'alert' }, notice)
  const submit = h('button', { className: 'button primary' })
  const other = h('button', { className: 'button quiet', type: 'button', onClick: () => {
    creating = !creating
    error.textContent = ''
    username.querySelector('input')!.value = creating ? '' : last?.username ?? ''
    fill()
  } })
  const username = field('username', 'Username', { value: last?.username ?? '', autocomplete: 'username', autocapitalize: 'none', maxLength: 32 })
  const device = field('device', 'Name of this device', { value: last?.device ?? DEFAULT_DEVICE, maxLength: 64 })
  const address = field('server', 'Server address', { value: last?.server ?? DEFAULT_SERVER, inputMode: 'url', spellcheck: false, placeholder: 'https://books.example.com' })

  async function onSubmit(event: SubmitEvent) {
    event.preventDefault()
    const data = new FormData(form)
    const text = (name: string) => String(data.get(name)).trim()
    const typed = WEB ? location.origin : text('server'), password = String(data.get('password'))
    const server = (/^https?:\/\//.test(typed) ? typed : `https://${typed}`).replace(/\/+$/, '')
    error.textContent = ''
    if (creating && password !== data.get('repeat')) return void (error.textContent = 'The two passwords are different')
    submit.disabled = true
    try {
      const api = new Api(server)
      if (creating) await api.register(text('username'), password, text('device'), text('code'))
      else await api.login(text('username'), password, text('device'))
      const session = { server, username: text('username'), device: text('device'), token: api.token }
      saveSession(session)
      onDone(session)
    } catch (reason) {
      error.textContent = messageOf(reason)
      submit.disabled = false
    }
  }

  const form = h('form', { className: 'login', onSubmit })
  function fill() {
    submit.textContent = creating ? 'Create account' : 'Log in'
    other.textContent = creating ? 'I already have an account' : 'Create an account'
    form.replaceChildren(
      h('h1', {}, 'SyncReader'),
      h('p', {}, 'Your books, open where you stopped.'),
      username,
      ...creating ? [
        field('password', 'Password', newPassword),
        field('repeat', 'Repeat password', newPassword),
        field('code', 'Invite code', { autocomplete: 'off', autocapitalize: 'none', spellcheck: false, maxLength: 64 }),
      ] : [field('password', 'Password', { type: 'password', autocomplete: 'current-password' })],
      device, ...WEB ? [] : [address], error, submit, other)
    form.querySelector<HTMLInputElement>(last && !creating ? '[name=password]' : '[name=username]')!.focus()
  }
  fill()
  root.replaceChildren(h('main', { className: 'login-screen' }, form))
  form.querySelector<HTMLInputElement>(last ? '[name=password]' : '[name=username]')!.focus()
}
