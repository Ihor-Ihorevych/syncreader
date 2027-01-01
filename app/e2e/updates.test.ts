import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import { setup, startBrowser, stopBrowser, until } from './devices.ts'

before(startBrowser)
after(stopBrowser)

test('a downloaded update is offered in the library, and a failed install can be tried again', async t => {
  const { page } = await (await setup(t)).device('Phone')
  assert.equal(await page.getByRole('button', { name: 'Update', exact: true }).count(), 0)
  // Stands in for the installed app around the page.
  await page.addInitScript(() => {
    const calls: string[] = []
    Object.assign(window, {
      isTauri: true, calls,
      __TAURI_INTERNALS__: { invoke: async (command: string) => {
        calls.push(command)
        if (command === 'find_update') return '9.9.9'
        if (calls.length === 2) throw 'No room for the update'
      } },
    })
  })
  await page.reload()
  await page.getByText('SyncReader 9.9.9 is ready').waitFor()
  const button = page.getByRole('button', { name: 'Update', exact: true })
  await button.click()
  await page.getByText('No room for the update').waitFor()
  await button.click()
  await until(() => page.evaluate(() => (window as any).calls.join() === 'find_update,install_update,install_update'), 'the second try')
})
