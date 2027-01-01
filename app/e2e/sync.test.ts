import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { fb2, toBytes } from './books.ts'
// @ts-ignore: the server is plain JavaScript
import { INVITE, PASSWORD } from '../../server/test/helpers.js'
import { setup, showsStartOf, startBrowser, stopBrowser, until } from './devices.ts'

before(startBrowser)
after(stopBrowser)
const BOOK = toBytes(fb2(), 'windows-1251')

test('stop on the PC, continue on the phone, and come back', async t => {
  const { device, placeOnServer } = await setup(t)
  const pc = await device('PC'), phone = await device('Phone', { size: 24 })
  await pc.add('book.fb2', BOOK)
  await pc.openBook('Проверка')
  await pc.slide(0.43); await pc.press('ArrowRight', 2)
  const left = await pc.where()
  await until(() => placeOnServer()?.device === 'PC', 'the place to reach the server')
  await phone.comeBack()
  await phone.openBook('Проверка')
  assert.ok(showsStartOf(left, await phone.where()))

  await phone.press('ArrowRight', 4)
  const further = await phone.where()
  await until(() => placeOnServer()?.device === 'Phone', 'the phone to save')
  await pc.comeBack()
  await pc.toast('Moved to where you stopped on Phone').waitFor()
  await pc.settle()
  assert.ok(showsStartOf(further, await pc.where()))
  await pc.toast('Moved').getByRole('button', { name: 'Go back' }).click()
  await pc.settle()
  assert.ok(showsStartOf(left, await pc.where()))
  await until(() => placeOnServer()?.device === 'PC', 'going back to be saved')
  assert.deepEqual([...pc.errors, ...phone.errors], [])
})

test('with both devices open, each follows the other by itself', async t => {
  const { device, server } = await setup(t)
  const pc = await device('PC'), phone = await device('Phone', { size: 24 })
  await pc.add('book.fb2', BOOK)
  await phone.book('Проверка').waitFor() // appears without touching the phone
  await pc.openBook('Проверка')
  await pc.slide(0.43); await pc.press('ArrowRight')
  await phone.page.getByText(/^You stopped at \d+% on PC/).waitFor()
  await phone.openBook('Проверка')
  const left = await pc.where()

  for (let i = 0; i < 3; i++) {
    await phone.press('ArrowRight', 6)
    const now = await phone.where()
    await until(async () => showsStartOf(now, await pc.where()), 'the PC to follow', 4000)
  }
  // Going back means where the PC was, not the phone's page before.
  await pc.toast('Moved to where you stopped on Phone').getByRole('button', { name: 'Go back' }).click()
  await pc.settle()
  assert.ok(showsStartOf(left, await pc.where()))
  await until(async () => showsStartOf(left, await phone.where()), 'the phone to follow back', 4000)

  // A lost connection comes back by itself.
  server.server.closeAllConnections()
  await phone.press('ArrowRight', 3)
  const last = await phone.where()
  await until(async () => showsStartOf(last, await pc.where()), 'the PC to follow after reconnecting', 6000)
  assert.deepEqual([...pc.errors, ...phone.errors], [])
})

for (const flow of ['pages', 'scroll']) test(`opening, resizing and changing the look never move the saved place (${flow})`, async t => {
  const { device, placeOnServer } = await setup(t)
  const pc = await device('PC', { flow }), phone = await device('Phone', { size: 25, flow })
  await pc.add('book.fb2', BOOK)
  await pc.openBook('Проверка')
  await pc.slide(0.6); await pc.press('PageDown', 2)
  const left = await pc.where()
  await pc.back()
  const saved = await until(() => placeOnServer(), 'the place to reach the server')
  await phone.comeBack()
  for (let i = 0; i < 3; i++) {
    for (const d of [phone, pc]) {
      await d.openBook('Проверка')
      if (i === 1) {
        const size = d.page.viewportSize()!
        await d.page.setViewportSize({ width: size.height, height: size.width })
        await d.settle()
        await d.page.setViewportSize(size)
        await d.openPanel('Appearance')
        for (const value of ['33', '21']) await d.page.getByLabel('Text size').fill(value)
        await d.page.getByRole('button', { name: 'Done' }).click()
        await d.settle()
      }
      await d.back()
      await d.page.waitForTimeout(150)
    }
  }
  assert.deepEqual(placeOnServer(), saved)
  await pc.openBook('Проверка')
  assert.ok(showsStartOf(left, await pc.where(), 150))
})

