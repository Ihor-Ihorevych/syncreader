// Drives the app on a phone connected by USB, next to an Edge window acting as the PC.
// Needs a test build: npx tauri android build --apk --target aarch64 --features tauri/devtools
// It ERASES the app's data on that phone, so it only runs with SYNCREADER_ERASE=1.
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { _android as android, type AndroidDevice } from 'playwright-core'
// @ts-ignore: the server is plain JavaScript
import { PASSWORD } from '../../../server/test/helpers.js'
import { fb2, pdf, toBytes } from '../books.ts'
import { setup, showsStartOf, startBrowser, stopBrowser, tools, until } from '../devices.ts'

const PKG = 'app.syncreader.reader'
const ADB = join(process.env.ANDROID_HOME!, 'platform-tools/adb')
const adb = (...args: string[]) => execFileSync(ADB, args, { encoding: 'utf8' }).trim()
const shell = (...args: string[]) => adb('shell', ...args)

let phone: AndroidDevice | undefined
before(async () => {
  assert.equal(process.env.SYNCREADER_ERASE, '1', 'set SYNCREADER_ERASE=1 to allow erasing the app on the phone')
  await startBrowser()
})
after(async () => { await phone?.close(); await stopBrowser() })

const isInFront = () => shell('dumpsys activity activities | grep -m1 topResumedActivity').includes(PKG)

async function launch() {
  shell('am', 'start', '-W', '-n', `${PKG}/.MainActivity`)
  const pid = Number(await until(() => shell(`pidof ${PKG} || true`), 'the app to start'))
  // A connection made before a restart keeps offering the old, dead app, so connect anew each time.
  await phone?.close()
  ;[phone] = await android.devices({ omitDriverInstall: true })
  const view = await until(() => phone!.webViews().find(w => w.pid() === pid), 'the app to accept a connection')
  const page = await Promise.race([view.page(), new Promise<never>((_, fail) => setTimeout(() => fail(new Error('Timed out connecting to the app')), 10_000).unref())])
  page.setDefaultTimeout(8000)
  await page.locator('#app > *').waitFor()
  const errors: string[] = []
  page.on('pageerror', e => errors.push(String(e)))
  const ratio = await page.evaluate(() => devicePixelRatio)
  /** Touches the real screen, at a share of its width and height. */
  const [width, height] = shell('wm size').match(/(\d+)x(\d+)/)!.slice(1).map(Number)
  const at = (x: number, y: number) => [String(Math.round(x * width)), String(Math.round(y * height))]
  return {
    ...tools(page, errors), ratio,
    tap: (x: number, y = 0.5) => shell('input', 'tap', ...at(x, y)),
    swipe: (from: number, to: number) => shell('input', 'swipe', ...at(from, 0.5), ...at(to, 0.5), '180'),
  }
}

test('the phone app reads, syncs with the PC, and survives Home, Back and a restart', async t => {
  const { server, device, placeOnServer } = await setup(t, ['http://tauri.localhost'])
  shell('pm', 'clear', PKG)
  adb('reverse', `tcp:${server.port}`, `tcp:${server.port}`)
  t.after(() => { shell('am', 'force-stop', PKG); shell('pm', 'clear', PKG); adb('reverse', '--remove', `tcp:${server.port}`) })

  let app = await launch()
  assert.ok(isInFront())
  await app.page.getByLabel('Username').fill('anna')
  await app.page.getByLabel('Password').fill(PASSWORD)
  assert.equal(await app.page.getByLabel('Name of this device').inputValue(), 'Phone')
  await app.page.getByLabel('Server address').fill(server.url.replace('/api', ''))
  await app.page.getByRole('button', { name: 'Log in' }).click()
  await app.page.getByText('Your library is empty').waitFor()
  t.diagnostic(`safe areas: ${await app.page.evaluate(() => {
    const e = document.createElement('div')
    e.style.cssText = 'padding:env(safe-area-inset-top) 0 env(safe-area-inset-bottom)'
    document.body.append(e)
    const { paddingTop, paddingBottom } = getComputedStyle(e)
    e.remove()
    return `${paddingTop} top, ${paddingBottom} bottom, screen ${innerWidth}x${innerHeight}`
  })}`)

  const pc = await device('PC')
  await pc.add('book.fb2', toBytes(fb2(), 'windows-1251'))
  await pc.openBook('Проверка')
  await pc.slide(0.42); await pc.press('ArrowRight')
  const onPc = await pc.where()
  await until(() => placeOnServer()?.device === 'PC', 'the PC to save')

  await app.comeBack()
  await app.openBook('Проверка')
  assert.ok(showsStartOf(onPc, await app.where()), 'the phone opens where the PC stopped')
  t.diagnostic(`hyphenates Russian by itself: ${await app.inBook(doc => {
    const p = doc.createElement('p')
    p.style.cssText = 'width:7em;position:absolute;visibility:hidden;hyphens:auto'
    p.lang = 'ru'; p.textContent = 'достопримечательность'
    doc.body.append(p)
    const lines = p.offsetHeight / parseFloat(doc.defaultView!.getComputedStyle(p).lineHeight)
    p.remove()
    return lines > 1.5
  })}`)

  const start = await app.where()
  app.tap(0.9); await app.settle()
  const tapped = await app.where()
  assert.ok(tapped.start >= start.end - 2 && tapped.start < start.end + 50, 'a tap turns one page')
  app.swipe(0.8, 0.2); await app.settle()
  const swiped = await app.where()
  assert.ok(swiped.start >= tapped.end - 2 && swiped.start < tapped.end + 50, 'a swipe turns one page')
  app.swipe(0.3, 0.9); await app.settle()
  assert.equal((await app.where()).start, tapped.start, 'a swipe the other way goes back')
  await until(() => placeOnServer()?.device === 'Phone', 'the phone to save')
  await pc.comeBack()
  await pc.toast('Moved to where you stopped on Phone').waitFor()
  await pc.settle()
  assert.ok(showsStartOf(tapped, await pc.where()), 'the PC follows the phone')

  const before = placeOnServer()!.locator
  await app.page.waitForTimeout(1500)
  app.tap(0.9)
  shell('input', 'keyevent', 'KEYCODE_HOME')
  await until(() => placeOnServer()!.locator !== before, 'the last page before Home', 4000)

  shell('am', 'start', '-W', '-n', `${PKG}/.MainActivity`)
  await until(() => shell('dumpsys window | grep -m1 mCurrentFocus').includes(PKG), 'the app to have focus')
  await app.page.waitForTimeout(700) // the system's own animation
  shell('input', 'keyevent', 'KEYCODE_BACK')
  await app.page.locator('.library').waitFor().catch(async e => {
    throw new Error(`Back did not close the book: in front ${isInFront()}, ${await app.page.evaluate(() => JSON.stringify([history.state, history.length, document.visibilityState]))}`, { cause: e })
  })
  assert.ok(isInFront(), 'Back closes the book, not the app')
  await app.add('doc.pdf', pdf(30))
  await app.openBook('doc')
  await app.page.getByLabel('Page 1', { exact: true }).waitFor()
  assert.deepEqual(app.errors, [])

  shell('am', 'force-stop', PKG)
  const last = placeOnServer()!
  app = await launch()
  await app.page.locator('.library').waitFor()
  await app.openBook('Проверка')
  assert.ok(Math.abs((await app.where()).fraction - last.fraction) < 0.03, 'it reopens at the same place')
})
