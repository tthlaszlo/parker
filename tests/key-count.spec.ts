import { expect, type Page, test } from '@playwright/test'
import type { ParkerStudio } from '../src'

// Each batch is one SCAN reply, so "Load more" walks through them.
async function connect(page: Page, batches: string[][], keySeparator?: string) {
  await page.goto('/')
  await page.locator('parker-studio').evaluate(
    (node: ParkerStudio, { batches, keySeparator }) => {
      node.config = {
        dialect: 'redis',
        databaseId: 'key-count',
        keySeparator,
        commandFn: async ([command, cursor]) => {
          if (command === 'SCAN') {
            const next = Number(cursor) + 1
            return [next < batches.length ? String(next) : '0', batches[Number(cursor)]]
          }
          return command === 'TYPE' ? 'string' : command === 'TTL' ? -1 : 'value'
        },
      }
    },
    { batches, keySeparator },
  )
}
const heading = (page: Page) => page.locator('aside strong')
const items = (page: Page) => page.locator('aside .list button')
const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click()

test('counts keys inside folders at every level and as more are scanned', async ({ page }) => {
  await connect(page, [
    ['app:theme', 'app:cache:a', 'app:cache:b'],
    // SCAN may return a key again.
    ['session:demo', 'app:theme'],
    ['app:cache:c', 'plain', 'app:'],
  ])
  await expect(heading(page)).toHaveText('Keys · 3')
  await click(page, 'Load more')
  await expect(heading(page)).toHaveText('Keys · 4')
  await click(page, 'Load more')
  await expect(heading(page)).toHaveText('Keys · 7')
  await click(page, 'Open prefix app:')
  await expect(heading(page)).toHaveText('Keys · 5')
  await click(page, 'Open prefix app:cache:')
  await expect(heading(page)).toHaveText('Keys · 3')
  await expect(items(page)).toHaveText(['All keys', 'app:cache:a', 'app:cache:b', 'app:cache:c'])
  await click(page, 'All keys')
  await expect(heading(page)).toHaveText('Keys · 7')
})

test('keeps folders and navigation while searching keys', async ({ page }) => {
  await connect(page, [['app:cache:a', 'app:theme', 'app:version', 'plain']])
  const search = page.getByPlaceholder('Search keys')
  await search.fill('nothing')
  await expect(items(page)).toHaveText(['▸ app:'])
  await expect(heading(page)).toHaveText('Keys · 4')
  await search.fill('')
  await expect(items(page)).toHaveText(['▸ app:', 'plain'])
  await click(page, 'Open prefix app:')
  await search.fill('theme')
  await expect(items(page)).toHaveText(['All keys', '▸ app:cache:', 'app:theme'])
  await expect(heading(page)).toHaveText('Keys · 3')
  await click(page, 'All keys')
  await expect(heading(page)).toHaveText('Keys · 4')
})

test('counts keys with a custom separator', async ({ page }) => {
  await connect(page, [['a/b/one', 'a/two', 'x:y']], '/')
  await expect(heading(page)).toHaveText('Keys · 3')
  await expect(items(page)).toHaveText(['▸ a/', 'x:y'])
  await click(page, 'Open prefix a/')
  await expect(heading(page)).toHaveText('Keys · 2')
})

test('counts every key in a flat list', async ({ page }) => {
  await connect(page, [['a:one', 'a:two', 'b']], '')
  await expect(heading(page)).toHaveText('Keys · 3')
  await expect(items(page)).toHaveText(['a:one', 'a:two', 'b'])
})
