import { readFile } from 'node:fs/promises'
import { expect, type Page, test } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import type { Config, ParkerStudio } from '../src'
import { keyHost, serve, sqlHost } from './support/host'

// Run `pnpm build` first.
const setup = `
  CREATE TABLE public.items (id INTEGER PRIMARY KEY, label TEXT, quantity INTEGER);
  INSERT INTO public.items VALUES (1,'Alpha',10),(2,'Beta',30),(3,'Gamma',20),(4,'Delta',40),(5,'Epsilon',50);
  CREATE TABLE public.teams (id INTEGER PRIMARY KEY, name TEXT);
  INSERT INTO public.teams VALUES (1,'Design');
`
const click = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: true }).click()
const table = (page: Page, name: string) => page.locator(`aside [data-table*="${name}"]`)

function watch(page: Page) {
  const problems: string[] = []
  page.on('pageerror', (error) => problems.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text())
  })
  return problems
}

async function connect(page: Page, config: Config) {
  await page.locator('parker-studio').evaluate((node: ParkerStudio, settings) => {
    node.config = {
      endpoint: '/smoke/api',
      ...settings,
      onEvent: (event) => {
        if (event === 'ready') node.dataset.ready = String(Number(node.dataset.ready ?? 0) + 1)
      },
    }
  }, config)
}

async function save(page: Page, format: string) {
  await click(page, 'Export')
  await page.getByLabel('Format', { exact: true }).selectOption(format)
  const pending = page.waitForEvent('download')
  await click(page, 'Download')
  return readFile(await (await pending).path())
}

