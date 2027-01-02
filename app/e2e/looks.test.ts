import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { fb2, pdf, toBytes } from './books.ts'
import { setup, showsStartOf, startBrowser, stopBrowser } from './devices.ts'

before(startBrowser)
after(stopBrowser)

const look = (doc: Document) => {
  const win = doc.defaultView!, p = win.getComputedStyle(doc.querySelector('p')!)
  return {
    bg: win.getComputedStyle(doc.documentElement).backgroundColor, color: p.color, size: p.fontSize,
    font: p.fontFamily.split(',')[0], loaded: [...doc.fonts].filter(f => f.status === 'loaded').map(f => f.family.replaceAll('"', '')),
  }
}

test('colours, font and size change at once, keep the place, and are remembered', async t => {
  const { device } = await setup(t)
  const pc = await device('PC')
  await pc.add('book.fb2', toBytes(fb2(), 'windows-1251'))
  await pc.openBook('Проверка')
  await pc.slide(0.5)
  const left = await pc.where()
  await pc.openPanel('Appearance')
  await pc.page.getByText('Your own').click()
  await pc.page.getByLabel('Background').fill('#102030')
  await pc.page.getByLabel('Text', { exact: true }).fill('#ddeeff')
  await pc.page.getByLabel('Font').selectOption('PT Serif')
  await pc.page.getByLabel('Text size').fill('27')
  await pc.settle()
  const expected = { bg: 'rgb(16, 32, 48)', color: 'rgb(221, 238, 255)', size: '27px', font: '"PT Serif"' }
  const { loaded, ...now } = await pc.inBook(look)
  assert.deepEqual(now, expected)
  assert.ok(loaded.includes('PT Serif'), `loaded: ${loaded}`)
  assert.ok(showsStartOf(left, await pc.where()))
  await pc.page.reload(); await pc.ready()
  const { loaded: _, ...later } = await pc.inBook(look)
  assert.deepEqual(later, expected)
  assert.deepEqual(pc.errors, [])
})

test('taps on the sides turn pages and a tap in the middle shows the bars', async t => {
  const { device } = await setup(t)
  const phone = await device('Phone')
  await phone.add('book.fb2', toBytes(fb2(), 'windows-1251'))
  await phone.openBook('Проверка')
  await phone.slide(0.4)
  const start = await phone.where()
  await phone.page.touchscreen.tap(360, 400); await phone.settle()
  const next = await phone.where()
  assert.ok(next.start >= start.end - 2 && next.start < start.end + 50, 'one page forward, nothing skipped')
  await phone.page.touchscreen.tap(30, 400); await phone.settle()
  assert.equal((await phone.where()).start, start.start)
  const bar = phone.page.getByRole('button', { name: 'Library' })
  const shown = await bar.isVisible()
  await phone.page.touchscreen.tap(195, 400)
  await bar.waitFor({ state: shown ? 'hidden' : 'visible' })
})

test('tapping through chapter ends never skips a chapter', async t => {
  const { device } = await setup(t)
  const phone = await device('Phone')
  const body = Array.from({ length: 6 }, (_, i) => `<section><title><p>${i}</p></title><p>Коротко.</p></section>`).join('')
  await phone.add('short.fb2', fb2({ body, encoding: 'utf-8' }))
  await phone.openBook('Проверка')
  const seen = [(await phone.where()).chapter]
  for (let i = 0; i < 5; i++) { await phone.page.touchscreen.tap(360, 400); await phone.settle(); seen.push((await phone.where()).chapter) }
  for (let i = 0; i < 2; i++) { await phone.page.touchscreen.tap(30, 400); await phone.settle(); seen.push((await phone.where()).chapter) }
  assert.deepEqual(seen, [0, 1, 2, 3, 4, 5, 4, 3])
})

test('the wheel turns one page per flick', async t => {
  const { device } = await setup(t)
  const pc = await device('PC')
  await pc.add('book.fb2', toBytes(fb2(), 'windows-1251'))
  await pc.openBook('Проверка')
  await pc.slide(0.4)
  const start = await pc.where()
  await pc.page.mouse.move(600, 400)
  for (let i = 0; i < 6; i++) await pc.page.mouse.wheel(0, 40)
  await pc.settle()
  const next = await pc.where()
  assert.ok(next.start >= start.end - 2 && next.start < start.end + 50)
})

