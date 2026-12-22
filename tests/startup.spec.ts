import { expect, type Page, test } from '@playwright/test'
import type { ParkerStudio } from '../src'

// A catalog of 5 views (a0-a4) followed by 595 tables (t005-t599), answered on demand.
type Host = {
  /** Every request by its short name, in order. */
  log: string[]
  /** Held requests, released by name. */
  held: Record<string, ((fail?: boolean) => void)[]>
  hold: string[]
  aborted: string[]
  errors: string[]
  /** Owner reported for the columns of the first table. */
  owner: string
  dropped: string[]
}
type Options = { hold?: string[]; owner?: string; batchSizes?: { tables: number } }

async function connect(page: Page, { hold = [], owner = 'a0', batchSizes }: Options = {}) {
  await page.goto('/')
  await page.locator('parker-studio').evaluate(
    (node, { hold, owner, batchSizes }) => {
      const host: Host = {
        log: [],
        held: {},
        hold,
        aborted: [],
        errors: [],
        owner,
        dropped: [],
      }
      Object.assign(window, { host })
      const names = Array.from({ length: 600 }, (_, i) =>
        i < 5 ? `a${i}` : `t${String(i).padStart(3, '0')}`,
      )
      const row = (name: string) => ['main', name, name.startsWith('a') ? 'VIEW' : 'BASE TABLE']
      const column = ['id', 'int', 'NO', null, 1]
      function answer(sql: string, params: unknown[]): [string, unknown[][]] {
        if (sql.includes('AS owner_name'))
          return ['first columns', [[...column, null, null, null, null, 'main', host.owner]]]
        if (sql.includes('information_schema.columns')) return [`columns ${params[1]}`, [column]]
        if (sql.includes('information_schema.tables')) {
          const listed = names.filter((name) => !host.dropped.includes(name))
          if (sql.includes('AND table_name=?'))
            return [
              `lookup ${params[1]}`,
              listed.includes(String(params[1])) ? [row(String(params[1]))] : [],
            ]
          const [, size, offset] = /LIMIT (\d+) OFFSET (\d+)/.exec(sql) ?? []
          return [
            `catalog ${offset}`,
            listed.slice(Number(offset), Number(offset) + Number(size)).map(row),
          ]
        }
        if (sql.includes('information_schema.statistics'))
          return ['indexes', [['a0_index', 'id', 0]]]
        const table = /FROM `main`\.`(\w+)`/.exec(sql)?.[1] ?? ''
        return [`rows ${table}`, [[`${table} row`]]]
      }
      Object.assign(node, {
        config: {
          dialect: 'mariadb',
          databaseId: 'startup',
          batchSizes,
          features: { columnPreload: false },
          onError: (error: Error) => host.errors.push(error.message),
          queryFn: async (sql: string, params: unknown[], { signal }: { signal: AbortSignal }) => {
            const [name, result] = answer(sql, params)
            host.log.push(name)
            if (host.hold.includes(name)) {
              signal.addEventListener('abort', () => host.aborted.push(name))
              const fail = await new Promise<boolean | undefined>((resolve) => {
                host.held[name] ??= []
                host.held[name].push(resolve)
              })
              if (fail) throw Error(`Fixture failed: ${name}`)
            }
            return result
          },
        },
      })
    },
    { hold, owner, batchSizes },
  )
}

const read = <K extends keyof Host>(page: Page, key: K) =>
  page.evaluate((key) => (window as unknown as { host: Host }).host[key], key) as Promise<Host[K]>
const update = (page: Page, patch: Partial<Host>) =>
  page.evaluate((patch) => Object.assign((window as unknown as { host: Host }).host, patch), patch)
async function release(page: Page, name: string, fail = false) {
  await expect.poll(async () => (await read(page, 'log')).includes(name)).toBe(true)
  await page.evaluate(
    ({ name, fail }) => {
      const { host } = window as unknown as { host: Host }
      host.hold = host.hold.filter((held) => held !== name)
      for (const resolve of host.held[name]?.splice(0) ?? []) resolve(fail)
    },
    { name, fail },
  )
}
const restart = (page: Page) =>
  page.locator('parker-studio').evaluate((node: ParkerStudio) => node.refresh())
