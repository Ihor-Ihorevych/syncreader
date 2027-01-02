import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { fb2, pdf, toBytes } from './books.ts'
import { setup, startBrowser, stopBrowser, until, type Device } from './devices.ts'

before(startBrowser)
after(stopBrowser)

const BOOK = toBytes(fb2(), 'windows-1251')
const ribbon = (d: Device) => d.page.getByRole('button', { name: 'Bookmark this page' })
const marked = async (d: Device) => await ribbon(d).getAttribute('aria-pressed') === 'true'
const panel = (d: Device) => d.page.locator('.panel')
/** A tap in the very corner, as a thumb would. */
const tapCorner = async (d: Device) => {
  const { width } = d.page.viewportSize()!
  if (width < 500) await d.page.touchscreen.tap(width - 20, 20)
  else await d.page.mouse.click(width - 24, 20)
}

test('a tap in the corner marks the page, and the other device shows it on the page with the same words', async t => {
  const { device, server } = await setup(t)
  const pc = await device('PC'), phone = await device('Phone')
  await phone.add('book.fb2', BOOK)
  await phone.openBook('Проверка')
  await phone.slide(0.37)
  await phone.press('ArrowRight')
  const start = await phone.where()
  const words = await phone.page.evaluate(() => (document.querySelector('foliate-view') as any).lastLocation.range.toString().trim().slice(0, 20) as string)
  assert.equal(await marked(phone), false)
  await tapCorner(phone)
  await until(() => marked(phone), 'the ribbon')
  assert.deepEqual(await phone.where(), start, 'the page was turned')
  await phone.press('ArrowRight')
  assert.equal(await marked(phone), false)
  await phone.press('ArrowLeft')
  assert.equal(await marked(phone), true)

  await until(() => pc.book('Проверка').count(), 'the book on the PC')
  await pc.openBook('Проверка')
  await until(() => marked(pc), 'the ribbon on the PC')
  const here = await pc.where()
  assert.ok(here.chapter === start.chapter && here.start <= start.start && start.start < here.end)
  await pc.press('ArrowRight')
  assert.equal(await marked(pc), false)
  await pc.press('ArrowRight', 3)
  await pc.openPanel('Notes')
  const item = panel(pc).locator('.note')
  assert.equal(await item.count(), 1)
  assert.ok((await item.locator('.note-go').textContent())!.startsWith(words), words)
  assert.equal(await item.getByText('Edit').count(), 0)
  await item.locator('.note-go').click(); await pc.settle()
  assert.equal(await marked(pc), true)
  await pc.toast('Showing a bookmark').waitFor()

  // No words are coloured, here or in versions that do not know bookmarks.
  assert.equal(await pc.page.evaluate(() => (document.querySelector('foliate-view') as any).renderer.getContents()[0].overlayer.element.querySelectorAll('[data-style]').length), 0)
  assert.equal(server.db.prepare('SELECT quote FROM notes').get().quote, '')

  // The phone may have followed the PC to another page, so its list tells.
  await phone.openPanel('Notes')
  const onPhone = panel(phone).locator('.note')
  assert.equal(await onPhone.count(), 1)
  await tapCorner(pc)
  await until(async () => !await marked(pc), 'its removal')
  await until(async () => await onPhone.count() === 0, 'its removal on the phone')
  await pc.toast('Bookmark removed').getByRole('button', { name: 'Undo' }).click()
  await until(async () => await onPhone.count() === 1, 'the undo on the phone')
  await onPhone.locator('.note-go').evaluate((e: HTMLElement) => e.click()); await phone.settle() // a message may lie over it
  assert.equal(await marked(phone), true)
  assert.equal((await phone.where()).start, start.start)
  assert.deepEqual([pc.errors, phone.errors], [[], []])
})

test('the B key marks a page, arrow keys still turn pages after a click, and it works offline', async t => {
  const { device, server } = await setup(t)
  const pc = await device('PC')
  await pc.add('book.fb2', BOOK)
  await pc.openBook('Проверка')
  await pc.cutOff(true)
  await pc.press('ArrowRight', 2)
  await tapCorner(pc)
  await until(() => marked(pc), 'the ribbon')
  const { start } = await pc.where()
  await pc.press('ArrowRight')
  assert.notEqual((await pc.where()).start, start)
  await pc.page.keyboard.press('b')
  await until(() => marked(pc), 'the second ribbon')
  await pc.openPanel('Notes')
  assert.equal(await panel(pc).locator('.note').count(), 2)
  await panel(pc).getByRole('button', { name: 'Remove' }).first().click()
  await until(async () => await panel(pc).locator('.note').count() === 1, 'one left')
  await pc.cutOff(false); await pc.comeBack()
  await until(() => server.db.prepare("SELECT count(*) n FROM notes WHERE color = 'bookmark' AND NOT deleted").get().n === 1, 'the bookmark on the server')
  assert.deepEqual(pc.errors, [])
})

test('a double tap leaves one bookmark, not two', async t => {
  const { device } = await setup(t)
  const pc = await device('PC')
  await pc.add('book.fb2', BOOK)
  await pc.openBook('Проверка')
  await ribbon(pc).evaluate((e: HTMLElement) => { e.click(); e.click() })
  await until(() => marked(pc), 'the ribbon')
  await pc.openPanel('Notes')
  assert.equal(await panel(pc).locator('.note').count(), 1)
})

test('pages of a PDF are bookmarked by number, beside notes', async t => {
  const { device } = await setup(t)
  const pc = await device('PC')
  await pc.add('pages.pdf', pdf(30))
  await pc.openBook('pages')
  await pc.press('ArrowRight', 4)
  await tapCorner(pc)
  await until(() => marked(pc), 'the ribbon')
  assert.equal(await pc.page.locator('.on-page').isVisible(), false, 'counted as a note')
  await pc.press('ArrowRight', 2)
  assert.equal(await marked(pc), false)
  await pc.openPanel('Notes')
  await panel(pc).getByRole('button', { name: 'Page 5' }).click()
  await until(() => marked(pc), 'page 5')
  assert.deepEqual(pc.errors, [])
})

test('the ribbon and the buttons fit on a phone, also with larger text', async t => {
  const { device } = await setup(t)
  const phone = await device('Phone')
  await phone.add('book.fb2', BOOK)
  await phone.openBook('Проверка')
  for (const [width, size] of [[390, 100], [390, 115], [360, 100], [360, 115], [320, 100]]) {
    await phone.page.setViewportSize({ width, height: 800 })
    await phone.page.addStyleTag({ content: `html { font-size: ${size}% }` })
    const boxes = await phone.page.locator('.reader-top button, .ribbon-corner').evaluateAll(all => all.map(b => { const { left, right } = b.getBoundingClientRect(); return [left, right, b.textContent] as const }))
    for (const [i, [left, right, text]] of boxes.entries()) {
      assert.ok(left >= 0 && right <= width, `${width} ${size}%: ${text} ${left} ${right}`)
      if (i) assert.ok(left >= boxes[i - 1][1] - 1, `${width} ${size}%: ${text} covers ${boxes[i - 1][2]}`)
    }
  }
})
