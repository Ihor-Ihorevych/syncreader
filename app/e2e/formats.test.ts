import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { zipSync } from 'fflate'
import { comic, epub, fb2, mobi, pdf, png, toBytes, words } from './books.ts'
import { setup, startBrowser, stopBrowser, until } from './devices.ts'

before(startBrowser)
after(stopBrowser)

test('FB2 opens plain, zipped and damaged', async t => {
  const pc = await (await setup(t)).device('PC')
  const plain = toBytes(fb2({ title: 'Простая', body: '<section><p>Обычный текст</p></section>' }), 'windows-1251')
  await pc.add('a.fb2', plain)
  await pc.openBook('Простая')
  assert.match(await pc.inBook(doc => doc.body.textContent!), /Обычный текст/)
  await pc.back()
  await pc.add('b.fb2.zip', Buffer.from(zipSync({ 'b.fb2': toBytes(fb2({ title: 'Сжатая' }), 'windows-1251') })))
  await pc.openBook('Сжатая')
  await pc.back()
  await pc.add('c.fb2', fb2({ title: 'Сломанная', encoding: 'utf-8', body: '<section><p>Рок & ролл&nbsp;жив, 1 < 2</p></section>' }).replace(/ xmlns:l="[^"]+"/, ''))
  await pc.openBook('Сломанная')
  assert.match(await pc.inBook(doc => doc.body.textContent!), /Рок & ролл\u00a0жив, 1 < 2/)
  assert.deepEqual(pc.errors, [])
})

test('EPUB opens, without running its scripts or calling the internet', async t => {
  const pc = await (await setup(t)).device('PC', { theme: 'dark' })
  const outside: string[] = []
  pc.page.on('response', r => { if (r.url().includes('tracker')) outside.push(r.url()) })
  await pc.add('x.epub', epub())
  await pc.book('Тестовий EPUB').locator('.cover img').waitFor()
  await pc.openBook('Тестовий EPUB')
  await pc.press('ArrowRight')
  assert.equal(await pc.page.evaluate(() => (window as any).hacked), undefined)
  assert.deepEqual(outside, [])
  assert.deepEqual(await pc.inBook(doc => {
    const { color, backgroundColor } = doc.defaultView!.getComputedStyle(doc.querySelector('p')!)
    return [color, backgroundColor]
  }), ['rgb(198, 207, 202)', 'rgba(0, 0, 0, 0)'])
})

test('TXT in an old encoding gets chapters', async t => {
  const pc = await (await setup(t)).device('PC')
  await pc.add('Старая_книга.txt', toBytes(`Глава 1\r\n${words(900)}\r\nГлава 2\r\n${words(900)}`, 'ibm866'))
  await pc.openBook('Старая книга')
  await pc.page.getByRole('button', { name: 'Contents' }).click()
  await pc.page.getByRole('button', { name: 'Глава 2' }).click()
  await pc.settle()
  assert.equal(await pc.inBook(doc => doc.querySelector('h2')!.textContent), 'Глава 2')
})

test('PDF shows the page asked for, syncs it, and follows the contents', async t => {
  const { device, placeOnServer } = await setup(t)
  const pc = await device('PC'), phone = await device('Phone')
  await pc.add('doc.pdf', pdf(60))
  await pc.openBook('doc')
  for (let i = 0; i < 12; i++) await pc.page.keyboard.press('ArrowRight') // faster than pages can be drawn
  await pc.page.getByLabel('Page 13', { exact: true }).waitFor()
  await pc.page.waitForTimeout(300)
  assert.equal(await pc.page.locator('.page-view canvas').getAttribute('aria-label'), 'Page 13')
  await until(() => placeOnServer()?.locator === 'page:13', 'the page to be saved')
  await phone.comeBack()
  await phone.openBook('doc')
  await phone.page.getByText('Page 13 of 60').waitFor({ state: 'attached' })
  await pc.page.getByRole('button', { name: 'Contents' }).click()
  await pc.page.getByRole('button', { name: 'Twentieth' }).click()
  await pc.page.getByLabel('Page 20', { exact: true }).waitFor()
  // Something must really have been drawn, not just a white sheet.
  const ink = await pc.page.locator('.page-view canvas').evaluate((c: HTMLCanvasElement) =>
    c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.filter((v, i) => i % 4 === 0 && v < 100).length)
  assert.ok(ink > 1000)
  assert.deepEqual([...pc.errors, ...phone.errors], [])
})

test('files that are not books are refused by name, and good ones beside them are added', async t => {
  const pc = await (await setup(t)).device('PC')
  await pc.page.locator('input[type=file]').setInputFiles([
    { name: 'photo.txt', mimeType: '', buffer: Buffer.from([0xff, 0xd8, 0, 0, 1]) },
    { name: 'good.txt', mimeType: '', buffer: Buffer.from('Привет') },
  ])
  await pc.toast("Couldn't add photo.txt: only FB2, EPUB, MOBI, AZW3, CBZ, TXT or PDF files can be added").waitFor()
  await pc.book('good').waitFor()
  await pc.add('copy.txt', 'Привет')
  await pc.toast('Already in your library').waitFor()
})

test('a footnote can be followed and left again without losing the place', async t => {
  const { device, placeOnServer } = await setup(t)
  const pc = await device('PC')
  const body = `<section><p>${words(900)}</p><p>Слово<a l:href="#n1" type="note">[1]</a></p></section></body><body name="notes"><section id="n1"><p>Примечание</p></section>`
  await pc.add('n.fb2', fb2({ body, encoding: 'utf-8' }))
  await pc.openBook('Проверка')
  await pc.slide(0.01)
  const saved = await until(() => placeOnServer(), 'the place')
  await pc.inBook(doc => doc.querySelector<HTMLElement>('a[href]')!.click())
  const footnote = pc.page.getByLabel('Footnote')
  await footnote.getByText('Примечание').waitFor()
  assert.equal((await pc.where()).chapter, 0)
  await footnote.getByRole('button', { name: 'Go there' }).click()
  await pc.settle()
  assert.match(await pc.inBook(doc => doc.body.textContent!), /Примечание/)
  await pc.toast('Followed a link').getByRole('button', { name: 'Go back' }).click()
  await pc.settle()
  await pc.page.waitForTimeout(1200)
  assert.deepEqual(placeOnServer(), saved)
  assert.equal((await pc.where()).chapter, 0)
})

test('Kindle books open and sync like the others, and protected ones are refused clearly', async t => {
  const { device } = await setup(t)
  const pc = await device('PC'), phone = await device('Phone')
  await pc.add('b.azw3', mobi())
  await pc.openBook('Киндл')
  assert.match(await pc.inBook(doc => doc.body.textContent!), /^\s*Глава 1/)
  await pc.slide(0.7); await pc.press('ArrowRight')
  const left = await pc.where()
  assert.equal(left.chapter, 1)
  await phone.page.getByText(/^You stopped at \d+% on PC/).waitFor()
  await phone.openBook('Киндл')
  const there = await phone.where()
  assert.ok(there.chapter === 1 && there.start <= left.start && left.start < there.end)
  await phone.back()
  assert.match(await phone.book('Киндл').textContent() ?? '', /read/)
  await pc.back()
  await pc.add('locked.mobi', mobi({ title: 'Замок', locked: true }))
  await pc.toast(/locked\.mobi.*copy-protected/).waitFor()
  assert.equal(await pc.book('Замок').count(), 0)
  assert.deepEqual([...pc.errors, ...phone.errors], [])
})

test('comics show a picture per page, in the order of their numbers, and sync', async t => {
  const { device, placeOnServer } = await setup(t)
  const pc = await device('PC'), phone = await device('Phone')
  const file = comic()
  await pc.add('Мой_комикс.cbz', file)
  await pc.book('Мой комикс').locator('.cover img').waitFor()
  await pc.openBook('Мой комикс')
  const colour = (d: typeof pc) => d.page.locator('.page-view canvas').evaluate((c: HTMLCanvasElement) => [...c.getContext('2d')!.getImageData(c.width / 2, c.height / 2, 1, 1).data.slice(0, 3)].join())
  await pc.page.getByLabel('Page 1', { exact: true }).waitFor()
  assert.equal(await colour(pc), '255,0,0')
  assert.equal(await pc.page.locator('.chapter').textContent(), 'Page 1 of 3')
  await pc.page.keyboard.press('ArrowRight')
  await pc.page.getByLabel('Page 2', { exact: true }).waitFor()
  assert.equal(await colour(pc), '0,255,0')
  const { width, height } = (await pc.page.locator('.page-view canvas').boundingBox())!
  assert.ok(Math.abs(width / height - 600 / 450) < 0.02, `${width} x ${height}`)
  await until(() => placeOnServer()?.locator === 'page:2', 'the page to reach the server')
  await phone.comeBack()
  await phone.openBook('Мой комикс')
  await phone.page.getByLabel('Page 2', { exact: true }).waitFor()
  await phone.page.keyboard.press('ArrowRight')
  await phone.page.getByLabel('Page 3', { exact: true }).waitFor()
  assert.equal(await colour(phone), '0,0,255')
  await phone.openPanel('Contents')
  await phone.page.getByLabel('Search in this book').fill('x')
  await phone.page.getByText('Nothing found').waitFor()
  await pc.back()
  await pc.add('Same.zip', file)
  await pc.toast('Already in your library').waitFor()
  await pc.add('Pictures.zip', Buffer.from(zipSync({ 'a.png': png(20, 30, [9, 9, 9]) })))
  await pc.openBook('Pictures')
  await pc.page.getByLabel('Page 1', { exact: true }).waitFor()
  await pc.back()
  await pc.add('Other.zip', Buffer.from(zipSync({ 'a.png': png(20, 30, [9, 9, 9]), 'setup.exe': Buffer.from([1, 2, 3]) })))
  await pc.toast(/Couldn't add Other\.zip/).waitFor()
  assert.deepEqual([...pc.errors, ...phone.errors], [])
})