const table = (page: Page, name: string) =>
  page.locator(`parker-studio .rail [data-table="${name}"]`)
// Long lists render only nearby rows, so search for a distant table before clicking it.
async function pick(page: Page, name: string) {
  const search = page.getByLabel('Search tables')
  await search.fill(name)
  await table(page, name).click()
  await search.fill('')
}
const cell = (page: Page, name: string) => page.getByRole('gridcell', { name: `${name} row` })
const note = (page: Page) => page.locator('parker-studio .listing')

test('shows a usable sidebar before the catalog and the first columns finish', async ({ page }) => {
  await connect(page, { hold: ['catalog 0', 'catalog 250', 'first columns'] })
  // The columns do not wait for the catalog.
  await expect.poll(() => read(page, 'log')).toEqual(['catalog 0', 'first columns'])
  await expect(page.locator('.startup')).toBeVisible()
  await release(page, 'catalog 0')
  await expect(page.locator('.startup')).toHaveCount(0)
  await expect(page.locator('main .skeleton')).toBeVisible()
  await expect(table(page, 't249')).toBeAttached()
  await expect(note(page)).toHaveRole('status')
  await expect(note(page)).toHaveText('Loading the rest of the tables…')
  const search = page.getByLabel('Search tables')
  await search.fill('t599')
  await expect(page.getByText('No matches')).toHaveCount(0)
  await search.fill('')
  await release(page, 'first columns')
  await expect(cell(page, 'a0')).toBeVisible()
  await release(page, 'catalog 250')
  await expect(note(page)).toHaveCount(0)
  await expect(page.getByText('Tables (595)')).toBeVisible()
  expect(await read(page, 'log')).toEqual(['catalog 0', 'first columns', 'catalog 250', 'rows a0'])
  await search.fill('nothing')
  await expect(page.getByText('No matches')).toBeVisible()
})

for (const [name, owner, fail] of [
  ['names another table', 'a1', false],
  ['fails', 'a0', true],
] as const)
  test(`reads the columns again when the early read ${name}`, async ({ page }) => {
    await connect(page, { owner, hold: fail ? ['first columns'] : [] })
    if (fail) await release(page, 'first columns', true)
    await expect(cell(page, 'a0')).toBeVisible()
    expect(await read(page, 'log')).toContain('columns a0')
    await expect(page.getByRole('alert')).toBeEmpty()
    expect(await read(page, 'errors')).toEqual([])
  })

test('keeps the listed tables and retries after the rest fails', async ({ page }) => {
  await connect(page, { hold: ['catalog 250'] })
  await expect(cell(page, 'a0')).toBeVisible()
  await release(page, 'catalog 250', true)
  await expect(page.getByRole('alert')).toContainText('Fixture failed: catalog 250')
  await expect(note(page)).toContainText('The table list is incomplete.')
  await expect(table(page, 't249')).toBeAttached()
  await expect(cell(page, 'a0')).toBeVisible()
  await page.getByLabel('Search tables').fill('nothing')
  await expect(page.getByText('No matches')).toHaveCount(0)
  await page.getByLabel('Search tables').fill('')
  expect(await read(page, 'errors')).toEqual(['Fixture failed: catalog 250'])
  await page.getByRole('button', { name: 'Retry table list' }).click()
  await expect(page.getByText('Tables (595)')).toBeVisible()
  await expect(note(page)).toHaveCount(0)
  await expect(page.getByRole('alert')).toBeEmpty()
})

test('cancels the background listing on disconnect', async ({ page }) => {
  await connect(page, { hold: ['catalog 250'] })
  await expect(cell(page, 'a0')).toBeVisible()
  await page.locator('parker-studio').evaluate((node) => node.remove())
  await expect.poll(() => read(page, 'aborted')).toEqual(['catalog 250'])
})

test('keeps fixed catalog pages when the host sets a size', async ({ page }) => {
  await connect(page, { batchSizes: { tables: 200 }, hold: ['catalog 400'] })
  await expect(cell(page, 'a0')).toBeVisible()
  await release(page, 'catalog 400')
  await expect(page.getByText('Tables (595)')).toBeVisible()
  const log = await read(page, 'log')
  // 600 rows end on a page boundary, so one more read confirms the end.
  expect(log.filter((name) => name.startsWith('catalog'))).toEqual([
    'catalog 0',
    'catalog 200',
    'catalog 400',
    'catalog 600',
  ])
})

