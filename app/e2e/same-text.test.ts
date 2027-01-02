import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { fb2, toBytes } from './books.ts'
import { setup, startBrowser, stopBrowser, until, type Device } from './devices.ts'

before(startBrowser)
after(stopBrowser)

const P = (n: number) => `Абзац номер ${n} рассказывает о саде и реке. `.repeat(12)
const BOOK = toBytes(fb2({ body: Array.from({ length: 4 }, (_, c) => `<section><title><p>Глава ${c + 1}</p></title>${Array.from({ length: 16 }, (_, p) => `<p>${P(c * 16 + p)}</p>`).join('')}</section>`).join('') }), 'windows-1251')

/** The text beside the line, as offsets in the chapter, and how the line sits on the screen. */
const line = (d: Device) => d.page.evaluate(() => {
  const { doc, overlayer } = (document.querySelector('foliate-view') as any).renderer.getContents()[0] ?? {}
  if (!overlayer) return null // the chapter is still loading
  const bars = [...overlayer.element.querySelectorAll('[data-same] rect')].map((r: any) => r.getBoundingClientRect() as DOMRect)
  if (!bars.length) return null
  const frame = doc.defaultView.frameElement.getBoundingClientRect(), range = doc.createRange()
  const walker = doc.createTreeWalker(doc.body, 4)
  const style = getComputedStyle(doc.documentElement), columnWidth = style.columnWidth === 'auto' ? Infinity : parseFloat(style.columnWidth) + parseFloat(style.columnGap) / 2
  let at = 0, start = -1, end = -1, gap = Infinity
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let i = 0; i < node.length; i++) if (/\S/.test(node.data[i])) {
      range.setStart(node, i); range.setEnd(node, i + 1)
      const r = range.getBoundingClientRect(), x = frame.left + r.left, y = frame.top + (r.top + r.bottom) / 2
      // The line to the left of this letter, in the same column.
      const bar = bars.filter(b => b.left <= x).sort((a, b) => b.left - a.left)[0]
      if (!bar || x - bar.left > columnWidth || y < bar.top || y > bar.bottom) continue
      if (start < 0) start = at + i
      end = at + i + 1
      gap = Math.min(gap, x - bar.right)
    }
    at += node.length
  }
  return { start, end, gap, lefts: bars.map(b => b.left).filter(x => x > -20 && x < innerWidth) }
})
/** Off by less than one line of text, because the line starts and ends with whole lines. */
const beside = (shown: { start: number; end: number } | null, text: { start: number; end: number }) =>
  !!shown && Math.abs(shown.start - text.start) < 80 && Math.abs(shown.end - text.end) < 80
const same = async (d: Device, text: { start: number; end: number }) => {
  const shown = await line(d)
  assert.ok(beside(shown, text), `beside ${JSON.stringify(shown)}, not ${JSON.stringify(text)}`)
  return shown!
}
/** Whether a message is on top of the first words beside the line. */
const startCovered = (d: Device) => d.page.evaluate(() => {
  const { overlayer } = (document.querySelector('foliate-view') as any).renderer.getContents()[0]
  const r = overlayer.element.querySelector('[data-same] rect').getBoundingClientRect()
  return [60, 120, 200].some(x => !!document.elementFromPoint(r.left + x, r.top + 12)?.closest('#toasts'))
})

test('the phone shows which text was on the PC, over as many pages as it takes', async t => {
  const { device, placeOnServer } = await setup(t)
  const pc = await device('PC'), phone = await device('Phone')
  await pc.add('book.fb2', BOOK)
  await pc.openBook('Проверка')
  await pc.slide(0.3); await pc.press('ArrowRight')
  const left = await pc.where()
  assert.equal(await line(pc), null)
  await until(() => placeOnServer()?.device === 'PC', 'the place to reach the server')
  await phone.comeBack()
  for (let i = 0; i < 2; i++) { // closing the book without reading on keeps the line
    await phone.openBook('Проверка')
    await same(phone, left)
    if (!i) await phone.back()
  }
  let pages = 1
  for (;; pages++) {
    await phone.press('ArrowRight')
    const now = await phone.where()
    if (now.chapter !== left.chapter || now.start >= left.end) break
    await same(phone, left)
  }
  assert.ok(pages >= 2, `${pages} pages`)
  assert.equal(await line(phone), null)
  await phone.press('ArrowLeft')
  assert.equal(await line(phone), null)
  assert.deepEqual([...pc.errors, ...phone.errors], [])
})