test('scrolling with the wheel saves, even the first time', async t => {
  const { device, placeOnServer } = await setup(t)
  const pc = await device('PC', { flow: 'scroll' })
  await pc.add('book.fb2', BOOK)
  await pc.openBook('Проверка')
  await pc.slide(0.4); await pc.back(); await pc.openBook('Проверка')
  const before = await until(() => placeOnServer(), 'the first place')
  await pc.page.mouse.move(600, 400)
  await pc.page.mouse.wheel(0, 300)
  await pc.settle()
  await until(() => placeOnServer()!.locator !== before.locator, 'the scrolled place')
  assert.ok(placeOnServer()!.fraction > before.fraction)
})

test('scrolling on at the end of a chapter opens the next one, once', async t => {
  const { device, placeOnServer } = await setup(t)
  const pc = await device('PC', { flow: 'scroll' })
  await pc.add('book.fb2', BOOK)
  await pc.openBook('Проверка')
  await pc.page.mouse.move(600, 400)
  await pc.page.mouse.wheel(0, 50_000); await pc.settle(); await pc.page.waitForTimeout(300)
  const { chapter } = await pc.where()
  for (let i = 0; i < 5; i++) await pc.page.mouse.wheel(0, 60)
  await pc.settle()
  assert.equal((await pc.where()).chapter, chapter + 1)
  await until(() => placeOnServer()?.locator.startsWith(`epubcfi(/6/${(chapter + 2) * 2}!`), 'the new chapter')
  await pc.page.mouse.wheel(0, -50_000); await pc.settle(); await pc.page.waitForTimeout(300)
  await pc.page.mouse.wheel(0, -60); await pc.settle()
  assert.equal((await pc.where()).chapter, chapter)
})

