import { expect, type Page, test } from '@playwright/test'
import type { ParkerStudio } from '../src'

type Host = ParkerStudio & {
  counts: { sql: string; aborted: boolean; settle: (total: unknown) => void }[]
}

/** Holds every row count back until the test settles it. */
async function connect(page: Page) {
  await page.goto('/')
  const studio = page.locator('parker-studio').first()
  await studio.evaluate((node) => {
    const host = node as Host
    const config = host.config
    const query = config?.queryFn
    if (!config || !query) throw Error('Missing fixture')
    host.counts = []
    host.config = {
      ...config,
      queryFn: (sql, params, options) => {
        if (!sql.startsWith('SELECT COUNT(*)')) return query(sql, params, options)
        return new Promise((resolve, reject) => {
          const entry = {
            sql,
            aborted: false,
            settle: (total: unknown) =>
              total === null ? reject(Error('Count timed out')) : resolve([{ total }]),
          }
          options.signal.addEventListener('abort', () => {
            entry.aborted = true
            reject(options.signal.reason)
          })
          host.counts.push(entry)
        })
      },
    }
  })
  const footer = studio.locator('.pagination')
  await expect(footer).toContainText('1–50')
  await expect(footer).not.toContainText('of')
  expect(await studio.evaluate((node) => (node as Host).counts.length)).toBe(0)
  await studio.getByRole('button', { name: 'Settings', exact: true }).click()
  await studio.getByLabel(/^Show total row count/).check()
  await page.keyboard.press('Escape')
  await expect(footer).toContainText('1–50of …')
  return {
    studio,
    footer,
    click: (name: string) => studio.getByRole('button', { name, exact: true }).click(),
    aborted: () => studio.evaluate((node) => (node as Host).counts.map((c) => c.aborted)),
    settle: (index: number, total: unknown) =>
      studio.evaluate((node, [i, value]) => (node as Host).counts[i as number].settle(value), [
        index,
        total,
      ] as const),
  }
}

test('counts rows without blocking the table and reuses the total', async ({ page }) => {
  const { studio, footer, click, aborted, settle } = await connect(page)
  await expect(studio.getByRole('grid')).toBeVisible()
  await click('Next')
  await expect(footer).toContainText('51–100of …')
  // Larger than a safe integer, as drivers return it.
  await settle(0, '9007199254740993')
  await expect(footer).toContainText('51–100of 9,007,199,254,740,993')
  await click('Previous')
  await expect(footer).toContainText('1–50of 9,007,199,254,740,993')
  expect(await aborted()).toEqual([false])
  await click('Refresh data')
  await expect(footer).toContainText('1–50of …')
  expect(await aborted()).toHaveLength(2)
})

test('cancels a count that no longer matches the filter', async ({ page }) => {
  const { studio, footer, click, aborted, settle } = await connect(page)
  await click('Filter')
  await studio.getByLabel('Value', { exact: true }).fill('100')
  await studio.getByLabel('Operator', { exact: true }).selectOption('<=')
  await click('Apply filters')
  await expect.poll(aborted).toEqual([true, false])
  await settle(1, 100)
  await expect(footer).toContainText('1–50of 100')
  await expect(studio.getByRole('alert')).toBeEmpty()
})

test('keeps the table usable when counting fails', async ({ page }) => {
  const { studio, footer, click, aborted, settle } = await connect(page)
  await settle(0, null)
  await expect(footer.getByText('of ?')).toHaveAttribute('title', 'Count timed out')
  await expect(studio.getByRole('alert')).toBeEmpty()
  await click('Next')
  await expect(footer).toContainText('51–100of ?')
  expect(await aborted()).toEqual([false])
})

test('does not count when the total is known or counting is off', async ({ page }) => {
  const { studio, footer, click, aborted } = await connect(page)
  await studio.locator('[data-table]').last().click()
  await expect(footer).toContainText('1–2of 2')
  expect(await aborted()).toEqual([true])
  await click('Settings')
  const setting = studio.getByLabel(/^Show total row count/)
  await expect(setting).toBeChecked()
  await setting.uncheck()
  await page.keyboard.press('Escape')
  await studio.locator('[data-table]').first().click()
  await expect(footer).toContainText('1–50')
  await expect(footer).not.toContainText('of')
  expect(await aborted()).toHaveLength(1)
})