test('an open book follows with the line, clear of the message, until going back', async t => {
  const { device } = await setup(t)
  const pc = await device('PC'), phone = await device('Phone')
  await pc.add('book.fb2', BOOK)
  await pc.openBook('Проверка')
  await pc.slide(0.3); await pc.press('ArrowRight')
  await phone.page.getByText(/^You stopped at \d+% on PC/).waitFor()
  await phone.openBook('Проверка')
  for (let i = 0; i < 4; i++) {
    await phone.press('ArrowRight')
    const now = await phone.where()
    await until(async () => beside(await line(pc), now), 'the line on the PC', 4000)
    await pc.toast('Moved to where you stopped on Phone').waitFor()
    await pc.settle()
    assert.equal(await startCovered(pc), false)
  }
  await pc.toast('Moved').getByRole('button', { name: 'Go back' }).click()
  await pc.settle()
  assert.equal(await line(pc), null)
  // The phone follows back.
  const back = await pc.where()
  await until(async () => beside(await line(phone), back), 'the line on the phone', 4000)
  await phone.settle()
  assert.equal(await startCovered(phone), false)
  // Its own place needs no line.
  await pc.back()
  await pc.openBook('Проверка')
  assert.equal(await line(pc), null)
  assert.deepEqual([...pc.errors, ...phone.errors], [])
})

test('messages never cover the first words, wherever they are on the phone', async t => {
  const { device } = await setup(t)
  const pc = await device('PC'), phone = await device('Phone')
  await pc.add('book.fb2', BOOK)
  await pc.openBook('Проверка')
  await phone.openBook('Проверка')
  for (let i = 0; i < 7; i++) {
    await pc.press('ArrowRight')
    const now = await pc.where()
    await until(async () => beside(await line(phone), now), 'the line on the phone', 4000)
    await phone.settle()
    assert.equal(await startCovered(phone), false, `page ${i + 1}`)
  }
})

test('the line stays on its words with another look, and never touches them', async t => {
  const { device, placeOnServer } = await setup(t)
  const pc = await device('PC'), phone = await device('Phone')
  await pc.add('book.fb2', BOOK)
  await phone.openBook('Проверка')
  await phone.slide(0.4); await phone.press('ArrowRight')
  const left = await phone.where()
  await until(() => placeOnServer()?.device === 'Phone', 'the place to reach the server')
  await pc.comeBack()
  await pc.openBook('Проверка')
  await same(pc, left)
  await pc.openPanel('Appearance')
  const look = async (change: () => Promise<unknown>) => {
    await change()
    await pc.settle()
    const { gap, lefts } = await same(pc, left)
    assert.ok(gap >= 2 && gap < 40, `${gap} px from the text`)
    assert.ok(lefts.length && lefts.every(x => x >= 0))
  }
  await look(() => pc.page.getByLabel('Text size').fill('26'))
  await look(() => pc.page.getByLabel('Margins').fill('0'))
  await look(() => pc.page.getByText('Scrolling').click())
  await look(() => pc.page.setViewportSize({ width: 390, height: 800 }))
  await look(() => pc.page.getByText('Turning pages').click())
  assert.deepEqual(pc.errors, [])
})

test('notes in that text still open, and pages still turn', async t => {
  const { device, placeOnServer } = await setup(t)
  const pc = await device('PC'), phone = await device('Phone')
  await pc.add('book.fb2', BOOK)
  await pc.openBook('Проверка')
  await pc.page.evaluate(() => {
    const { doc } = (document.querySelector('foliate-view') as any).renderer.getContents()[0], text = ([...doc.querySelectorAll('p')].find((p: any) => p.textContent.startsWith('Абзац номер 0 ')) as any).firstChild
    doc.getSelection().setBaseAndExtent(text, 0, text, 40)
  })
  await pc.page.getByRole('button', { name: 'Mark green' }).click()
  await pc.press('ArrowRight'); await pc.press('ArrowLeft')
  await until(() => placeOnServer()?.device === 'PC', 'the place to reach the server')
  await phone.comeBack()
  await phone.openBook('Проверка')
  await until(async () => await line(phone), 'the line')
  const at = await phone.page.evaluate(() => {
    const r = (document.querySelector('foliate-view') as any).renderer.getContents()[0].overlayer.element.querySelector('[data-style] rect').getBoundingClientRect()
    return { x: r.left + 40, y: r.top + r.height / 2 }
  })
  await phone.page.mouse.click(at.x, at.y)
  await phone.page.getByRole('dialog').getByRole('button', { name: 'Close' }).click()
  const before = await phone.where()
  await phone.page.mouse.click(360, 560)
  await phone.settle()
  assert.ok((await phone.where()).start > before.start)
  assert.deepEqual(phone.errors, [])
})

test('"Go there" shows the line too', async t => {
  const { device, placeOnServer } = await setup(t)
  const pc = await device('PC'), phone = await device('Phone')
  await pc.add('book.fb2', BOOK)
  await phone.openBook('Проверка')
  await pc.openBook('Проверка')
  // The phone reads on without internet. Then the PC does, a little later.
  await phone.cutOff(true)
  await phone.slide(0.6); await phone.press('ArrowRight')
  await pc.slide(0.2); await pc.press('ArrowRight')
  const left = await pc.where()
  await until(() => placeOnServer()?.device === 'PC', 'the place to reach the server')
  await phone.press('ArrowRight') // the phone is the latest
  await phone.cutOff(false)
  await phone.comeBack()
  await phone.toast(/PC was at/).getByRole('button', { name: 'Go there' }).click()
  await phone.settle()
  await same(phone, left)
})