test('crossing into the next chapter is saved', async t => {
  const { device, placeOnServer } = await setup(t)
  const pc = await device('PC')
  const body = ['Один', 'Два', 'Три'].map(x => `<section><title><p>${x}</p></title><p>Коротко.</p></section>`).join('')
  await pc.add('short.fb2', fb2({ body, encoding: 'utf-8' }))
  await pc.openBook('Проверка')
  await pc.press('ArrowRight')
  const place = await until(() => placeOnServer(), 'the new chapter')
  assert.match(place.locator, /^epubcfi\(\/6\/4!/)
})

test('reading without a connection is kept and sent after a restart', async t => {
  const { device, placeOnServer } = await setup(t)
  const pc = await device('PC')
  await pc.add('book.fb2', BOOK)
  await pc.openBook('Проверка')
  await pc.slide(0.2)
  await until(() => placeOnServer(), 'the first place')
  await pc.cutOff(true)
  await pc.slide(0.8)
  const left = await pc.where()
  await pc.page.reload()
  await pc.ready() // the open book comes back after a restart of the page
  assert.ok(showsStartOf(left, await pc.where()))
  await pc.back()
  await pc.page.getByText('Offline').waitFor()
  assert.ok(placeOnServer()!.fraction < 0.5)
  await pc.cutOff(false)
  await pc.page.evaluate(() => void dispatchEvent(new Event('online')))
  await until(() => placeOnServer()!.fraction > 0.5, 'the offline reading to arrive')
})

test('closing the app straight after turning a page still sends it', async t => {
  const { device, placeOnServer } = await setup(t)
  const pc = await device('PC')
  await pc.add('book.fb2', BOOK)
  await pc.openBook('Проверка')
  await pc.slide(0.3)
  const before = await until(() => placeOnServer(), 'the first place')
  await pc.page.keyboard.press('ArrowRight')
  await pc.page.waitForTimeout(150) // less than the pause before a normal save
  await pc.page.close({ runBeforeUnload: true })
  await until(() => placeOnServer()!.locator !== before.locator, 'the last page')
})

test('leaving the app sends the place at once, before Android can freeze it', async t => {
  const { device, placeOnServer } = await setup(t)
  const phone = await device('Phone')
  await phone.add('book.fb2', BOOK)
  await phone.openBook('Проверка')
  await phone.slide(0.3)
  const before = await until(() => placeOnServer(), 'the first place')
  await phone.page.waitForTimeout(1500)
  await phone.page.evaluate(() => {
    const view = document.querySelector('foliate-view') as any
    view.renderer.addEventListener('relocate', () => setTimeout(() => {
      // Frozen: no timer runs after this, only what is sent right now gets out.
      Object.defineProperty(document, 'visibilityState', { value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      localStorage.cutOff = '1'
    }, 50), { once: true })
  })
  await phone.page.keyboard.press('ArrowRight')
  await until(() => placeOnServer()!.locator !== before.locator, 'the last page', 3000)
})

test('deleting everywhere closes the book on the other device', async t => {
  const { device } = await setup(t)
  const pc = await device('PC'), phone = await device('Phone')
  await pc.add('book.fb2', BOOK)
  await pc.toast('Added').waitFor()
  await until(async () => { await phone.comeBack(); return phone.book('Проверка').isVisible() }, 'the book to appear')
  await phone.openBook('Проверка')
  await pc.page.getByRole('button', { name: 'More for' }).click()
  await pc.page.getByRole('button', { name: 'Delete everywhere' }).click()
  await pc.page.getByRole('dialog').getByRole('button', { name: 'Delete everywhere' }).click()
  await pc.page.getByText('Your library is empty').waitFor()
  await until(async () => { await phone.comeBack(); return phone.page.getByText('Your library is empty').isVisible() }, 'the phone to close it')
  assert.deepEqual(phone.errors, [])
})

test('logging out and in again keeps the library', async t => {
  const { server, device } = await setup(t)
  const pc = await device('PC')
  await pc.add('book.fb2', BOOK)
  await pc.book('Проверка').waitFor()
  await server.accounts.setPassword('anna', 'another password')
  await pc.comeBack()
  await pc.page.getByText('Please log in again').waitFor()
  await pc.page.getByLabel('Password').fill('wrong password')
  await pc.page.getByRole('button', { name: 'Log in' }).click()
  await pc.page.getByText('Wrong username or password').waitFor()
  await pc.page.getByLabel('Password').fill('another password')
  await pc.page.getByRole('button', { name: 'Log in' }).click()
  await pc.openBook('Проверка')
})

test('making an account needs the invite code, and starts an empty library', async t => {
  const { device } = await setup(t)
  const { page, errors } = await device('PC')
  await page.getByRole('button', { name: 'Account' }).click()
  await page.getByRole('button', { name: 'Log out' }).click()
  await page.locator('dialog', { hasText: 'Log out?' }).getByRole('button', { name: 'Log out' }).click()

  await page.getByRole('button', { name: 'Create an account' }).click()
  const submit = page.getByRole('button', { name: 'Create account' })
  await page.getByLabel('Username').fill('olena')
  await page.getByLabel('Password', { exact: true }).fill('my password')
  await page.getByLabel('Repeat password').fill('my passwort')
  await page.getByLabel('Invite code').fill('wrong')
  await submit.click()
  await page.getByText('The two passwords are different').waitFor()
  await page.getByLabel('Repeat password').fill('my password')
  await submit.click()
  await page.getByText('That invite code is not right').waitFor()
  await page.getByLabel('Invite code').fill(INVITE)
  await submit.click()
  await page.getByText('Your library is empty').waitFor()
  await page.getByRole('button', { name: 'Account' }).click()
  await page.getByRole('heading', { name: 'olena' }).waitFor()
  assert.deepEqual(errors, [])
})

test('changing the password keeps this device logged in and logs out the others', async t => {
  const { device } = await setup(t)
  const pc = await device('PC'), phone = await device('Phone')
  await pc.page.getByRole('button', { name: 'Account' }).click()
  const change = pc.page.getByRole('button', { name: 'Change password' })
  await pc.page.getByLabel('Current password').fill('not this')
  await pc.page.getByLabel('New password', { exact: true }).fill('brand new')
  await pc.page.getByLabel('Repeat new password').fill('brand new')
  await change.click()
  await pc.page.getByText('The current password is not right').waitFor()
  await pc.page.getByLabel('Current password').fill(PASSWORD)
  await change.click()
  await pc.toast('Password changed').waitFor()
  await phone.page.getByText('Please log in again').waitFor()
  await phone.page.getByLabel('Password').fill('brand new')
  await phone.page.getByRole('button', { name: 'Log in' }).click()
  await phone.page.locator('.library').waitFor()
  await pc.add('book.fb2', BOOK)
  await phone.book('Проверка').waitFor() // both still work
  assert.deepEqual([...pc.errors, ...phone.errors], [])
})