test('opens the last table before the catalog lists it', async ({ page }) => {
  await connect(page)
  await expect(page.getByText('Tables (595)')).toBeVisible()
  await pick(page, 't400')
  await expect(cell(page, 't400')).toBeVisible()
  // A list under the pointer would stay in place.
  await page.mouse.move(0, 0)
  await update(page, { log: [], hold: ['catalog 0', 'catalog 250'] })
  await restart(page)
  // The lookup does not wait for the first page either.
  await expect.poll(() => read(page, 'log')).toEqual(['catalog 0', 'columns t400', 'lookup t400'])
  await release(page, 'catalog 0')
  await expect(cell(page, 't400')).toBeVisible()
  await expect(page.locator('main .toolbar strong.mono')).toHaveText('t400')
  expect(await read(page, 'log')).toEqual([
    'catalog 0',
    'columns t400',
    'lookup t400',
    'catalog 250',
    'rows t400',
  ])
  await release(page, 'catalog 250')
  await expect(note(page)).toHaveCount(0)
  // The untouched sidebar shows the open table once it is listed.
  await expect(table(page, 't400')).toBeInViewport()
  await expect(table(page, 't400')).toHaveClass(/active/)

  // A table that no longer exists gives way to the first one.
  await update(page, { log: [], dropped: ['t400'] })
  await restart(page)
  await expect(cell(page, 'a0')).toBeVisible()
  expect(await read(page, 'log')).not.toContain('rows t400')
  await expect(page.getByRole('alert')).toBeEmpty()
})

for (const [stage, hold] of [
  ['its columns load', ['first columns']],
  ['it is being looked up', ['lookup t400']],
] as const)
  test(`a table picked while ${stage} wins`, async ({ page }) => {
    const lookup = hold[0].startsWith('lookup')
    await connect(page, { hold: lookup ? [] : [...hold] })
    if (lookup) {
      await expect(page.getByText('Tables (595)')).toBeVisible()
      await pick(page, 't400')
      await expect(cell(page, 't400')).toBeVisible()
      await update(page, { log: [], hold: [...hold] })
      await restart(page)
      await expect.poll(() => read(page, 'log')).toContain(hold[0])
    }
    await pick(page, 't007')
    await expect(cell(page, 't007')).toBeVisible()
    await release(page, hold[0])
    await expect(table(page, 't007')).toHaveClass(/active/)
    await expect(cell(page, 't007')).toBeVisible()
    await expect(cell(page, lookup ? 't400' : 'a0')).toHaveCount(0)
  })

test('keeps scroll, focus, search, checks and the open table while the list grows', async ({
  page,
}) => {
  await connect(page, { hold: ['catalog 250'] })
  await expect(cell(page, 'a0')).toBeVisible()
  await pick(page, 't007')
  await expect(cell(page, 't007')).toBeVisible()
  await page.getByLabel('Search tables').fill('0')
  await page.getByLabel('Select t009', { exact: true }).check()
  await expect(page.getByRole('button', { name: 'Clear selection' })).toBeVisible()
  // Views follow the tables, so the appended tables arrive above them.
  await table(page, 'a0').focus()
  const top = () => table(page, 'a0').evaluate((node) => node.getBoundingClientRect().top)
  await expect(table(page, 'a0')).toBeInViewport()
  const before = await top()
  await release(page, 'catalog 250')
  await expect(note(page)).toHaveCount(0)
  await expect(table(page, 'a0')).toBeFocused()
  expect(Math.abs((await top()) - before)).toBeLessThan(2)
  await expect(page.getByLabel('Search tables')).toHaveValue('0')
  await expect(page.getByLabel('Select t009', { exact: true })).toBeChecked()
  await expect(table(page, 't007')).toHaveClass(/active/)
})

