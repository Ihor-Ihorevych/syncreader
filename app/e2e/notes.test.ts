import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { epub, fb2, pdf, toBytes } from './books.ts'
import { setup, startBrowser, stopBrowser, until, type Device } from './devices.ts'

before(startBrowser)
after(stopBrowser)

const P = (n: number) => `Абзац номер ${n} рассказывает о саде. `.repeat(12)
const BOOK = toBytes(fb2({ body: Array.from({ length: 4 }, (_, c) => `<section><title><p>Глава ${c + 1}</p></title>${Array.from({ length: 12 }, (_, p) => `<p>${P(c * 12 + p)}</p>`).join('')}</section>`).join('') }), 'windows-1251')

/** Selects `length` letters of the paragraph with this number, as dragging over it would. */
const select = async (d: Device, n: number, length: number) => {
  await d.page.evaluate(([n, length]) => {
    const view = document.querySelector('foliate-view') as any
    const { doc } = view.renderer.getContents()[0]
    const p = [...doc.querySelectorAll('p')].find((p: any) => p.textContent.startsWith(`Абзац номер ${n} `)) as any
    doc.getSelection().setBaseAndExtent(p.firstChild, 0, p.firstChild, length)
  }, [n, length])
  await d.page.locator('.marker').waitFor()
}
const marks = (d: Device) => d.page.evaluate(() => {
  const shown = (document.querySelector('foliate-view') as any)?.renderer.getContents()[0]
  return [...shown?.overlayer?.element.querySelectorAll('[data-style]') ?? []].map((g: any) => g.dataset.style as string)
})
/** Taps on the first mark on the page. */
const tapMark = async (d: Device) => {
  const at = await d.page.evaluate(() => {
    const { overlayer } = (document.querySelector('foliate-view') as any).renderer.getContents()[0]
    const { left, top, width, height } = overlayer.element.querySelector('[data-style] rect').getBoundingClientRect()
    return { x: left + Math.min(width / 2, 60), y: top + Math.max(height / 2, 1) - (height < 5 ? 8 : 0) }
  })
  await d.page.mouse.click(at.x, at.y)
}
const dialog = (d: Device) => d.page.getByRole('dialog')
const panel = (d: Device) => d.page.locator('.panel')

test('text is marked with the mouse, commented, found in the list and deleted, on both devices', async t => {
  const { device } = await setup(t)
  const pc = await device('PC')
  await pc.add('book.fb2', BOOK)
  await pc.openBook('Проверка')
  // A real drag over the first lines.
  const box = await pc.page.evaluate(() => {
    const { doc } = (document.querySelector('foliate-view') as any).renderer.getContents()[0]
    const r = doc.querySelectorAll('p')[1].getBoundingClientRect(), f = doc.defaultView.frameElement.getBoundingClientRect()
    return { x: f.left + r.left, y: f.top + r.top }
  })
  await pc.page.mouse.move(box.x + 40, box.y + 12)
  await pc.page.mouse.down(); await pc.page.mouse.move(box.x + 300, box.y + 40, { steps: 5 }); await pc.page.mouse.up()
  await pc.page.getByRole('button', { name: 'Mark green' }).click()
  await pc.page.locator('.marker').waitFor({ state: 'detached' })
  await until(async () => (await marks(pc)).join() === 'mark', 'the mark')

  await select(pc, 3, 40)
  await pc.page.getByRole('button', { name: 'Comment' }).click()
  await dialog(pc).getByLabel('Comment').fill('Мой комментарий')
  await dialog(pc).getByRole('button', { name: 'Save' }).click()
  await until(async () => (await marks(pc)).length === 2, 'the second mark')

  const phone = await device('Phone')
  await phone.openBook('Проверка')
  await phone.openPanel('Notes')
  await panel(phone).getByText('Мой комментарий').waitFor()
  assert.equal(await panel(phone).locator('.note').count(), 2)
  await panel(phone).getByRole('button', { name: 'Edit' }).last().click()
  await dialog(phone).getByLabel('Comment').fill('Исправлено')
  await dialog(phone).getByRole('button', { name: 'Save' }).click()
  await panel(phone).getByText('Исправлено').waitFor()
  await pc.openPanel('Notes')
  await panel(pc).getByText('Исправлено').waitFor()

  await panel(pc).getByRole('button', { name: 'Edit' }).first().click()
  await dialog(pc).getByRole('button', { name: 'Delete' }).click()
  await until(async () => await panel(phone).locator('.note').count() === 1, 'the deletion on the phone')
  assert.equal((await marks(pc)).length, 1)
  assert.deepEqual([pc.errors, phone.errors], [[], []])
})

