import { expect, type Page, test } from '@playwright/test'

// Opens the console after showing the first of the given [schema, table] pairs.
async function openEditor(page: Page, tables: string[][]) {
  await page.goto('/')
  await page.locator('parker-studio').evaluate((node, tables) => {
    Object.assign(node, {
      config: {
        dialect: 'postgresql',
        databaseId: 'catalog',
        queryFn: async (sql: string) => {
          const page = sql.match(/information_schema\.tables .* LIMIT (\d+) OFFSET (\d+)/)
          if (page)
            return tables
              .slice(Number(page[2]), Number(page[2]) + Number(page[1]))
              .map(([ns, entity]) => ({ ns, entity, kind: 'BASE TABLE' }))
          if (sql.includes('information_schema.columns'))
            return [{ field: 'payload_text', dtype: 'text', nullable: 'YES', pk: 0 }]
          return [{ payload_text: 'First row' }]
        },
      },
    })
  }, tables)
  await expect(page.getByText('First row')).toBeVisible({ timeout: 30000 })
  await page.getByText('SQL console', { exact: true }).click()
}

// CodeMirror ignores Enter for the first 75 ms after the list opens, to avoid accidental picks.
async function accept(page: Page, name: string) {
  await expect(page.getByRole('option', { name, exact: true })).toBeVisible()
  await page.waitForTimeout(150)
  await page.keyboard.press('Enter')
}

async function complete(page: Page, text: string) {
  await page.keyboard.press('Escape')
  await page.locator('.cm-content').fill('')
  await page.keyboard.type(text)
  return page.locator('.cm-completionLabel')
}

test('opens quickly on a very large catalog and completes its names', async ({ page }) => {
  const tables = Array.from({ length: 113000 }, (_, i) => ['public', `tbl_${100000 + i}`])
  tables.push(['public', 'Zulu'])
  await openEditor(page, tables)
  // Building a completion tree for every name took longer than the default timeout.
  await expect(page.locator('.cm-content')).toBeVisible()

  await expect(await complete(page, 'SELECT * FROM tbl_21299')).toHaveText(
    Array.from({ length: 10 }, (_, i) => `tbl_${212990 + i}`),
  )
  await page.keyboard.type('9')
  await expect(page.locator('.cm-completionLabel')).toHaveText(['tbl_212999'])
  await expect((await complete(page, 'SELECT tbl_100000.pay')).first()).toHaveText('payload_text')
  await expect((await complete(page, 'SELECT * FROM "Zu')).first()).toHaveText('"Zulu"')
  await complete(page, 'SELECT * FROM zul')
  await accept(page, 'Zulu')
  await expect(page.locator('.cm-content')).toHaveText('SELECT * FROM "Zulu"')
  await expect(await complete(page, 'SELEC')).toContainText(['select'])
})

test('matches anywhere in a name and keeps columns of the open table', async ({ page }) => {
  await openEditor(page, [
    ['public', 'daily_events'],
    ['public', 'teams'],
    ['reporting', 'daily_events'],
  ])
  await expect(await complete(page, 'SELECT * FROM even')).toContainText(['daily_events'])
  // A same-named table in another schema must not hide the columns.
  await expect((await complete(page, 'SELECT daily_events.pay')).first()).toHaveText('payload_text')
})

test('finds quoted and repeated names in a large catalog', async ({ page }) => {
  const tables = Array.from({ length: 2100 }, (_, i) => ['public', `tbl_${1000 + i}`])
  // Every tenant schema repeats the same table, which must count as one match.
  for (let i = 0; i < 150; i++) tables.push([`tenant_${100 + i}`, 'users'])
  tables.push(['zoo', 'users_archive'], ['zoo', 'order items'], ['zoo', 'order-lines'])
  await openEditor(page, tables)
  await expect(await complete(page, 'SELECT * FROM users')).toContainText([
    'users',
    'users_archive',
  ])
  await expect(await complete(page, 'SELECT * FROM "order it')).toHaveText(['"order items"'])
  await expect(await complete(page, 'SELECT * FROM "order-l')).toHaveText(['"order-lines"'])
  // An alias leads to the columns of the open table.
  await expect((await complete(page, 'SELECT * FROM tbl_1000 a WHERE a.pay')).first()).toHaveText(
    'payload_text',
  )
})

for (const size of [1, 2100])
  test(`completes a name with a dot among ${size} other tables`, async ({ page }) => {
    await openEditor(page, [
      ['public', 'sales.2026'],
      ...Array.from({ length: size }, (_, i) => ['public', `tbl_${1000 + i}`]),
    ])
    await expect(await complete(page, 'SELECT * FROM "sales.2')).toHaveText(['"sales.2026"'])
    await expect((await complete(page, 'SELECT "sales.2026".pay')).first()).toHaveText(
      'payload_text',
    )
    await complete(page, 'SELECT * FROM sale')
    await accept(page, 'sales.2026')
    await expect(page.locator('.cm-content')).toHaveText('SELECT * FROM "sales.2026"')
  })
