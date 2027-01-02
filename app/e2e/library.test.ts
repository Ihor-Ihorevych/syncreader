import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { epub, fb2, words } from './books.ts'
import { setup, startBrowser, stopBrowser, until, type Device } from './devices.ts'

before(startBrowser)
after(stopBrowser)

const book = (title: string, author: string, series = '') => fb2({ title, author, series, encoding: 'utf-8', body: `<section><title><p>Один</p></title><p>${words(700)}</p></section>` })
const titles = (d: Device) => d.page.locator('.shelf .book-title').evaluateAll(all => all.filter(e => e.checkVisibility()).map(e => e.textContent))
const shows = (d: Device, expected: string[]) => until(async () => JSON.stringify(await titles(d)) === JSON.stringify(expected), `${expected.join(', ')}`).catch(async error => { throw new Error(`${error.message}, but it is ${(await titles(d)).join(', ')}`) })
const menu = async (d: Device, title: string, item: string) => {
  await d.page.getByRole('button', { name: `More for ${title}` }).click()
  await d.page.locator('.menu:popover-open').getByRole('button', { name: item }).click()
}

test('books of a series are told apart, found, and shown in order', async t => {
  const { device } = await setup(t)
  const pc = await device('PC')
  const files = {
    'c.fb2': book('Возвращение', 'Борис', '<sequence name="Путь" number="10"/>'),
    'a.fb2': book('Начало', 'Борис', '<sequence name=" Путь " number="1"/><sequence name="Другое" number="5"/>'),
    'b.fb2': book('Дорога', 'Борис', '<sequence name="Путь" number="2"/>'),
    'd.fb2': book('Азбука', 'Борис'),
    'e.fb2': book('Без номера', 'Анна', '<sequence name="Сад" number=""/>'),
  }
  for (const [name, text] of Object.entries(files)) await pc.add(name, text)
  await pc.add('old.epub', epub({ title: 'Старий', about: '<meta name="calibre:series" content="Степ"/><meta name="calibre:series_index" content="3.0"/>' }))
  await pc.add('new.epub', epub({ title: 'Новий', about: '<meta property="belongs-to-collection" id="s">Степ</meta><meta refines="#s" property="collection-type">series</meta><meta refines="#s" property="group-position">4</meta>' }))
  await until(async () => (await titles(pc)).length === 7, 'all books')
  const series = (title: string) => pc.page.locator('.shelf li', { hasText: title }).locator('.series')
  assert.equal(await series('Возвращение').textContent(), 'Путь, 10')
  assert.equal(await series('Начало').textContent(), 'Путь, 1')
  assert.equal(await series('Без номера').textContent(), 'Сад')
  assert.equal(await series('Азбука').count(), 0) // what the publisher calls its books is no series
  assert.equal(await series('Старий').textContent(), 'Степ, 3')
  assert.equal(await series('Новий').textContent(), 'Степ, 4')

  await pc.page.getByLabel('Sort books').selectOption('Author')
  await shows(pc, ['Старий', 'Новий', 'Без номера', 'Азбука', 'Начало', 'Дорога', 'Возвращение'])
  await series('Дорога').click()
  await shows(pc, ['Начало', 'Дорога', 'Возвращение'])
  const search = pc.page.getByLabel('Search title or author')
  assert.equal(await search.inputValue(), 'Путь')
  await search.fill('степ')
  await shows(pc, ['Старий', 'Новий'])
  await search.fill('')
  await until(async () => (await titles(pc)).length === 7, 'all books again')
  assert.deepEqual(pc.errors, [])
})

test('the series of books added with an older version is read later', async t => {
  const { device } = await setup(t)
  const pc = await device('PC')
  await pc.add('a.fb2', book('Начало', 'Борис', '<sequence name="Путь" number="1"/>'))
  await pc.page.locator('.series').waitFor()
  await pc.page.evaluate(async () => {
    const name = (await indexedDB.databases()).map(d => d.name!).find(n => !n.includes('notes'))!
    const db = await new Promise<IDBDatabase>(r => { const q = indexedDB.open(name); q.onsuccess = () => r(q.result) })
    const books = db.transaction('books', 'readwrite').objectStore('books')
    const [record] = await new Promise<any[]>(r => { const q = books.getAll(); q.onsuccess = () => r(q.result) })
    delete record.series
    await new Promise(r => { books.put(record).onsuccess = r })
    db.close()
  })
  await pc.page.reload()
  await pc.page.locator('.series', { hasText: 'Путь, 1' }).waitFor()
  assert.deepEqual(pc.errors, [])
})

