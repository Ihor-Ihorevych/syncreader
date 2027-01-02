import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { epub, fb2, toBytes } from './books.ts'
import { setup, startBrowser, stopBrowser, until } from './devices.ts'

before(startBrowser)
after(stopBrowser)

test('find a friend by nickname, share a book, and each reads at their own place', async t => {
  const { device } = await setup(t)
  const anna = await device('PC'), guest = await device('Phone', {}, 'guest')

  await anna.page.getByRole('button', { name: 'Friends' }).click()
  const dialog = anna.page.getByRole('dialog')
  const invite = async (name: string) => { await dialog.getByLabel('Nickname').fill(name); await dialog.getByRole('button', { name: 'Invite' }).click() }
  await invite('nobody')
  await dialog.getByText('No one called "nobody" is on this server').waitFor()
  await invite('guest')
  await dialog.getByText('Waiting for an answer').waitFor()

  // The phone is open, so it hears about everything by itself.
  await guest.page.getByText('anna wants to be friends').waitFor()
  await guest.page.getByRole('button', { name: 'Accept' }).click()
  await guest.page.getByText('anna wants to be friends').waitFor({ state: 'detached' })
  await dialog.getByRole('button', { name: 'Remove guest' }).waitFor()
  await dialog.getByRole('button', { name: 'Close' }).click()

  await anna.add('book.fb2', toBytes(fb2(), 'windows-1251'))
  await anna.openBook('Проверка'); await anna.slide(0.5)
  const hers = await anna.where()
  await anna.back()
  await until(() => anna.page.evaluate(() => document.querySelector('.book-note')?.textContent?.includes('read')), 'the place')
  await anna.page.getByRole('button', { name: 'More for Проверка' }).click()
  await anna.page.getByRole('button', { name: 'Share with friends' }).click()
  await dialog.getByRole('button', { name: 'Share with guest' }).click()
  await dialog.getByText('Shared', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'Close' }).click()

  await guest.toast('anna shared "Проверка" with you').waitFor()
  await guest.page.getByText('From anna').waitFor()
  await guest.openBook('Проверка')
  assert.equal((await guest.where()).start, 0)
  assert.equal((await guest.where()).chapter, 0)
  await guest.slide(0.9)
  await guest.back()
  await anna.comeBack()
  await anna.openBook('Проверка')
  assert.equal((await anna.where()).start, hers.start)
  assert.deepEqual([anna.errors, guest.errors], [[], []])
})

test('an invitation can be declined, and sharing without friends leads to inviting one', async t => {
  const { device } = await setup(t)
  const anna = await device('PC'), guest = await device('Phone', {}, 'guest')
  await anna.add('x.epub', epub())
  await anna.book('Тестовий EPUB').waitFor()
  const share = anna.page.getByRole('button', { name: 'Share with friends' })
  await until(async () => { // offered once the book is on the server
    await anna.page.getByRole('button', { name: 'More for Тестовий EPUB' }).click()
    if (await share.isVisible()) return true
    await anna.page.keyboard.press('Escape')
  }, 'the upload')
  await share.click()
  await anna.page.getByRole('button', { name: 'Find a friend' }).click()
  const dialog = anna.page.getByRole('dialog')
  await dialog.getByLabel('Nickname').fill('guest')
  await anna.page.keyboard.press('Enter')
  await guest.page.getByRole('button', { name: 'Decline' }).click()
  await dialog.getByText('Waiting for an answer').waitFor({ state: 'detached' })
  await guest.page.getByText('wants to be friends').waitFor({ state: 'detached' })
  // On a phone, friends are reached through the account.
  await guest.page.getByRole('button', { name: 'Account guest' }).click()
  await guest.page.getByRole('dialog').getByRole('button', { name: 'Friends' }).click()
  await guest.page.getByText('No friends yet').waitFor()
})
