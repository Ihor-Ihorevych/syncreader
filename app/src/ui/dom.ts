type Child = Node | string | null | undefined | false
type Props = Record<string, unknown>

/** Creates an element. `on*` props become listeners, known properties are set, the rest become attributes. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag)
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue
    if (name.startsWith('on')) element.addEventListener(name.slice(2).toLowerCase(), value as EventListener)
    else if (name === 'style') element.style.cssText = String(value)
    else if (name in element && !name.includes('-')) (element as unknown as Props)[name] = value
    else element.setAttribute(name, value === true ? '' : String(value))
  }
  element.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false) as (Node | string)[])
  return element
}

export const messageOf = (error: unknown) =>
  error instanceof TypeError && /fetch/i.test(error.message) ? "The server can't be reached"
    : error instanceof DOMException && error.name === 'TimeoutError' ? 'The server took too long to answer'
    : error instanceof Error ? error.message : String(error)

export function toast(message: string, action?: { label: string; run: () => void }, duration = action ? 12_000 : 5_000) {
  const close = () => { clearTimeout(timer); item.remove() }
  const item = h('div', { className: 'toast' }, h('span', {}, message),
    action && h('button', { onClick: () => { close(); action.run() } }, action.label))
  const region = document.getElementById('toasts')!
  // Three at most, so they never cover the page.
  while (region.childElementCount >= 3) region.firstElementChild!.remove()
  region.append(item)
  const timer = setTimeout(close, duration)
  return { close, update: (text: string) => { item.firstElementChild!.textContent = text } }
}

export function confirm(title: string, text: string, action: string): Promise<boolean> {
  return new Promise(resolve => {
    const dialog = h('dialog', { className: 'dialog', onClose: () => { dialog.remove(); resolve(dialog.returnValue === 'yes') } },
      h('h2', {}, title), h('p', {}, text),
      h('form', { method: 'dialog' },
        h('button', { className: 'button', value: 'no', autofocus: true }, 'Cancel'),
        h('button', { className: 'button danger', value: 'yes' }, action)))
    document.body.append(dialog)
    dialog.showModal()
  })
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [['day', 86_400_000], ['hour', 3_600_000], ['minute', 60_000]]
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

export function ago(time: number) {
  const passed = Date.now() - time
  if (passed > 14 * 86_400_000) return new Date(time).toLocaleDateString('en', { day: 'numeric', month: 'long', year: 'numeric' })
  const [unit, size] = UNITS.find(([, size]) => passed >= size) ?? []
  return unit ? relative.format(-Math.floor(passed / size!), unit) : 'just now'
}

export const percent = (fraction: number) => `${Math.round(fraction * 100)}%`
