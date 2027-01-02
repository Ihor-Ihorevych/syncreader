// What the installed app adds around the page, with a stand-in for its Rust and Kotlin side.
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import type { Page } from 'playwright-core'
import { epub, fb2, toBytes } from './books.ts'
import { PASSWORD, setup, startBrowser, stopBrowser, until } from './devices.ts'

before(startBrowser)
after(stopBrowser)

const BOOK = toBytes(fb2(), 'windows-1251')
interface Opened { name: string; bytes: number[] }
const file = (name: string, content: Buffer) => ({ name, bytes: [...content] })

/** From the next time the page loads, it runs inside the app, which has these files to open. */
const inApp = (page: Page, files: Opened[] = []) => page.addInitScript(files => {
  const calls: { command: string; args: any }[] = [], callbacks: ((message: unknown) => void)[] = []
  let waiting = sessionStorage.handedOver ? [] : files
  const shell = {
    calls,
    open(files: Opened[]) { waiting = files; dispatchEvent(new Event('opened-files')) },
  }
  Object.assign(window, {
    isTauri: true, shell,
    __TAURI_INTERNALS__: {
      transformCallback: (callback: (message: unknown) => void) => callbacks.push(callback) - 1,
      invoke: async (command: string, args: any) => {
        calls.push({ command, args: JSON.parse(JSON.stringify(args ?? null)) })
        if (command !== 'opened_files') return null
        const files = waiting, whole = files.flatMap(f => f.bytes), middle = Math.ceil(whole.length / 2)
        waiting = []
        sessionStorage.handedOver = 'yes'
        // In two parts, of which the last one comes after the answer.
        const send = (index: number, part: number[]) => callbacks[args.contents.id]({ index, message: new Uint8Array(part).buffer })
        send(0, whole.slice(0, middle))
        setTimeout(() => send(1, whole.slice(middle)), 50)
        return files.map(f => ({ name: f.name, size: f.bytes.length }))
      },
    },
  })
}, files)
const calls = (page: Page, command: string) => page.evaluate(command => (window as any).shell.calls.filter((c: any) => c.command === command).map((c: any) => c.args), command)
const open = (page: Page, files: Opened[]) => page.evaluate(files => (window as any).shell.open(files), files)

test('a file opened with the app is added and shown at once', async t => {
  const pc = await (await setup(t)).device('PC')
  await inApp(pc.page, [file('book.fb2', BOOK)])
  await pc.page.reload()
  await pc.page.locator('.reader-title', { hasText: 'Проверка' }).waitFor()
  await pc.ready()
  await pc.slide(0.5); await pc.press('ArrowRight')
  const left = await pc.where()

  // Another one, while this is open. Back leads to the library, not to the first book.
  await open(pc.page, [file('x.epub', epub())])
  await pc.page.locator('.reader-title', { hasText: 'Тестовий EPUB' }).waitFor()
  await pc.ready()
  await pc.back()
  await until(async () => await pc.page.locator('.book').count() === 2, 'both books')

  // One that is there already opens where it was left.
  await open(pc.page, [file('copy.fb2', BOOK)])
  await pc.page.locator('.reader-title', { hasText: 'Проверка' }).waitFor()
  await pc.ready()
  assert.equal((await pc.where()).start, left.start)
  await open(pc.page, [file('copy.fb2', BOOK)])
  await pc.page.waitForTimeout(500)
  assert.equal((await pc.where()).start, left.start)
  await pc.back()
  await pc.book('Проверка').waitFor()
  assert.equal(await pc.page.locator('.book').count(), 2)
  assert.deepEqual(pc.errors, [])
})

