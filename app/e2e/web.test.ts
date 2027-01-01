import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { epub, fb2, pdf, toBytes } from './books.ts'
import { PASSWORD, setup, showsStartOf, startBrowser, stopBrowser, until } from './devices.ts'

before(startBrowser)
after(stopBrowser)

test('the web version needs no address, and keeps the place together with the app', async t => {
  const { device, web, placeOnServer } = await setup(t)
  const site = await web('PC')
  assert.equal(await site.page.getByLabel('Server address').count(), 0)
  assert.equal(await site.page.getByLabel('Name of this device').inputValue(), 'PC browser')
  await site.login()
  await site.add('book.fb2', toBytes(fb2(), 'windows-1251'))
  await site.openBook('Проверка'); await site.slide(0.5)
  const left = await site.where()
  await until(() => (placeOnServer()?.fraction ?? 0) > 0.4, 'the place')
  assert.equal(placeOnServer()!.device, 'PC browser')

  const phone = await device('Phone')
  await phone.openBook('Проверка')
  assert.ok(showsStartOf(left, await phone.where()))
  await phone.slide(0.8)
  const further = await phone.where()
  await phone.back()
  // The web page is still open at the old place, and follows.
  await until(async () => (await site.where()).chapter === further.chapter, 'the web version to follow')

  // Reloading the page keeps the book open.
  await site.page.reload()
  await site.ready()
  assert.ok(showsStartOf(further, await site.where(), 400))
  assert.deepEqual([site.errors, phone.errors], [[], []])
})

test('every kind of book opens in the web version, and none can run scripts', async t => {
  const { web } = await setup(t)
  const site = await web('Phone')
  await site.login()
  const outside: string[] = []
  site.page.on('response', r => { if (/^http/.test(r.url()) && new URL(r.url()).origin !== new URL(site.page.url()).origin) outside.push(r.url()) })
  await site.add('x.epub', epub())
  await site.openBook('Тестовий EPUB')
  assert.match(await site.inBook(doc => doc.body.textContent!), /\S/)
  assert.equal(await site.page.evaluate(() => (window as any).hacked), undefined)
  await site.back()
  await site.add('x.pdf', pdf(5))
  await site.openBook('x')
  await site.page.locator('canvas').first().waitFor()
  await site.back()
  await site.add('x.txt', 'Просто текст. '.repeat(500))
  await site.book('x').first().waitFor()
  assert.deepEqual(outside, [])
  assert.deepEqual(site.errors, [])
})

for (const hidden of [false, true]) test(`logging in again in one tab also brings back the other tab${hidden ? ', even from the background' : ''}`, async t => {
  const { web } = await setup(t)
  const one = await web('PC')
  await one.login()
  const two = await one.newTab()
  const account = (tab: typeof one) => tab.page.getByRole('button', { name: 'Account anna' })
  await account(two).waitFor()
  const show = (state: string) => two.page.evaluate(state => {
    Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
  }, state)
  if (hidden) await show('hidden')

  await account(one).click()
  await one.page.getByRole('button', { name: 'Log out' }).click()
  await one.page.getByRole('dialog').last().getByRole('button', { name: 'Log out' }).click()
  await one.page.getByLabel('Password').waitFor()
  if (!hidden) await two.page.getByLabel('Password').waitFor()
  await one.page.getByLabel('Password').fill(PASSWORD)
  await one.page.getByRole('button', { name: 'Log in' }).click()
  await account(one).waitFor()
  if (hidden) await show('visible')

  // A book added in one tab reaches the other, so both really are logged in.
  await one.add('book.fb2', toBytes(fb2(), 'windows-1251'))
  await one.book('Проверка').waitFor()
  await until(async () => { await two.comeBack(); return two.book('Проверка').isVisible() }, 'the book in the other tab')
  await one.page.reload()
  await account(one).waitFor()
  assert.deepEqual([one.errors, two.errors], [[], []])
})
