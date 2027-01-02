// Runs the built SyncReader.exe itself. Needs `npx tauri build --no-bundle` first.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
// @ts-ignore: the server is plain JavaScript
import { startServer, tempDir, PASSWORD } from '../../../server/test/helpers.js'
import { epub, fb2, pdf, toBytes } from '../books.ts'
import { tools, until } from '../devices.ts'

const EXE = join(import.meta.dirname, '../../src-tauri/target/release/syncreader.exe')

test('the Windows app reads, syncs, and remembers after a restart', async t => {
  const server = await startServer(t, { now: undefined })
  let app: ReturnType<typeof spawn> | undefined
  const profile: string = tempDir(t, async () => {
    await stop()
    // Its browser processes take a moment longer to let go of their files.
    await until(() => { try { rmSync(profile, { recursive: true, force: true }); return true } catch { return false } }, 'the app to close', 15_000)
  })
  const stop = async () => { if (app && app.exitCode === null && app.kill()) await once(app, 'exit') }
  // Run as administrator, WebView2 ignores the variables below. GitHub does that, so there the port is set for the whole machine.
  const port = Number(process.env.APP_DEBUG_PORT) || 20_000 + Math.floor(Math.random() * 20_000)

  const run = (files: string[], cwd?: string) => spawn(EXE, files, { cwd, env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}` } })
  async function start(...files: string[]) {
    app = run(files)
    const browser = await until(() => chromium.connectOverCDP(`http://127.0.0.1:${port}`).catch(() => null), 'the app to start', 40_000)
    const page = await until(() => browser.contexts()[0]?.pages().find(p => p.url().includes('tauri')), 'the window')
    page.setDefaultTimeout(8000)
    const errors: string[] = []
    page.on('pageerror', e => errors.push(String(e)))
    page.on('console', m => { if (m.type() === 'error' && !/tracker/.test(m.text())) errors.push(m.text()) })
    return tools(page, errors)
  }

  let pc = await start()
  await pc.page.getByLabel('Username').fill('anna')
  await pc.page.getByLabel('Password').fill(PASSWORD)
  await pc.page.getByLabel('Server address').fill(server.url.replace('/api', ''))
  await pc.page.getByRole('button', { name: 'Log in' }).click()
  await pc.page.getByText('Your library is empty').waitFor()
  await pc.add('book.fb2', toBytes(fb2(), 'windows-1251'))
  await pc.book('Проверка').waitFor()
  await pc.add('doc.pdf', pdf(30))
  await pc.openBook('doc')
  await pc.page.getByLabel('Page 1', { exact: true }).waitFor()
  await pc.back()
  await pc.openBook('Проверка')
  await pc.slide(0.5); await pc.press('ArrowRight')
  const left = await pc.where()
  assert.match(await pc.inBook(doc => [...doc.fonts].filter(f => f.status === 'loaded').map(f => f.family).join()), /Literata/)
  const styled = await pc.inBook(doc => doc.defaultView!.getComputedStyle(doc.querySelector('p')!).fontSize)
  assert.equal(styled, '19px')
  t.diagnostic(`hyphenates Russian by itself: ${await pc.inBook(doc => {
    const p = doc.createElement('p')
    p.style.cssText = 'width:7em;position:absolute;visibility:hidden;hyphens:auto'
    p.lang = 'ru'; p.textContent = 'достопримечательность'
    doc.body.append(p)
    const lines = p.offsetHeight / parseFloat(doc.defaultView!.getComputedStyle(p).lineHeight)
    p.remove()
    return lines > 1.5
  })}`)
  await until(() => server.db.prepare('SELECT 1 FROM positions').get(), 'the place to reach the server')
  await pc.page.evaluate(() => {
    const { range } = (document.querySelector('foliate-view') as any).lastLocation, doc = range.startContainer.ownerDocument
    const p = [...doc.querySelectorAll('p')].find((p: any) => range.comparePoint(p.firstChild, 0) === 0) as any
    doc.getSelection().setBaseAndExtent(p.firstChild, 0, p.firstChild, 20)
  })
  await pc.page.getByRole('button', { name: 'Comment' }).click()
  await pc.page.getByLabel('Comment').fill('Из приложения')
  await pc.page.getByRole('button', { name: 'Save' }).click()
  await until(() => server.db.prepare("SELECT 1 FROM notes WHERE text = 'Из приложения'").get(), 'the note to reach the server')
  await pc.openPanel('Notes')
  const [saved] = await Promise.all([pc.page.waitForEvent('download'), pc.page.getByRole('button', { name: 'Save as text file' }).click()])
  assert.match(saved.suggestedFilename(), /notes\.txt$/)
  await saved.cancel()
  await pc.page.getByRole('button', { name: 'Done' }).click()
  await pc.back()
  const outside: string[] = []
  pc.page.on('response', r => { if (r.url().includes('tracker')) outside.push(r.url()) })
  await pc.add('x.epub', epub())
  await pc.openBook('Тестовий EPUB')
  assert.equal(await pc.page.evaluate(() => (window as any).hacked), undefined)
  assert.deepEqual(outside, [])
  const scripts = pc.errors.filter(e => !/Content Security Policy|violates/i.test(e))
  assert.deepEqual(scripts, [])

  await stop()
  pc = await start()
  await pc.page.locator('.library').waitFor()
  await pc.openBook('Проверка')
  const again = await pc.where()
  assert.ok(again.chapter === left.chapter && again.start <= left.start && left.start < again.end)

  // Files opened with the app: first one starts it, then others go to the window that is there.
  await stop()
  const folder = tempDir(t)
  const first = join(folder, 'Первая книга.fb2'), big = join(folder, 'big.txt')
  writeFileSync(first, toBytes(fb2({ title: 'Открытая' }), 'windows-1251'))
  writeFileSync(big, Array.from({ length: 200 }, (_, i) => `Глава ${i + 1}\n${`${'Большая книга. '.repeat(20)}\n`.repeat(100)}`).join('')) // more than one part
  pc = await start(first)
  await pc.page.locator('.reader-title', { hasText: 'Открытая' }).waitFor()
  await pc.ready()
  const second = run(['big.txt'], folder)
  const [code] = await once(second, 'exit')
  assert.equal(code, 0)
  await pc.page.locator('.reader-title', { hasText: 'big' }).waitFor()
  await pc.ready()
  assert.match(await pc.inBook(doc => doc.body.textContent!.slice(0, 40)), /Глава 1\s*Большая книга/)
  await pc.back()
  await pc.book('Открытая').waitFor()
  assert.deepEqual(pc.errors, [])
})
