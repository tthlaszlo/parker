import { expect, type Page, test } from '@playwright/test'

async function open(page: Page) {
  await page.getByRole('button', { name: 'Tools', exact: true }).click()
  await page.getByText('Database schema SQL', { exact: true }).click()
}
test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText('Field Notes 1', { exact: true })).toBeVisible()
})
test('keeps denied clipboard SQL editable without replacing earlier drafts', async ({ page }) => {
  await page.getByLabel('Database', { exact: true }).selectOption('postgresql')
  await expect(page.getByText('Field Notes 1', { exact: true })).toBeVisible()
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async () => {
          throw Error()
        },
      },
    }),
  )
  await open(page)
  await page.getByText('Copy schema SQL').click()
  await expect(page.getByRole('dialog')).toContainText('copy it manually')
  const sql = (await page.getByRole('dialog').locator('pre').textContent()) ?? ''
  expect(sql).toContain('CREATE INDEX projects_name_idx')
  expect(sql).not.toContain('CREATE UNIQUE INDEX projects_pkey')
  await page.getByText('Open as new draft').click()
  const editor = page.locator('textarea[aria-label="Editor"]')
  await expect(editor).toHaveValue(sql)
  await editor.evaluate((e: HTMLTextAreaElement) => {
    e.value = 'SELECT 42'
    e.dispatchEvent(new Event('input'))
  })
  await page.getByRole('button', { name: 'Tables', exact: true }).click()
  await expect(page.getByText('Field Notes 1', { exact: true })).toBeVisible()
  await open(page)
  await page.getByText('Open as new draft').click()
  await expect(editor).toHaveValue(sql)
  await page.getByText('Database schema', { exact: true }).click()
  await expect(editor).toHaveValue('SELECT 42')
})
for (const dialect of ['mysql', 'mariadb'] as const)
  test(`${dialect} copies inline indexes with restricted console`, async ({ page }) => {
    await page.locator('parker-studio').evaluate((node, dialect) => {
      const host = node as import('../src').ParkerStudio
      if (!host.config) throw Error()
      host.config = { ...host.config, dialect, features: { schemaReadOnly: true } }
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text: string) => {
            host.dataset.copied = text
          },
        },
      })
    }, dialect)
    await expect(page.getByText('Field Notes 1', { exact: true })).toBeVisible()
    await open(page)
    await page.getByText('Copy schema SQL').click()
    await expect(page.locator('parker-studio')).toHaveAttribute(
      'data-copied',
      /KEY .projects_name_idx.*ENGINE=InnoDB;/s,
    )
    await expect(page.getByText('Open as new draft')).toHaveCount(0)
  })
for (const change of [false, true])
  test(change ? 'discards stale schema' : 'rejects missing definitions', async ({ page }) => {
    const studio = page.locator('parker-studio')
    await studio.evaluate((node, change) => {
      const host = node as import('../src').ParkerStudio
      const config = host.config
      const query = config?.queryFn
      if (!config || !query) throw Error()
      host.config = {
        ...config,
        dialect: 'mysql',
        queryFn: async (sql, params, options) => {
          if (sql.startsWith('SHOW CREATE')) {
            if (change) host.config = { ...config, databaseId: 'other' }
            host.dataset.requested = 'yes'
            return []
          }
          return query(sql, params, options)
        },
      }
    }, change)
    await expect(page.getByText('Field Notes 1', { exact: true })).toBeVisible()
    await open(page)
    await expect(studio).toHaveAttribute('data-requested', 'yes')
    if (change) await expect(page.getByRole('dialog')).toHaveCount(0)
    else await expect(page.getByRole('dialog')).toContainText('Table definitions unavailable')
    await expect(page.getByText('Copy schema SQL')).toHaveCount(0)
  })