test('several files are added to the library, and a wrong one is named', async t => {
  const pc = await (await setup(t)).device('PC')
  await inApp(pc.page)
  await pc.page.reload()
  await open(pc.page, [file('book.fb2', BOOK), file('x.epub', epub())])
  await pc.toast('Added 2 books').waitFor()
  await until(async () => await pc.page.locator('.book').count() === 2, 'both books')
  await open(pc.page, [file('photo.jpg', Buffer.from([0xff, 0xd8, 1, 2]))])
  await pc.toast(/Couldn't add photo\.jpg/).waitFor()
  await open(pc.page, [file('gone.fb2', Buffer.alloc(0))])
  await pc.toast(/Couldn't add gone\.fb2: the file is empty or can't be read/).waitFor()
  assert.equal(await pc.page.locator('.library').count(), 1)
})

test('a file waits until somebody has logged in', async t => {
  const pc = await (await setup(t)).device('PC')
  await pc.page.getByRole('button', { name: 'Account anna' }).click()
  await pc.page.getByRole('button', { name: 'Log out' }).click()
  await pc.page.getByRole('dialog').getByRole('button', { name: 'Log out' }).last().click()
  await pc.page.getByLabel('Password').waitFor()
  await inApp(pc.page, [file('book.fb2', BOOK)])
  await pc.page.reload()
  await pc.page.getByLabel('Password').fill(PASSWORD)
  assert.deepEqual(await calls(pc.page, 'opened_files'), [])
  await pc.page.getByRole('button', { name: 'Log in' }).click()
  await pc.page.locator('.reader-title', { hasText: 'Проверка' }).waitFor()
  await pc.ready()
})

test('on a phone, reading keeps the screen on for a while and takes the volume keys', async t => {
  const phone = await (await setup(t)).device('Phone')
  await phone.add('book.fb2', BOOK)
  await phone.book('Проверка').waitFor()
  await phone.page.addInitScript(() => Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Linux; Android 16)' }))
  await inApp(phone.page)
  await phone.page.clock.install()
  await phone.page.reload()
  const last = async () => (await calls(phone.page, 'set_reading')).at(-1)
  await phone.book('Проверка').waitFor()
  assert.equal(await last(), undefined)
  await phone.openBook('Проверка')
  assert.deepEqual(await last(), { open: true, awake: true })
  // The keys arrive like this. They turn pages, but not behind a comment.
  const key = (key: string) => phone.page.evaluate(key => void dispatchEvent(new KeyboardEvent('keydown', { key })), key)
  const first = await phone.where()
  await key('PageDown'); await phone.settle()
  const second = await phone.where()
  assert.ok(second.start >= first.end)
  await key('PageUp'); await phone.settle()
  assert.equal((await phone.where()).start, first.start)

  await phone.page.clock.runFor('09:00')
  assert.deepEqual(await last(), { open: true, awake: true })
  await phone.page.clock.runFor('02:00')
  assert.deepEqual(await last(), { open: true, awake: false })
  await key('PageDown')
  await until(async () => (await last()).awake, 'the screen to stay on again')
  await phone.back()
  assert.deepEqual(await last(), { open: false, awake: false })
})

test('a browser keeps the screen on too, also after being away', async t => {
  const pc = await (await setup(t)).device('PC')
  await pc.add('book.fb2', BOOK)
  await pc.page.addInitScript(() => {
    const held = new Set<object>()
    Object.assign(window, { held })
    Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => {
      const lock = { release: async () => { held.delete(lock) } }
      held.add(lock)
      return lock
    } } })
  })
  await pc.book('Проверка').waitFor()
  await pc.page.reload()
  const held = () => pc.page.evaluate(() => (window as any).held.size as number)
  await pc.openBook('Проверка')
  assert.equal(await held(), 1)
  await pc.press('ArrowRight', 2)
  assert.equal(await held(), 1)
  await pc.page.evaluate(() => { (window as any).held.clear(); document.dispatchEvent(new Event('visibilitychange')) })
  await until(async () => await held() === 1, 'the screen to be kept on again')
  await pc.back()
  await until(async () => await held() === 0, 'the screen to be let go')
  assert.deepEqual(pc.errors, [])
})

test('Page Down does not turn pages behind a comment', async t => {
  const phone = await (await setup(t)).device('Phone')
  await phone.add('book.fb2', BOOK)
  await phone.openBook('Проверка')
  await phone.page.evaluate(() => {
    const { doc } = (document.querySelector('foliate-view') as any).renderer.getContents()[0], text = doc.querySelector('p').firstChild
    doc.getSelection().setBaseAndExtent(text, 0, text, 5)
  })
  await phone.page.getByRole('button', { name: 'Comment' }).click()
  const before = await phone.where()
  await phone.page.evaluate(() => void dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown' })))
  await phone.settle()
  assert.deepEqual(await phone.where(), before)
})