test('marks stay on their words with another font and after reopening, and do not turn pages', async t => {
  const { device } = await setup(t)
  const phone = await device('Phone')
  await phone.add('book.fb2', BOOK)
  await phone.openBook('Проверка')
  await phone.press('ArrowRight')
  const here = await phone.where()
  const n = await phone.page.evaluate(() => {
    const { range } = (document.querySelector('foliate-view') as any).lastLocation
    return Number(/номер (\d+)/.exec(range.toString())![1]) + 1
  })
  await select(phone, n, 30)
  // Tapping elsewhere puts the selection away, and no more than that.
  await phone.page.mouse.click(370, 400)
  await phone.page.locator('.marker').waitFor({ state: 'detached' })
  await phone.settle()
  assert.equal((await phone.where()).start, here.start)

  await select(phone, n, 30)
  await phone.page.getByRole('button', { name: 'Mark blue' }).click()
  await until(async () => (await marks(phone)).length === 1, 'the mark')
  // The same words again: another colour, not a second note.
  await select(phone, n, 30)
  await phone.page.getByRole('button', { name: 'Mark pink' }).click()
  await until(() => phone.page.evaluate(() => !!(document.querySelector('foliate-view') as any).renderer.getContents()[0].overlayer.element.querySelector('[data-style][fill="#d9528f"]')), 'the other colour')
  assert.equal((await marks(phone)).length, 1)
  await phone.openPanel('Appearance')
  await phone.page.getByLabel('Text size').fill('26')
  await phone.page.keyboard.press('Escape')
  await phone.back()
  await phone.openBook('Проверка')
  await phone.openPanel('Notes')
  await panel(phone).locator('.note-go').click()
  await phone.settle()
  const text = await phone.page.evaluate(() => {
    const { overlayer, doc } = (document.querySelector('foliate-view') as any).renderer.getContents()[0]
    const rect = overlayer.element.querySelector('[data-style] rect').getBoundingClientRect()
    const frame = doc.defaultView.frameElement.getBoundingClientRect()
    const at = doc.caretRangeFromPoint(rect.left - frame.left + 3, rect.top - frame.top + rect.height / 2)
    return { visible: rect.left >= 0 && rect.right <= innerWidth, text: at.startContainer.textContent.slice(at.startOffset, at.startOffset + 11) }
  })
  assert.deepEqual(text, { visible: true, text: 'Абзац номер' })
  const before = await phone.where()
  await tapMark(phone)
  await dialog(phone).getByText(`Абзац номер ${n}`).waitFor()
  await dialog(phone).getByRole('button', { name: 'Close' }).click()
  assert.equal((await phone.where()).start, before.start)
  assert.deepEqual(phone.errors, [])
})