test('opens a history entry once the list reaches it', async ({ page }) => {
  await connect(page)
  await expect(page.getByText('Tables (595)')).toBeVisible()
  await pick(page, 't400')
  await expect(cell(page, 't400')).toBeVisible()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(cell(page, 'a0')).toBeVisible()
  await update(page, { hold: ['catalog 250'] })
  await restart(page)
  await expect(cell(page, 'a0')).toBeVisible()
  const forward = page.getByRole('button', { name: 'Forward', exact: true })
  await forward.click()
  await expect(note(page)).toHaveText('Continuing when all tables are listed…')
  await release(page, 'catalog 250')
  await expect(cell(page, 't400')).toBeVisible()

  // Work started while waiting stays in place.
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(cell(page, 'a0')).toBeVisible()
  await update(page, { hold: ['catalog 250'] })
  await restart(page)
  await expect(cell(page, 'a0')).toBeVisible()
  await forward.click()
  await page.getByRole('button', { name: 'Sort by', exact: true }).click()
  await expect(page.locator('dialog')).toBeVisible()
  await release(page, 'catalog 250')
  await expect(note(page)).toHaveCount(0)
  await expect(cell(page, 'a0')).toBeVisible()
  await expect(page.locator('dialog')).toBeVisible()
})

test('looks the last table up only when the first page left it out', async ({ page }) => {
  await connect(page)
  await expect(page.getByText('Tables (595)')).toBeVisible()
  await pick(page, 't007')
  await expect(cell(page, 't007')).toBeVisible()
  await update(page, { log: [] })
  await restart(page)
  await expect(cell(page, 't007')).toBeVisible()
  await expect(note(page)).toHaveCount(0)
  expect((await read(page, 'log')).sort()).toEqual([
    'catalog 0',
    'catalog 250',
    'columns t007',
    'rows t007',
  ])
})

test('a failed background list leaves a loading section alone', async ({ page }) => {
  await connect(page, { hold: ['catalog 250', 'indexes'] })
  await expect(cell(page, 'a0')).toBeVisible()
  await page.getByRole('button', { name: 'Structure', exact: true }).click()
  await page.getByRole('button', { name: 'Indexes', exact: true }).click()
  await release(page, 'catalog 250', true)
  await expect(note(page)).toContainText('The table list is incomplete.')
  await release(page, 'indexes')
  await expect(page.getByText('a0_index')).toBeVisible()
})

test('an action that needs every table lists them again after a failure', async ({ page }) => {
  await connect(page, { hold: ['catalog 250'] })
  await expect(cell(page, 'a0')).toBeVisible()
  await release(page, 'catalog 250', true)
  await expect(note(page)).toContainText('The table list is incomplete.')
  await update(page, { hold: ['catalog 250'] })
  await page.getByRole('button', { name: 'Structure', exact: true }).click()
  await page.getByRole('button', { name: 'Create view', exact: true }).click()
  await release(page, 'catalog 250', true)
  await expect(note(page)).toContainText('The table list is incomplete.')
  await expect(page.locator('dialog')).toHaveCount(0)
  // Each failure is reported once, also when an action waited for the list.
  expect(await read(page, 'errors')).toHaveLength(2)
  await page.getByRole('button', { name: 'Create view', exact: true }).click()
  await expect(page.locator('dialog select option', { hasText: 't599' })).toBeAttached()
})

test('summarizes the schema only with the whole list', async ({ page }) => {
  await connect(page, { hold: ['catalog 250'] })
  await expect(cell(page, 'a0')).toBeVisible()
  await page.getByRole('button', { name: 'Tools', exact: true }).click()
  await page.getByRole('button', { name: 'Open database schema' }).click()
  await expect(page.locator('dialog pre')).toHaveCount(0)
  expect(await read(page, 'log')).not.toContain('columns t005')
  await release(page, 'catalog 250')
  await expect(page.locator('dialog pre')).toContainText('t599')
})

test('lists from the cache without an early read', async ({ page }) => {
  await connect(page)
  await expect(page.getByText('Tables (595)')).toBeVisible()
  await update(page, { log: [] })
  await page.getByRole('button', { name: 'SQL console', exact: true }).click()
  await page.getByRole('button', { name: 'Tables', exact: true }).click()
  await expect(cell(page, 'a0')).toBeVisible()
  expect(await read(page, 'log')).toEqual(['rows a0'])
})