test('a full-width PDF page scrolls before it turns', async t => {
  const { device } = await setup(t)
  const pc = await device('PC', { pageZoom: 'width' })
  await pc.add('doc.pdf', pdf(5))
  await pc.openBook('doc')
  const scroll = () => pc.page.locator('.page-view').evaluate(e => e.scrollTop)
  await pc.page.keyboard.press('ArrowRight')
  assert.ok(await scroll() > 300)
  for (let i = 0; i < 4 && !await pc.page.getByLabel('Page 2', { exact: true }).isVisible(); i++) { await pc.page.keyboard.press('ArrowRight'); await pc.page.waitForTimeout(300) }
  await pc.page.getByLabel('Page 2', { exact: true }).waitFor()
  assert.equal(await scroll(), 0)
})

test('the layout can change while a chapter is still loading', async t => {
  const { device } = await setup(t)
  const pc = await device('PC')
  await pc.add('book.fb2', toBytes(fb2(), 'windows-1251'))
  await pc.book('Проверка').waitFor()
  // For a moment the chapter has no body. Messages come between any two steps of loading, so they catch it.
  await pc.page.evaluate(() => {
    const w = window as any, { port1, port2 } = new MessageChannel()
    w.caught = 0
    port1.onmessage = () => {
      port2.postMessage(0)
      const renderer = (document.querySelector('foliate-view') as any)?.renderer
      const doc = renderer?.getContents?.()[0]?.doc
      if (doc && !doc.body) renderer.setAttribute('max-inline-size', `${700 + w.caught++ % 2}px`)
    }
    port2.postMessage(0)
  })
  const caught = () => pc.page.evaluate(() => (window as any).caught as number)
  for (let i = 0; i < 10 && await caught() < 2; i++) { await pc.openBook('Проверка'); await pc.back() }
  assert.ok(await caught() >= 2, 'the moment was never caught')
  assert.deepEqual(pc.errors, [])
})

test('the menu of a book stays on the screen, wherever the book is', async t => {
  const { device } = await setup(t)
  const phone = await device('Phone')
  await phone.page.addStyleTag({ content: 'html { font-size: 130% }' }) // as with Android's larger text
  for (const title of ['Перша', 'Друга', 'Третя']) await phone.add(`${title}.fb2`, fb2({ title, encoding: 'utf-8' }))
  for (const height of [620, 700, 800]) {
    await phone.page.setViewportSize({ width: 390, height })
    for (const more of await phone.page.locator('.more').all()) {
      await more.click()
      const items = phone.page.locator('.menu:popover-open button')
      assert.ok(await items.count() >= 2)
      for (const item of await items.all()) {
        const box = (await item.boundingBox())!
        assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 390 && box.y + box.height <= height, `${await item.textContent()} at ${JSON.stringify(box)} of ${height}`)
      }
      await phone.page.keyboard.press('Escape')
    }
  }
})

test('Back closes what is open over the book first, then the book', async t => {
  const { device } = await setup(t)
  const phone = await device('Phone')
  await phone.add('a.fb2', toBytes(fb2(), 'windows-1251'))
  await phone.add('b.fb2', fb2({ title: 'Другая', encoding: 'utf-8' }))
  await phone.openBook('Проверка')
  const panel = phone.page.locator('.panel'), reader = phone.page.locator('.reader'), library = phone.page.locator('.library')
  const goBack = () => phone.page.evaluate(() => history.back())

  await phone.openPanel('Notes')
  await goBack(); await panel.waitFor({ state: 'detached' })
  await phone.page.waitForTimeout(200)
  assert.equal(await reader.count(), 1)
  await goBack(); await library.waitFor()

  // Closed by hand, or changed for another: still one step each.
  await phone.openBook('Проверка')
  await phone.openPanel('Contents')
  await panel.getByRole('button', { name: 'Done' }).click(); await panel.waitFor({ state: 'detached' })
  await phone.page.waitForTimeout(200)
  await phone.openPanel('Appearance')
  await goBack(); await panel.waitFor({ state: 'detached' })
  await goBack(); await library.waitFor()

  // The button goes all the way, and nothing is left behind.
  await phone.openBook('Проверка')
  await phone.openPanel('Notes')
  await phone.page.getByRole('button', { name: 'Library' }).evaluate((e: HTMLElement) => e.click()); await library.waitFor()
  await phone.openBook('Другая')
  await goBack(); await library.waitFor()

  // Started again with something open.
  await phone.openBook('Проверка')
  await phone.openPanel('Notes')
  await phone.page.reload(); await reader.waitFor(); await phone.page.waitForTimeout(300)
  await goBack(); await library.waitFor()
  assert.deepEqual(phone.errors, [])
})