for (const dialect of ['postgresql', 'mysql', 'mariadb'] as const)
  test(`${dialect} workspace`, async ({ page }) => {
    const problems = watch(page)
    const host = sqlHost(setup)
    const studio = page.locator('parker-studio')
    const cells = page.getByRole('gridcell')
    const dialog = page.getByRole('dialog')
    const fill = (name: string, value: string) =>
      dialog.getByRole('textbox', { name, exact: true }).fill(value)
    try {
      await page.addInitScript(() => {
        Object.defineProperty(window, 'showSaveFilePicker', { value: undefined })
      })
      await serve(page, { main: host })

      await test.step('S1, S2 load the build and connect', async () => {
        await connect(page, { dialect, databaseId: 'main', pageSize: 2 })
        await expect(cells).toHaveText(['1', 'Alpha', '10', '2', 'Beta', '30'])
        await expect(studio).toHaveAttribute('data-ready', '1')
        await expect(page.locator('.startup')).toHaveCount(0)
      })
      await test.step('S3 switch tables and go back', async () => {
        await table(page, 'teams').click()
        await expect(cells).toHaveText(['1', 'Design'])
        await click(page, 'Back')
        await expect(cells).toContainText(['1', 'Alpha'])
      })
      await test.step('S4 page, filter, sort and clear', async () => {
        await click(page, 'Next')
        await expect(page.getByText('3–4')).toBeVisible()
        await expect(cells).toHaveText(['3', 'Gamma', '20', '4', 'Delta', '40'])
        await click(page, 'Filter')
        await page.getByLabel('Operator').selectOption('>')
        await page.getByPlaceholder('Value').fill('1')
        await click(page, 'Apply filters')
        await expect(cells).toHaveText(['2', 'Beta', '30', '3', 'Gamma', '20'])
        const quantity = page.getByRole('columnheader', { name: /^quantity/ })
        await quantity.getByRole('button').click()
        await expect(cells).toHaveText(['3', 'Gamma', '20', '2', 'Beta', '30'])
        await click(page, 'Clear')
        await expect(cells).toHaveText(['1', 'Alpha', '10', '3', 'Gamma', '20'])
        await click(page, 'Refresh schema')
        await expect(cells).toHaveText(['1', 'Alpha', '10', '2', 'Beta', '30'])
      })
      await test.step('S5 add, edit and delete a record', async () => {
        const stored = () => host.rows('SELECT * FROM public.items WHERE id NOT IN (1,2,3,4,5)')
        await click(page, 'Add record')
        await fill('id', '0')
        await fill('label', "O'Brien")
        await click(page, 'Save')
        await expect(cells).toHaveText(['0', "O'Brien", 'NULL', '1', 'Alpha', '10'])
        expect(stored()).toEqual([[0, "O'Brien", null]])
        await page.getByLabel('Select row 1', { exact: true }).check()
        await click(page, 'Edit')
        await fill('quantity', '7')
        await click(page, 'Save')
        await expect(cells).toHaveText(['0', "O'Brien", '7', '1', 'Alpha', '10'])
        expect(stored()).toEqual([[0, "O'Brien", 7]])
        await page.getByLabel('Select row 1', { exact: true }).check()
        await click(page, 'Delete')
        await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
        await expect(cells).toHaveText(['1', 'Alpha', '10', '2', 'Beta', '30'])
        expect(stored()).toEqual([])
        expect(host.rows('SELECT COUNT(*) FROM public.items')).toEqual([[5]])
      })
      await test.step('S6 inline edit', async () => {
        const start = host.statements.length
        await page.getByText('Alpha', { exact: true }).dblclick()
        await dialog.locator('textarea').fill('Alpha 2')
        await page.keyboard.press('Enter')
        await click(page, 'Save changes')
        await expect(page.getByText('Save changes')).toHaveCount(0)
        await expect(cells).toContainText(['1', 'Alpha 2', '10'])
        const writes = host.statements.slice(start).filter((sql) => sql.startsWith('UPDATE'))
        expect(writes).toHaveLength(1)
        expect(writes[0]).toMatch(/SET .label. = \S+ WHERE .id. = \S+$/)
        expect(host.rows('SELECT * FROM public.items WHERE id = 1')).toEqual([[1, 'Alpha 2', 10]])
      })
      await test.step('S8 structure', async () => {
        await click(page, 'Structure')
        const columns = page.getByRole('table', { name: 'Columns' })
        await expect(columns.getByRole('row').filter({ hasText: 'id' })).toContainText('PK')
        await expect(columns).toContainText('quantity')
        await expect(page.locator('.structure pre')).toContainText('CREATE TABLE')
        await click(page, 'Data')
      })
      await test.step('S9 export the page', async () => {
        await expect(cells).toHaveCount(6)
        expect(String(await save(page, 'CSV'))).toBe(
          'id,label,quantity\r\n1,Alpha 2,10\r\n2,Beta,30',
        )
        expect(JSON.parse(String(await save(page, 'JSON')))).toEqual({
          columns: ['id', 'label', 'quantity'],
          rows: [
            [1, 'Alpha 2', 10],
            [2, 'Beta', 30],
          ],
        })
        const sheet = strFromU8(unzipSync(await save(page, 'XLSX'))['xl/worksheets/sheet1.xml'])
        const text = [...sheet.matchAll(/<t [^>]*>([^<]*)<\/t>/g)].map((match) => match[1])
        expect(text).toEqual('id,label,quantity,1,Alpha 2,10,2,Beta,30'.split(','))
      })
      await test.step('S10 create and drop a table', async () => {
        const created = () =>
          host.rows("SELECT name FROM public.sqlite_master WHERE name = 'parts'").length
        await click(page, 'Create table')
        await fill('Table name', 'parts')
        await click(page, 'Preview SQL')
        expect(created()).toBe(0)
        await click(page, 'Confirm change')
        await expect(table(page, 'parts')).toHaveClass(/active/)
        expect(created()).toBe(1)
        await click(page, 'Structure')
        await click(page, 'Drop table')
        await expect(dialog.getByRole('button', { name: 'Confirm change' })).toBeDisabled()
        await dialog.getByRole('checkbox').check()
        expect(created()).toBe(1)
        await click(page, 'Confirm change')
        await expect(table(page, 'parts')).toHaveCount(0)
        expect(created()).toBe(0)
      })
      await test.step('S7 console', async () => {
        await click(page, 'SQL console')
        const editor = page.locator('.cm-content')
        await editor.fill('SELECT 41 + 1 AS answer')
        await click(page, 'Run')
        await expect(cells).toHaveText(['42'])
        await editor.fill('SELECT * FROM missing')
        await click(page, 'Run')
        await expect(page.getByRole('alert')).toContainText('no such table: missing')
        await editor.fill('SELECT 7 AS answer')
        await click(page, 'Run')
        await expect(cells).toHaveText(['7'])
        await expect(page.getByRole('alert')).toBeEmpty()
      })
      expect(problems).toEqual([])
    } finally {
      host.close()
    }
  })