test('one note is shared with a friend, who gets the book, no spoilers, and can reply', async t => {
  const { device } = await setup(t)
  const anna = await device('PC'), guest = await device('Phone', {}, 'guest')
  await anna.page.getByRole('button', { name: 'Friends' }).click()
  await dialog(anna).getByLabel('Nickname').fill('guest')
  await dialog(anna).getByRole('button', { name: 'Invite' }).click()
  await guest.page.getByRole('button', { name: 'Accept' }).click()
  await dialog(anna).getByRole('button', { name: 'Remove guest' }).waitFor()
  await dialog(anna).getByRole('button', { name: 'Close' }).click()

  await anna.add('book.fb2', BOOK)
  await anna.openBook('Проверка')
  await select(anna, 1, 30)
  await anna.page.getByRole('button', { name: 'Comment' }).click()
  await dialog(anna).getByLabel('Comment').fill('только для меня')
  await dialog(anna).getByRole('button', { name: 'Save' }).click()
  await anna.slide(0.8)
  const n = await anna.page.evaluate(() => Number(/номер (\d+)/.exec((document.querySelector('foliate-view') as any).lastLocation.range.toString())![1]) + 1)
  await select(anna, n, 30)
  await anna.page.getByRole('button', { name: 'Comment' }).click()
  await dialog(anna).getByLabel('Comment').fill('Убийца — садовник')
  await dialog(anna).getByRole('button', { name: 'Save' }).click()
  await until(async () => (await marks(anna)).length === 1, 'the mark')
  await tapMark(anna)
  await dialog(anna).getByRole('button', { name: 'Share with guest' }).click()
  await dialog(anna).getByRole('button', { name: 'Stop sharing with guest' }).waitFor()

  // The library says so without giving anything away.
  const notice = guest.page.locator('.notice', { hasText: 'note from anna' })
  await notice.waitFor()
  assert.doesNotMatch(await guest.page.locator('body').innerText(), /садовник/)
  await notice.getByRole('button', { name: 'Show' }).click()
  await guest.ready()
  await panel(guest).getByText(/anna left a note at \d+%/).waitFor()
  assert.doesNotMatch(await guest.page.locator('body').innerText(), /садовник|для меня/)
  await panel(guest).getByRole('button', { name: 'Show anyway' }).click()
  await panel(guest).getByText('Убийца — садовник').waitFor()
  await panel(guest).getByRole('button', { name: 'Reply' }).click()
  await dialog(guest).getByLabel('Your reply').fill('Не может быть')
  await dialog(guest).getByRole('button', { name: 'Send' }).click()
  await dialog(anna).getByText('Не может быть').waitFor()
  await dialog(guest).getByRole('button', { name: 'Close' }).click()
  await panel(guest).locator('.note-go').click()
  await until(async () => (await marks(guest)).join() === 'line', 'the underline')
  // Looking at a note is not reading.
  await guest.back()
  assert.equal(await guest.page.locator('.book-note').innerText(), 'From anna')

  await dialog(anna).getByRole('button', { name: 'Stop sharing with guest' }).click()
  await guest.openBook('Проверка')
  await guest.openPanel('Notes')
  await until(async () => await panel(guest).locator('.note').count() === 0, 'the note to go')
  assert.deepEqual([anna.errors, guest.errors], [[], []])
})

test('a PDF gets comments on its pages, and its text can be searched', async t => {
  const { device } = await setup(t)
  const pc = await device('PC')
  await pc.add('x.pdf', pdf(30))
  await pc.openBook('x')
  await pc.slide(0.5)
  await pc.openPanel('Notes')
  await panel(pc).getByRole('button', { name: 'Comment on this page' }).click()
  await dialog(pc).getByLabel('Comment').fill('Важно')
  await dialog(pc).getByRole('button', { name: 'Save' }).click()
  await panel(pc).getByText('Важно').waitFor()
  await panel(pc).getByText(/Page 1[56]/).first().waitFor()
  await pc.page.keyboard.press('Escape')
  await pc.openPanel('Contents')
  await panel(pc).getByLabel('Search in this book').fill('page 27')
  await panel(pc).locator('.hit').click()
  await pc.page.locator('.chapter', { hasText: 'Page 27 of 30' }).waitFor()
  assert.deepEqual(pc.errors, [])
})