test('finished books move behind one line, on all devices, and marking one can be undone', async t => {
  const { device, placeOnServer } = await setup(t)
  const pc = await device('PC')
  for (const title of ['Первая', 'Вторая', 'Третья']) await pc.add(`${title}.fb2`, book(title, 'Борис'))
  await until(async () => (await titles(pc)).length === 3, 'all books')
  const fold = (d: Device) => d.page.locator('summary', { hasText: 'Finished' })
  assert.equal(await fold(pc).count(), 0)

  // Read to the last page.
  await pc.openBook('Первая'); await pc.press('End'); await pc.back()
  await fold(pc).getByText('Finished (1)').waitFor()
  await pc.page.getByLabel('Sort books').selectOption('Title')
  await shows(pc, ['Вторая', 'Третья'])

  await pc.openBook('Вторая'); await pc.press('ArrowRight'); const left = await pc.where(); await pc.back()
  await menu(pc, 'Вторая', 'Mark as finished')
  await fold(pc).getByText('Finished (2)').waitFor()
  await until(() => placeOnServer()?.fraction === 1, 'the server to know')
  await shows(pc, ['Третья'])
  const phone = await device('Phone')
  await fold(phone).getByText('Finished (2)').waitFor()

  await pc.toast('"Вторая" is finished').getByRole('button', { name: 'Undo' }).click()
  await fold(pc).getByText('Finished (1)').waitFor()
  await fold(phone).getByText('Finished (1)').waitFor()

  // The place is not lost by marking, and going on reading takes the book back out.
  await menu(pc, 'Вторая', 'Mark as finished')
  await fold(pc).click()
  await shows(pc, ['Третья', 'Вторая', 'Первая'])
  await pc.page.reload()
  await shows(pc, ['Третья', 'Вторая', 'Первая'])
  await pc.openBook('Вторая')
  assert.equal((await pc.where()).start, left.start)
  await pc.press('ArrowLeft'); await pc.back()
  await fold(pc).getByText('Finished (1)').waitFor()

  // One that was never opened.
  await menu(pc, 'Третья', 'Mark as finished')
  await fold(pc).getByText('Finished (2)').waitFor()
  await pc.openBook('Третья')
  assert.equal((await pc.where()).start, 0)
  await pc.back()

  await pc.page.getByLabel('Search title or author').fill('перв')
  await shows(pc, ['Первая'])
  assert.deepEqual([pc.errors, phone.errors], [[], []])
})

test('says how long the rest of the chapter takes, from the reader\'s own speed', async t => {
  const { device } = await setup(t)
  const pc = await device('PC')
  const part = (name: string, n: number) => `<section id="${name}"><title><p>${name}</p></title><p>${words(n)}</p></section>`
  await pc.add('a.fb2', fb2({ body: `<section><title><p>Part</p></title>${part('One', 4500)}${part('Two', 4500)}</section>${part('Three', 900)}` }))
  await pc.page.evaluate(() => { const real = performance.now.bind(performance); let more = 0; Object.assign(window, { pass: (s: number) => { more += s * 1000 } }); performance.now = () => real() + more })
  await pc.openBook('Проверка')
  const left = pc.page.locator('.time-left')
  assert.equal(await left.textContent(), '')
  const pass = (s: number) => pc.page.evaluate(s => (window as any).pass(s), s)
  let text = ''
  for (let i = 0; i < 14 && !text; i++) { await pass(60); await pc.press('ArrowRight'); text = (await left.textContent())! }
  assert.match(text, /^\d+ min left in this chapter$/)
  const minutes = async () => parseInt((await left.textContent())!)
  // A minute for each page: the number is the count of pages up to the next heading.
  let pages = 0
  const expected = await minutes()
  const chapter = await pc.page.locator('.chapter').textContent()
  while (await pc.page.locator('.chapter').textContent() === chapter && pages < 40) { await pass(60); await pc.press('ArrowRight'); pages++ }
  assert.ok(Math.abs(pages - expected) <= 1, `said ${expected} minutes, but it took ${pages} pages`)
  await pc.page.reload()
  await until(async () => /left in this chapter$/.test((await left.textContent())!), 'the time after starting again')
  assert.deepEqual(pc.errors, [])
})