test('S11 read-only mode offers and sends no writes', async ({ page }) => {
  const host = sqlHost(setup)
  try {
    await serve(page, { main: host })
    await connect(page, {
      dialect: 'postgresql',
      databaseId: 'main',
      features: { readOnly: true },
    })
    const cells = page.getByRole('gridcell')
    await expect(cells).toHaveCount(15)
    await page.getByLabel('Select row 1', { exact: true }).check()
    await expect(page.getByRole('button', { name: 'View', exact: true })).toBeVisible()
    const writes =
      /^(Add record|Edit|Delete|Duplicate|Import|Create table|Alter table|Create view|Drop table|Truncate table|SQL console|Open SQL)$/
    await expect(page.getByRole('button', { name: writes })).toHaveCount(0)
    await page.getByText('Alpha', { exact: true }).dblclick()
    await expect(page.getByRole('dialog').locator('input').first()).toHaveJSProperty(
      'readOnly',
      true,
    )
    await page.keyboard.press('Escape')
    await click(page, 'Structure')
    await expect(page.getByRole('table', { name: 'Columns' })).toBeVisible()
    await expect(page.locator('.structure pre')).toBeVisible()
    await expect(page.getByRole('button', { name: writes })).toHaveCount(0)
    expect(host.statements.filter((sql) => !/^\s*SELECT\b/i.test(sql))).toEqual([])
  } finally {
    host.close()
  }
})

for (const dialect of ['redis', 'valkey'] as const)
  test(`S12 ${dialect} workspace`, async ({ page }) => {
    const problems = watch(page)
    const host = keyHost({
      greeting: { type: 'string', value: 'hello', ttl: -1 },
      hash: { type: 'hash', value: ['field', 'hash value'], ttl: -1 },
      list: { type: 'list', value: ['list value'], ttl: -1 },
      set: { type: 'set', value: ['set value'], ttl: -1 },
      stream: { type: 'stream', value: [['1-0', ['field', 'stream value']]], ttl: -1 },
      zset: { type: 'zset', value: ['zset value', '1'], ttl: -1 },
    })
    await serve(page, { main: host })
    await connect(page, { dialect, databaseId: 'main' })
    const value = page.locator('main pre')
    const dialog = page.getByRole('dialog')
    await expect(value).toHaveText('hello')
    for (const kind of ['hash', 'list', 'set', 'stream', 'zset']) {
      await click(page, kind)
      await expect(page.locator('main strong')).toHaveText(kind)
      await expect(page.locator('main').getByRole('grid')).toContainText(`${kind} value`)
    }
    await click(page, 'New string')
    await dialog.getByPlaceholder('Key', { exact: true }).fill('fresh')
    await dialog.getByPlaceholder('Value', { exact: true }).fill('first')
    await click(page, 'Save')
    await expect(value).toHaveText('first')
    await click(page, 'Edit')
    await dialog.locator('textarea').fill('second')
    await click(page, 'Save')
    await expect(value).toHaveText('second')
    await click(page, 'TTL')
    await dialog.getByPlaceholder('Seconds').fill('90')
    await click(page, 'Save')
    await expect(page.locator('main')).toContainText('TTL 90s')
    expect(host.keys.get('fresh')).toEqual({ type: 'string', value: 'second', ttl: 90 })
    await click(page, 'Delete')
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(page.getByRole('button', { name: 'fresh', exact: true })).toHaveCount(0)
    expect(host.keys.has('fresh')).toBe(false)
    expect(problems).toEqual([])
  })

test('S13 drops rows from the previous database when switching during loading', async ({
  page,
}) => {
  const previous = sqlHost(setup.replaceAll('Alpha', 'Previous row'))
  const current = sqlHost(setup.replaceAll('Alpha', 'Current row'))
  let release = () => {}
  let reading = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const started = new Promise<void>((resolve) => {
    reading = resolve
  })
  let finished = () => {}
  const answered = new Promise<void>((resolve) => {
    finished = resolve
  })
  try {
    await serve(page, { previous, current }, async (databaseId, body) => {
      if (databaseId !== 'previous' || body.type !== 'query' || !body.sql.includes('"items"'))
        return
      reading()
      await held
      finished()
    })
    await connect(page, { dialect: 'postgresql', databaseId: 'previous' })
    await started
    await connect(page, { dialect: 'postgresql', databaseId: 'current' })
    await expect(page.getByText('Current row', { exact: true })).toBeVisible()
    release()
    await answered
    await click(page, 'Refresh data')
    await expect(page.getByText('Current row', { exact: true })).toBeVisible()
    await expect(page.getByText('Previous row', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('alert')).toBeEmpty()
  } finally {
    release()
    previous.close()
    current.close()
  }
})