test('search finds words in every chapter, shows them, and going there can be undone', async t => {
  const { device } = await setup(t)
  const phone = await device('Phone')
  await phone.add('book.fb2', BOOK)
  await phone.openBook('Проверка')
  await phone.openPanel('Contents')
  await panel(phone).getByLabel('Search in this book').fill('НОМЕР 40 расс')
  await until(async () => await panel(phone).locator('.hit').count() === 12, 'the matches')
  const start = await phone.where()
  await panel(phone).locator('.hit').first().click()
  await phone.settle()
  assert.match(await phone.page.evaluate(() => (document.querySelector('foliate-view') as any).lastLocation.range.toString()), /номер 40/)
  await until(async () => (await marks(phone)).join() === 'hit', 'the highlighted match')
  const covered = () => phone.page.evaluate(() => {
    const { left, top, width, height } = (document.querySelector('foliate-view') as any).renderer.getContents()[0].overlayer.element.querySelector('[data-style] rect').getBoundingClientRect()
    return !!document.elementFromPoint(left + width / 2, top + height / 2)?.closest('#toasts')
  })
  await phone.toast('Showing a match').waitFor()
  assert.equal(await covered(), false)
  // A tap on it does what it does anywhere else: turns the page, or shows or hides the bars.
  const state = async () => JSON.stringify([await phone.where(), await phone.page.locator('.reader.bars').count()])
  const before = await state()
  await tapMark(phone)
  await phone.settle()
  assert.notEqual(await state(), before)
  await phone.toast('Showing a match').getByRole('button', { name: 'Go back' }).click()
  await phone.settle()
  assert.deepEqual(await phone.where(), start)
  await phone.openPanel('Contents')
  await panel(phone).getByLabel('Search in this book').fill('нетакого')
  await panel(phone).getByText('Nothing found').waitFor()
})

test('notes can be saved as a text file', async t => {
  const { device } = await setup(t)
  const pc = await device('PC')
  await pc.add('x.epub', epub())
  await pc.openBook('Тестовий EPUB')
  await pc.page.evaluate(() => {
    const { doc } = (document.querySelector('foliate-view') as any).renderer.getContents()[0]
    doc.getSelection().selectAllChildren(doc.querySelector('p'))
  })
  await pc.page.getByRole('button', { name: 'Comment' }).click()
  await dialog(pc).getByLabel('Comment').fill('Думка')
  await dialog(pc).getByRole('button', { name: 'Save' }).click()
  await pc.openPanel('Notes')
  const [download] = await Promise.all([pc.page.waitForEvent('download'), panel(pc).getByRole('button', { name: 'Save as text file' }).click()])
  assert.equal(download.suggestedFilename(), 'Тестовий EPUB - notes.txt')
  const text = readFileSync(await download.path(), 'utf8')
  assert.match(text, /Тестовий EPUB/); assert.match(text, /Думка/)
})

test('friends see each other\'s progress once both turn it on', async t => {
  const { device, placeOnServer } = await setup(t)
  const anna = await device('PC'), guest = await device('PC', {}, 'guest')
  const friends = async (d: Device) => d.page.getByRole('button', { name: 'Friends' }).click()
  await friends(anna)
  await dialog(anna).getByLabel('Nickname').fill('guest')
  await dialog(anna).getByRole('button', { name: 'Invite' }).click()
  await guest.page.getByRole('button', { name: 'Accept' }).click()
  await anna.page.getByRole('button', { name: 'Remove guest' }).waitFor()
  await dialog(anna).getByLabel(/how far/).check()
  await dialog(anna).getByRole('button', { name: 'Close' }).click()
  for (const d of [anna, guest]) { await d.add('book.fb2', BOOK); await d.book('Проверка').waitFor() }
  await guest.openBook('Проверка'); await guest.slide(0.5); await guest.back()
  assert.equal(await anna.page.getByText(/guest is at/).count(), 0)
  await friends(guest)
  await dialog(guest).getByLabel(/how far/).check()
  await until(async () => { await anna.comeBack(); return anna.page.getByText(`guest is at ${Math.round(placeOnServer()!.fraction * 100)}%`).first().isVisible() }, 'the progress')
  await friends(anna)
  await dialog(anna).getByLabel(/how far/).uncheck()
  await until(async () => await anna.page.getByText(/guest is at/).count() === 0, 'it to go')
})
