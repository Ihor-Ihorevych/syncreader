import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { TestContext } from 'node:test'
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright-core'
// @ts-ignore: the server is plain JavaScript
import { startServer, sha256, PASSWORD } from '../../server/test/helpers.js'

const ROOT = join(import.meta.dirname, '..')
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.wasm': 'application/wasm' }
const CSP = JSON.parse(readFileSync(join(ROOT, 'src-tauri/tauri.conf.json'), 'utf8')).app.security.csp as string

const site = createServer((req, res) => {
  const path = new URL(req.url!, 'http://x').pathname
  try {
    const body = readFileSync(join(ROOT, 'dist', path === '/' ? 'index.html' : path))
    res.writeHead(200, { 'content-type': TYPES[extname(path) || '.html'] ?? 'application/octet-stream', 'content-security-policy': CSP }).end(body)
  } catch { res.writeHead(404).end() }
})
let browser: Browser | undefined
export async function startBrowser() {
  await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve))
  browser = await chromium.launch({ channel: 'msedge' })
}
export async function stopBrowser() { await browser?.close(); site.closeAllConnections(); site.close() }

const SHAPES: Record<string, BrowserContextOptions> = {
  PC: { viewport: { width: 1300, height: 850 } },
  Phone: { viewport: { width: 390, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
}

export async function setup(t: TestContext, moreOrigins: string[] = []) {
  const origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`
  const server = await startServer(t, { now: undefined, origins: [origin, ...moreOrigins], webDir: join(ROOT, 'dist-web') })
  const placeOnServer = () => server.db.prepare('SELECT locator, fraction, device FROM positions ORDER BY read_at DESC').get() as { locator: string; fraction: number; device: string } | undefined

  async function device(name: 'PC' | 'Phone', appearance: object = {}, user = 'anna') {
    const context = await browser!.newContext(SHAPES[name])
    t.after(() => context.close())
    await context.addInitScript(a => { if (!localStorage.appearance) localStorage.appearance = a }, JSON.stringify(appearance))
    // Cuts off the server from inside the page: requests sent while closing would slip past Playwright's own switch.
    await context.addInitScript(() => {
      const real = window.fetch
      window.fetch = (...args) => localStorage.cutOff && String(args[0]).includes('/api/')
        ? Promise.reject(new TypeError('Failed to fetch')) : real(...args)
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    const errors: string[] = []
    page.on('pageerror', e => errors.push(String(e)))
    await page.goto(origin)
    await page.getByLabel('Username').fill(user)
    await page.getByLabel('Password').fill(PASSWORD)
    await page.getByLabel('Name of this device').fill(name)
    await page.getByLabel('Server address').fill(server.url.replace('/api', ''))
    await page.getByRole('button', { name: 'Log in' }).click()
    await page.getByRole('button', { name: 'Add books' }).first().waitFor()
    return tools(page, errors)
  }

  /** A browser at the address of the server itself, which sends the web version. */
  async function web(shape: 'PC' | 'Phone') {
    const context = await browser!.newContext(SHAPES[shape])
    t.after(() => context.close())
    const newTab = async () => {
      const page = await context.newPage()
      page.setDefaultTimeout(8000)
      const errors: string[] = []
      page.on('pageerror', e => errors.push(String(e)))
      await page.goto(server.url.replace('/api', ''))
      const login = async (user = 'anna') => {
        await page.getByLabel('Username').fill(user)
        await page.getByLabel('Password').fill(PASSWORD)
        await page.getByRole('button', { name: 'Log in' }).click()
        await page.getByRole('button', { name: 'Add books' }).first().waitFor()
      }
      return { ...tools(page, errors), login, newTab }
    }
    return newTab()
  }
  return { server, device, web, placeOnServer }
}

export type Device = ReturnType<typeof tools>

export function tools(page: Page, errors: string[]) {
  const add = async (name: string, buffer: Buffer | string) => {
    await page.locator('input[type=file]').setInputFiles({ name, mimeType: '', buffer: Buffer.from(buffer as string) })
  }
  const book = (title: string) => page.getByRole('button', { name: title, exact: false }).and(page.locator('.book'))
  const ready = async () => { await page.locator('.reader-message').waitFor({ state: 'detached' }); await settle() }
  const openBook = async (title: string) => { await book(title).click(); await ready() }
  /** Waits until the page has stopped moving. */
  const settle = async () => {
    let last = ''
    for (let same = 0; same < 3;) {
      await page.waitForTimeout(100)
      const now = await page.evaluate(() => (document.querySelector('foliate-view') as any)?.lastLocation?.cfi ?? document.querySelector('.chapter')?.textContent ?? '')
      same = now === last ? same + 1 : 0
      last = now
    }
  }
  /** What the screen shows: the chapter and the range of its text. */
  const where = () => page.evaluate(() => {
    const view = document.querySelector('foliate-view') as any
    const { range, fraction } = view.lastLocation
    const doc = range.startContainer.ownerDocument
    const offset = (node: Node, at: number) => {
      const r = doc.createRange()
      r.setStart(doc.body, 0); r.setEnd(node, at)
      return r.toString().length
    }
    return {
      chapter: view.renderer.getContents()[0].index as number, fraction: fraction as number,
      start: offset(range.startContainer, range.startOffset), end: offset(range.endContainer, range.endOffset),
    }
  })
  const press = async (key: string, times = 1) => { for (let i = 0; i < times; i++) { await page.keyboard.press(key); await settle() } }
  const back = async () => { await page.evaluate(() => history.back()); await page.locator('.library').waitFor() }
  const slide = async (fraction: number) => {
    await page.locator('.reader-bottom input').evaluate((input: HTMLInputElement, f) => { input.value = String(f); input.dispatchEvent(new Event('change')) }, fraction)
    await settle()
  }
  const openPanel = async (name: 'Appearance' | 'Contents' | 'Notes') => {
    if (!await page.locator('.reader.bars').count()) await page.keyboard.press('Enter')
    await page.getByRole('button', { name }).click()
  }
  const toast = (text: string | RegExp) => page.locator('.toast', { hasText: text })
  /** The document of the chapter on screen. */
  const inBook = <T>(script: (doc: Document) => T) => page.evaluate(
    `(${script})(document.querySelector('foliate-view').renderer.getContents()[0].doc)`) as Promise<T>
  const cutOff = (off: boolean) => page.evaluate(off => { if (off) localStorage.cutOff = '1'; else delete localStorage.cutOff }, off)
  const comeBack = () => page.evaluate(() => void dispatchEvent(new Event('focus')))
  return { page, errors, add, book, ready, openBook, settle, where, press, back, slide, openPanel, toast, inBook, cutOff, comeBack }
}

/** Polls, because syncing happens in the background. */
export async function until<T>(check: () => T | Promise<T>, what: string, ms = 8000): Promise<NonNullable<T>> {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value as NonNullable<T>
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`)
    await new Promise(r => setTimeout(r, 50))
  }
}

type Spot = Awaited<ReturnType<Device['where']>>
/** True if `b` shows the text that `a` starts with. Scrolling may be off by a line. */
export const showsStartOf = (a: Spot, b: Spot, slack = 0) =>
  a.chapter === b.chapter && b.start - slack <= a.start && a.start < b.end

export { PASSWORD, sha256 }
