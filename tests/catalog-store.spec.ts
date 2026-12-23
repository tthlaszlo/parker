import { expect, type Page, test } from '@playwright/test'
import type { CatalogSnapshot, ParkerStudio } from '../src'

type Options = {
  /** What the store holds before the studio opens. */
  stored?: unknown
  /** How the store behaves. Without `sync` or `async` it fails or hangs. */
  store?: 'sync' | 'async' | 'none' | 'throws' | 'rejects' | 'hangs' | 'slow'
  databaseId?: string
  hold?: string[]
  tables?: string[]
  columns?: Record<string, string[]>
  /** Listed as views. */
  views?: string[]
  /** Readable, but missing from the list. */
  unlisted?: string[]
  /** Requests that fail. */
  broken?: string[]
  /** Rows per table, which differ in every column but the name. */
  count?: number
}
type Host = {
  log: string[]
  writes: string[]
  errors: string[]
  held: Record<string, ((fail?: boolean) => void)[]>
  hold: string[]
  tables: string[]
  columns: Record<string, string[]>
  views: string[]
  broken: string[]
  loads: string[]
  saves: { scope: string; snapshot: CatalogSnapshot }[]
  /** Settles the slow store's load. */
  answer?: () => void
}

async function connect(page: Page, options: Options = {}) {
  await page.goto('/')
  await page.locator('parker-studio').evaluate((node, options) => {
    const {
      stored,
      store = 'sync',
      databaseId = 'shop',
      hold = [],
      tables = ['alpha', 'beta', 'gamma'],
      columns = {},
      views = [],
      unlisted = [],
      broken = [],
      count = 1,
    } = options
    const host: Host = {
      log: [],
      writes: [],
      errors: [],
      held: {},
      hold,
      tables,
      columns,
      views,
      broken,
      loads: [],
      saves: [],
    }
    Object.assign(window, { host })
    const names = (table: string) => host.columns[table] ?? ['id', 'name']
    const column = (name: string) => [name, 'int', 'NO', null, name === 'id' ? 1 : 0]
    function answer(sql: string, params: unknown[]): [string, unknown] {
      if (sql.includes('AS owner_name')) {
        const first = host.tables[0]
        const rows = names(first).map((name) => [
          ...column(name),
          null,
          null,
          null,
          null,
          'main',
          first,
        ])
        return ['first columns', rows]
      }
      if (sql.includes('information_schema.columns')) {
        const table = String(params[1])
        const known = host.tables.includes(table) || unlisted.includes(table)
        return [`columns ${table}`, known ? names(table).map(column) : []]
      }
      if (sql.includes('information_schema.tables')) {
        const row = (name: string) => [
          'main',
          name,
          host.views.includes(name) ? 'VIEW' : 'BASE TABLE',
        ]
        if (sql.includes('AND table_name=?'))
          return ['lookup', host.tables.filter((name) => name === params[1]).map(row)]
        const [, size, offset] = /LIMIT (\d+) OFFSET (\d+)/.exec(sql) ?? []
        const page = host.tables.slice(Number(offset), Number(offset) + Number(size))
        return [`catalog ${offset}`, page.map(row)]
      }
      const table = /(?:FROM|INTO|UPDATE|TABLE) `main`\.`(\w+)`/.exec(sql)?.[1] ?? ''
      if (!sql.startsWith('SELECT')) {
        host.writes.push(sql)
        return ['write', { columns: [], rows: [], rowCount: 1 }]
      }
      const selected = Array.from(sql.split(' FROM ')[0].matchAll(/`(\w+)`/g), (match) => match[1])
      const missing = selected.find((name) => !names(table).includes(name))
      if (missing || !(host.tables.includes(table) || unlisted.includes(table)))
        throw Error(`Unknown column ${missing}`)
      const value = (name: string, i: number) =>
        `${table}.${name}` + (i && name !== 'name' ? ` ${i + 1}` : '')
      const rows = Array.from({ length: count }, (_, i) => selected.map((name) => value(name, i)))
      return [`rows ${table}`, rows]
    }
    function describe(sql: string, params: unknown[]) {
      if (!sql.startsWith('SELECT')) return 'write'
      const table = /FROM `main`\.`(\w+)`/.exec(sql)?.[1]
      return table ? `rows ${table}` : answer(sql, params)[0]
    }
    const scope = ({ databaseId, dialect }: { databaseId: string; dialect: string }) =>
      `${dialect}/${databaseId}`
    const catalogStore = {
      load(given: { databaseId: string; dialect: 'mariadb' }) {
        host.loads.push(scope(given))
        if (store === 'throws') throw Error('secret load failure')
        if (store === 'rejects') return Promise.reject(Error('secret load failure'))
        if (store === 'hangs') return new Promise<undefined>(() => {})
        const data = stored as CatalogSnapshot | undefined
        if (store === 'slow')
          return new Promise<CatalogSnapshot | undefined>((resolve) => {
            host.answer = () => resolve(data)
          })
        return store === 'async' ? Promise.resolve(data) : data
      },
      save(given: { databaseId: string; dialect: 'mariadb' }, snapshot: CatalogSnapshot) {
        // As a real store would, fails for anything that is not plain data.
        host.saves.push({ scope: scope(given), snapshot: JSON.parse(JSON.stringify(snapshot)) })
        if (store === 'throws') throw Error('secret save failure')
        if (store === 'rejects') return Promise.reject(Error('secret save failure'))
        if (store === 'hangs') return new Promise<void>(() => {})
      },
    }
    Object.assign(node, {
      config: {
        dialect: 'mariadb',
        databaseId,
        catalogStore: store === 'none' ? undefined : catalogStore,
        features: { columnPreload: false },
        onError: (error: Error) => host.errors.push(error.message),
        queryFn: async (sql: string, params: unknown[]) => {
          const name = describe(sql, params)
          host.log.push(name)
          if (host.hold.includes(name)) {
            const fail = await new Promise<boolean | undefined>((resolve) => {
              host.held[name] ??= []
              host.held[name].push(resolve)
            })
            if (fail) throw Error(`Fixture failed: ${name}`)
          }
          if (host.broken.includes(name)) throw Error(`Fixture failed: ${name}`)
          return answer(sql, params)[1]
        },
      },
    })
  }, options)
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
const studio = (page: Page) => page.locator('parker-studio')
const table = (page: Page, name: string) =>
  page.locator(`parker-studio .rail [data-table="${name}"]`)
const cell = (page: Page, text: string) => page.getByRole('gridcell', { name: text, exact: true })
const rows = (name: string) =>
  ['id', 'name'].map((column, i) => [column, 'int', 'NO', null, i ? 0 : 1])
const snapshot = (
  tables = ['alpha', 'beta', 'gamma'],
  last = 'beta',
  columns: Record<string, unknown[][]> = { beta: rows('beta') },
) => ({
  version: 1,
  tables: tables.map((name) => ['main', name, 'BASE TABLE']),
  last: ['main', last, 'BASE TABLE'],
  columns: Object.entries(columns).map(([name, rows]) => ({ schema: 'main', name, rows })),
})
const saved = async (page: Page) => (await read(page, 'saves')).at(-1)?.snapshot
const settle = (page: Page) => page.waitForTimeout(800)

test('shows the stored catalog at once and needs one round trip for rows', async ({ page }) => {
  await connect(page, { stored: snapshot(), hold: ['catalog 0', 'columns beta'] })
  await expect(cell(page, 'beta.name')).toBeVisible()
  await expect(table(page, 'gamma')).toBeVisible()
  await expect(table(page, 'beta')).toHaveClass(/active/)
  await expect(page.locator('.listing')).toHaveText('Checking the saved table list…')
  // The list and the columns are still read, alongside the rows.
  expect(await read(page, 'log')).toEqual(['catalog 0', 'columns beta', 'rows beta'])
  // Nothing is stored until both have confirmed it.
  await settle(page)
  expect(await read(page, 'saves')).toEqual([])
  await release(page, 'catalog 0')
  await release(page, 'columns beta')
  await expect(page.locator('.listing')).toHaveCount(0)
  await expect.poll(() => saved(page)).toEqual(snapshot())
  expect((await read(page, 'log')).filter((name) => name.startsWith('rows'))).toHaveLength(1)
})

test('stores the catalog and opens the next visit from it', async ({ page }) => {
  await connect(page)
  await expect(cell(page, 'alpha.name')).toBeVisible()
  await table(page, 'beta').click()
  await expect(cell(page, 'beta.name')).toBeVisible()
  await table(page, 'gamma').click()
  await expect(cell(page, 'gamma.name')).toBeVisible()
  await expect
    .poll(async () => (await saved(page))?.columns.map((entry) => entry.name))
    .toEqual(['gamma', 'beta', 'alpha'])
  const stored = await saved(page)
  expect(stored?.last).toEqual(['main', 'gamma', 'BASE TABLE'])
  expect((await read(page, 'saves'))[0].scope).toBe('mariadb/shop')
  expect(JSON.stringify(stored)).not.toContain('gamma.name')

  await connect(page, { stored, store: 'async', hold: ['catalog 0', 'columns gamma'] })
  await expect(cell(page, 'gamma.name')).toBeVisible()
  await release(page, 'catalog 0')
  await release(page, 'columns gamma')
  // Another stored table is verified when it opens.
  await update(page, { hold: ['columns beta'], log: [] })
  await table(page, 'beta').click()
  await expect(cell(page, 'beta.name')).toBeVisible()
  expect(await read(page, 'log')).toEqual(['columns beta', 'rows beta'])
})

test('replaces a stale list and keeps checks, focus and the open table', async ({ page }) => {
  await connect(page, {
    stored: snapshot(['alpha', 'beta', 'gone', 'gamma']),
    tables: ['alpha', 'beta', 'gamma', 'new'],
    hold: ['catalog 0'],
  })
  await expect(cell(page, 'beta.name')).toBeVisible()
  await page.getByLabel('Select gamma', { exact: true }).check()
  await page.getByLabel('Select gone', { exact: true }).check()
  await table(page, 'alpha').focus()
  await release(page, 'catalog 0')
  await expect(table(page, 'new')).toBeVisible()
  await expect(table(page, 'gone')).toHaveCount(0)
  await expect(page.getByLabel('Select gamma', { exact: true })).toBeChecked()
  await expect(table(page, 'alpha')).toBeFocused()
  await expect(table(page, 'beta')).toHaveClass(/active/)
  await expect(page.locator('.rail strong', { hasText: 'Tables (1)' })).toBeVisible()
})

test('drops nothing before the real list confirms the tables', async ({ page }) => {
  await connect(page, {
    stored: snapshot(['alpha', 'beta', 'gone']),
    tables: ['alpha', 'beta'],
    hold: ['catalog 0'],
  })
  await expect(cell(page, 'beta.name')).toBeVisible()
  await page.getByLabel('Select alpha', { exact: true }).check()
  await page.getByLabel('Select gone', { exact: true }).check()
  await page.getByRole('button', { name: 'Drop', exact: true }).click()
  await settle(page)
  await expect(page.locator('dialog')).toHaveCount(0)
  await release(page, 'catalog 0')
  await expect(page.locator('dialog pre')).toHaveText('DROP TABLE `main`.`alpha`')
})

test('holds schema actions on the open table until the list confirms it', async ({ page }) => {
  await connect(page, { stored: snapshot(), hold: ['catalog 0'] })
  await expect(cell(page, 'beta.name')).toBeVisible()
  await page.getByRole('button', { name: 'Structure', exact: true }).click()
  await page.getByRole('button', { name: 'Drop table', exact: true }).click()
  await settle(page)
  await expect(page.locator('dialog')).toHaveCount(0)
  await release(page, 'catalog 0')
  await expect(page.locator('dialog pre')).toHaveText('DROP TABLE `main`.`beta`')
})

test('holds writes back until the columns are confirmed', async ({ page }) => {
  await connect(page, { stored: snapshot(), hold: ['columns beta'] })
  await expect(cell(page, 'beta.name')).toBeVisible()
  await page.getByRole('button', { name: 'Add record' }).click()
  await settle(page)
  await expect(page.locator('dialog')).toHaveCount(0)
  // The request waits for the confirmation.
  await release(page, 'columns beta')
  await expect(page.getByRole('dialog', { name: 'Add record' })).toBeVisible()
})

test('holds inline editing back until the columns are confirmed', async ({ page }) => {
  await connect(page, { stored: snapshot(), hold: ['columns beta'] })
  await expect(cell(page, 'beta.name')).toBeVisible()
  await cell(page, 'beta.name').dblclick()
  await settle(page)
  await expect(page.locator('.inline-editor')).toHaveCount(0)
  await release(page, 'columns beta')
  await expect(page.locator('.inline-editor')).toBeVisible()
  expect(await read(page, 'writes')).toEqual([])
})

test('takes over changed columns and keeps the selection, sort and filters', async ({ page }) => {
  await connect(page, {
    stored: snapshot(),
    columns: { beta: ['id', 'name', 'added'] },
    hold: ['columns beta'],
  })
  await expect(cell(page, 'beta.name')).toBeVisible()
  await expect(cell(page, 'beta.added')).toHaveCount(0)
  await page.getByRole('columnheader', { name: 'name' }).getByRole('button').click()
  await expect(page.getByRole('button', { name: 'Clear sorting name ↑' })).toBeVisible()
  await page.getByLabel('Select row 1', { exact: true }).check()
  await page.getByRole('button', { name: 'Filter', exact: true }).click()
  await page.getByLabel('Value').fill('unapplied')
  await release(page, 'columns beta')
  await expect(cell(page, 'beta.added')).toBeVisible()
  await expect(page.getByLabel('Select row 1', { exact: true })).toBeChecked()
  await expect(page.getByRole('button', { name: 'Clear sorting name ↑' })).toBeVisible()
  await expect(page.getByLabel('Value')).toHaveValue('unapplied')
  await expect(page.getByRole('alert')).toBeEmpty()
  await cell(page, 'beta.added').dblclick()
  await expect(page.locator('.inline-editor')).toBeVisible()
})

test('waits for an open dialog before changing the view', async ({ page }) => {
  await connect(page, {
    stored: snapshot(),
    columns: { beta: ['id', 'name', 'added'] },
    hold: ['columns beta'],
  })
  await expect(cell(page, 'beta.name')).toBeVisible()
  await page.getByRole('button', { name: 'Sort by', exact: true }).click()
  await release(page, 'columns beta')
  await settle(page)
  await expect(page.locator('dialog')).toBeVisible()
  await expect(cell(page, 'beta.added')).toHaveCount(0)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(cell(page, 'beta.added')).toBeVisible()
})

test('falls back without an error when stored columns break the rows query', async ({ page }) => {
  await connect(page, {
    stored: snapshot(),
    columns: { beta: ['id', 'title'] },
    hold: ['columns beta'],
  })
  await expect.poll(() => read(page, 'log')).toContain('rows beta')
  await settle(page)
  await expect(page.getByRole('alert')).toBeEmpty()
  await release(page, 'columns beta')
  await expect(cell(page, 'beta.title')).toBeVisible()
  await expect(page.getByRole('alert')).toBeEmpty()
  expect(await read(page, 'errors')).toEqual([])
})

test('gives way to the first table when the last one is gone', async ({ page }) => {
  await connect(page, { stored: snapshot(), tables: ['alpha', 'gamma'] })
  await expect(cell(page, 'alpha.name')).toBeVisible()
  await expect(table(page, 'beta')).toHaveCount(0)
  await expect(table(page, 'alpha')).toHaveClass(/active/)
  await expect(page.getByRole('alert')).toBeEmpty()
  expect(await read(page, 'errors')).toEqual([])
  await expect
    .poll(async () => (await saved(page))?.columns.map((entry) => entry.name))
    .toEqual(['alpha'])
})

test('keeps the stored list when listing fails and stores nothing', async ({ page }) => {
  await connect(page, { stored: snapshot(), hold: ['catalog 0'] })
  await expect(cell(page, 'beta.name')).toBeVisible()
  await release(page, 'catalog 0', true)
  await expect(page.getByRole('alert')).toContainText('Fixture failed: catalog 0')
  await expect(table(page, 'gamma')).toBeVisible()
  await settle(page)
  expect(await read(page, 'saves')).toEqual([])
})

const column = ['id', 'int', 'NO', null, 1]
const hostile: Record<string, unknown> = {
  'a string': 'alpha',
  null: null,
  'another version': { ...snapshot(), version: 2 },
  'no tables': { version: 1, columns: [] },
  'a numeric name': { ...snapshot(), tables: [['main', 1, 'BASE TABLE']] },
  'a NUL name': { ...snapshot(), tables: [['main', 'a\u00001\u0000', 'BASE TABLE']] },
  'an object column': { ...snapshot(undefined, 'beta', { beta: [[{}, 'int', 'NO', null, 1]] }) },
  'a short column': snapshot(undefined, 'beta', { beta: [['id']] }),
  'too many tables': snapshot(Array.from({ length: 20001 }, (_, i) => `t${i}`)),
  'too many entries': snapshot(
    undefined,
    'beta',
    Object.fromEntries(Array.from({ length: 26 }, (_, i) => [`t${i}`, [column]])),
  ),
}
for (const [name, stored] of Object.entries(hostile))
  test(`ignores a stored catalog with ${name}`, async ({ page }) => {
    await connect(page, { stored, hold: ['catalog 0'] })
    await expect.poll(() => read(page, 'log')).toEqual(['catalog 0', 'first columns'])
    await expect(page.locator('.startup')).toBeVisible()
    await release(page, 'catalog 0')
    await expect(cell(page, 'alpha.name')).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
  })

test('shows stored names as text', async ({ page }) => {
  const name = '<img src=x onerror="window.hacked=1">'
  await connect(page, { stored: snapshot([name, 'beta']), hold: ['catalog 0'] })
  await expect(cell(page, 'beta.name')).toBeVisible()
  await expect(page.locator('.rail img')).toHaveCount(0)
  await expect(page.locator('.rail').getByText(name)).toBeVisible()
})

for (const store of ['throws', 'rejects', 'hangs'] as const)
  test(`works with a store that ${store}`, async ({ page }) => {
    await connect(page, { store })
    await expect(cell(page, 'alpha.name')).toBeVisible()
    await table(page, 'gamma').click()
    await expect(cell(page, 'gamma.name')).toBeVisible()
    await expect.poll(async () => (await read(page, 'saves')).length).toBeGreaterThan(0)
    // Failures are reported once, without the host's own message.
    expect(await read(page, 'errors')).toEqual(
      store === 'hangs' ? [] : ['Catalog storage unavailable.'],
    )
  })

test('ignores a stored catalog that arrives after the real one', async ({ page }) => {
  await connect(page, { store: 'slow', stored: snapshot(['old'], 'old', {}) })
  await expect(cell(page, 'alpha.name')).toBeVisible()
  await page.evaluate(() => (window as unknown as { host: Host }).host.answer?.())
  await settle(page)
  await expect(table(page, 'old')).toHaveCount(0)
  await expect(cell(page, 'alpha.name')).toBeVisible()
})

test('opens the last table when the store answers before the list', async ({ page }) => {
  await connect(page, { store: 'slow', stored: snapshot(), hold: ['catalog 0', 'first columns'] })
  await expect.poll(() => read(page, 'log')).toEqual(['catalog 0', 'first columns'])
  await page.evaluate(() => (window as unknown as { host: Host }).host.answer?.())
  await expect(cell(page, 'beta.name')).toBeVisible()
  await expect(table(page, 'beta')).toHaveClass(/active/)
})

for (const [name, options] of [
  ['without a database ID', { databaseId: '' }],
  ['without a store', { store: 'none' }],
] as const)
  test(`stores nothing ${name}`, async ({ page }) => {
    await connect(page, { ...options, stored: snapshot() })
    await expect(cell(page, 'alpha.name')).toBeVisible()
    await settle(page)
    expect(await read(page, 'loads')).toEqual([])
    expect(await read(page, 'saves')).toEqual([])
    expect(await page.evaluate(() => localStorage.length + sessionStorage.length)).toBe(0)
  })

test('leaves a long list out and still opens the last table at once', async ({ page }) => {
  const tables = Array.from({ length: 20001 }, (_, i) => `t${i}`)
  await connect(page, { tables })
  await expect(cell(page, 't0.name')).toBeVisible()
  await expect.poll(async () => (await saved(page))?.columns.length).toBe(1)
  const stored = await saved(page)
  expect(stored?.tables).toEqual([])
  expect(stored?.last).toEqual(['main', 't0', 'BASE TABLE'])

  await connect(page, { tables, stored, hold: ['catalog 0', 'columns t0'] })
  await expect(cell(page, 't0.name')).toBeVisible()
  expect(await read(page, 'log')).toEqual(['catalog 0', 'columns t0', 'rows t0'])
  await release(page, 'catalog 0')
  await expect(table(page, 't1')).toBeAttached()
  await expect(table(page, 't0')).toHaveClass(/active/)
  await release(page, 'columns t0')
  await cell(page, 't0.name').dblclick()
  await expect(page.locator('.inline-editor')).toBeVisible()
})

test('keeps connections apart', async ({ page }) => {
  await connect(page)
  await expect(cell(page, 'alpha.name')).toBeVisible()
  // The save that is still pending belongs to the connection that is left.
  await studio(page).evaluate((node: ParkerStudio) => {
    if (node.config) node.config = { ...node.config, databaseId: 'other' }
  })
  await expect(cell(page, 'alpha.name')).toBeVisible()
  await expect.poll(async () => (await read(page, 'saves')).length).toBeGreaterThan(0)
  await settle(page)
  expect(await read(page, 'loads')).toEqual(['mariadb/shop', 'mariadb/other'])
  expect((await read(page, 'saves')).map((save) => save.scope)).toEqual(['mariadb/other'])
})

test('empties the store before the schema may change', async ({ page }) => {
  await connect(page)
  await expect(cell(page, 'alpha.name')).toBeVisible()
  await expect.poll(async () => (await read(page, 'saves')).length).toBe(1)
  await update(page, { hold: ['write'] })
  await page.getByRole('button', { name: 'SQL console', exact: true }).click()
  await page.locator('.cm-content').fill('DROP TABLE gamma')
  await page.getByRole('button', { name: 'Run all', exact: true }).click()
  await expect.poll(async () => saved(page)).toEqual({ version: 1, tables: [], columns: [] })
  // A list read while the statement runs is not stored either.
  await page.getByRole('button', { name: 'Tables', exact: true }).click()
  await expect(cell(page, 'alpha.name')).toBeVisible()
  await settle(page)
  expect((await read(page, 'saves')).length).toBe(2)
  expect(await read(page, 'loads')).toHaveLength(1)
})

test('bypasses the store on refresh and reads it again after reset', async ({ page }) => {
  await connect(page, { stored: snapshot(), tables: ['alpha', 'beta'] })
  await expect(cell(page, 'beta.name')).toBeVisible()
  await page.getByRole('button', { name: 'Refresh schema' }).click()
  await expect(cell(page, 'beta.name')).toBeVisible()
  expect(await read(page, 'loads')).toHaveLength(1)
  await studio(page).evaluate((node: ParkerStudio) => node.refresh())
  await expect(cell(page, 'beta.name')).toBeVisible()
  expect(await read(page, 'loads')).toHaveLength(1)
  await studio(page).evaluate((node: ParkerStudio) => node.reset())
  await expect(cell(page, 'beta.name')).toBeVisible()
  await expect.poll(() => read(page, 'loads')).toHaveLength(2)
  await page.getByRole('button', { name: 'Tools', exact: true }).click()
  await page.getByRole('button', { name: 'Reset studio state' }).click()
  await page
    .getByRole('dialog', { name: 'Reset studio state' })
    .getByRole('button', { name: 'Reset studio state' })
    .click()
  await expect.poll(() => read(page, 'loads')).toHaveLength(3)
})

test('never writes with stored columns after both reads have failed', async ({ page }) => {
  await connect(page, {
    stored: snapshot(),
    columns: { beta: ['id', 'name', 'added'] },
    broken: ['columns beta'],
  })
  await expect(cell(page, 'beta.name')).toBeVisible()
  await update(page, { broken: ['columns beta', 'rows beta'] })
  await page.getByRole('button', { name: 'Refresh data' }).click()
  await expect(page.getByRole('alert')).toContainText('Fixture failed: rows beta')
  await update(page, { broken: ['columns beta'] })
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(cell(page, 'beta.name')).toBeVisible()
  await page.getByRole('button', { name: 'Add record' }).click()
  await expect(page.getByRole('alert')).toContainText('Fixture failed: columns beta')
  await expect(page.locator('dialog')).toHaveCount(0)
  await update(page, { broken: [] })
  await page.getByRole('button', { name: 'Add record' }).click()
  await expect(cell(page, 'beta.added')).toBeVisible()
  await expect(page.locator('dialog')).toHaveCount(0)
})

test('asks before deleting only once the key is confirmed', async ({ page }) => {
  await connect(page, { stored: snapshot(), count: 2, hold: ['columns beta'] })
  await page.getByLabel('Select row 1', { exact: true }).check()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await settle(page)
  await expect(page.locator('dialog')).toHaveCount(0)
  await release(page, 'columns beta')
  await page.locator('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await expect
    .poll(() => read(page, 'writes'))
    .toEqual(['DELETE FROM `main`.`beta` WHERE `id` = ?'])
})

test('deletes by the real key when the stored one is wrong', async ({ page }) => {
  const wrong = [
    ['id', 'int', 'NO', null, 0],
    ['name', 'int', 'NO', null, 1],
  ]
  await connect(page, {
    stored: snapshot(undefined, 'beta', { beta: wrong }),
    count: 2,
    hold: ['columns beta'],
  })
  await page.getByLabel('Select row 2', { exact: true }).check()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await release(page, 'columns beta')
  await expect.poll(async () => (await read(page, 'log')).slice(-1)).toEqual(['rows beta'])
  await expect(page.getByLabel('Select row 2', { exact: true })).toBeChecked()
  await expect(page.locator('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.locator('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await expect
    .poll(() => read(page, 'writes'))
    .toEqual(['DELETE FROM `main`.`beta` WHERE `id` = ?'])
})

test('drops a selection that the real columns make ambiguous', async ({ page }) => {
  await connect(page, {
    stored: snapshot(undefined, 'beta', { beta: [['name', 'int', 'NO', null, 0]] }),
    count: 2,
    hold: ['columns beta'],
  })
  await page.getByLabel('Select row 2', { exact: true }).check()
  await release(page, 'columns beta')
  await expect(cell(page, 'beta.id 2')).toBeVisible()
  await expect(page.locator('[role=gridcell] input:checked, .viewport input:checked')).toHaveCount(
    0,
  )
})

test('says that an action waits and gives it up when the user moves on', async ({ page }) => {
  await connect(page, { stored: snapshot(), hold: ['columns beta'] })
  await expect(cell(page, 'beta.name')).toBeVisible()
  const note = page.locator('main').getByRole('status')
  await page.getByRole('button', { name: 'Add record' }).click()
  await expect(note).toHaveText('Continuing when the saved table details are confirmed…')
  await page.getByLabel('Search tables').click()
  await expect(note).toHaveCount(0)
  await release(page, 'columns beta')
  await settle(page)
  await expect(page.locator('dialog')).toHaveCount(0)
  await page.getByRole('button', { name: 'Add record' }).click()
  await expect(page.getByRole('dialog', { name: 'Add record' })).toBeVisible()
})

test('takes editing away when the table has become a view', async ({ page }) => {
  await connect(page, { stored: snapshot(), views: ['beta'], hold: ['catalog 0'] })
  await expect(page.getByRole('button', { name: 'Add record' })).toBeVisible()
  await page.getByLabel('Select beta', { exact: true }).check()
  await page.getByLabel('Select alpha', { exact: true }).check()
  await release(page, 'catalog 0')
  await expect(page.getByRole('button', { name: 'Add record' })).toHaveCount(0)
  await expect(cell(page, 'beta.name')).toBeVisible()
  await page.getByRole('button', { name: 'Drop', exact: true }).click()
  await expect(page.locator('dialog pre')).toHaveText('DROP TABLE `main`.`alpha`')
})

test('leaves a readable table that the list does not have', async ({ page }) => {
  await connect(page, {
    stored: snapshot(['other', 'alpha'], 'other', { other: rows('other') }),
    unlisted: ['other'],
    hold: ['catalog 0'],
  })
  await expect(cell(page, 'other.name')).toBeVisible()
  await release(page, 'catalog 0')
  await expect(cell(page, 'alpha.name')).toBeVisible()
  await expect(table(page, 'alpha')).toHaveClass(/active/)
})

test('leaves a vanished table that was opened from the stored list', async ({ page }) => {
  await connect(page, {
    stored: snapshot(['alpha', 'beta', 'gone']),
    tables: ['alpha', 'beta'],
    hold: ['catalog 0'],
  })
  await expect(cell(page, 'beta.name')).toBeVisible()
  await table(page, 'gone').click()
  await expect(page.getByRole('alert')).not.toBeEmpty()
  await release(page, 'catalog 0')
  await expect(cell(page, 'alpha.name')).toBeVisible()
  await expect(page.getByRole('alert')).toBeEmpty()
})

test('keeps stored columns of tables that were not opened again', async ({ page }) => {
  const stored = snapshot(undefined, 'beta', { beta: rows('beta'), gamma: rows('gamma') })
  await connect(page, { stored })
  await expect.poll(() => saved(page)).toEqual(stored)
})

test('offers filter columns with their real types', async ({ page }) => {
  const old = rows('beta').map(([name, , ...rest]) => [name, 'text', ...rest])
  await connect(page, {
    stored: snapshot(undefined, 'beta', { beta: old }),
    hold: ['columns beta'],
  })
  await expect(cell(page, 'beta.name')).toBeVisible()
  await page.getByRole('button', { name: 'Filter', exact: true }).click()
  await release(page, 'columns beta')
  await expect.poll(async () => (await read(page, 'log')).slice(-1)).toEqual(['rows beta'])
  await expect(cell(page, 'beta.name')).toBeVisible()
  await page.getByRole('button', { name: 'Column', exact: true }).click()
  await expect(page.locator('.column-picker [role=option]').first()).toHaveText('idint')
})

test('stores nothing after the element is removed', async ({ page }) => {
  await connect(page)
  await expect(cell(page, 'alpha.name')).toBeVisible()
  await studio(page).evaluate((node) => node.remove())
  await settle(page)
  expect(await read(page, 'saves')).toEqual([])
})
