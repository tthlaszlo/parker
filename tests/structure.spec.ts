import { expect, type Page, type Route, test } from '@playwright/test'
import type { Dialect } from '../src'

type Read = { name: string; params: unknown[]; route: Route }

const key = (schema: string, table: string) => [schema, table, 'owner_fk', 'FOREIGN KEY', 'owner']
const reference = (schema: string, table: string) => [
  ...key(schema, table),
  ...['main', 'items', 'id', 'CASCADE', 'RESTRICT', null],
]

function answer(engine: Dialect, name: string): unknown[][] {
  const pg = engine === 'postgresql'
  if (name === 'columns') return [['id', 'integer', 'AUTO_INCREMENT']]
  if (name === 'constraints')
    return pg
      ? [['items_pkey', 'PRIMARY KEY (id)']]
      : [['main', 'items', 'PRIMARY', 'PRIMARY KEY', 'id', null, null, null, null, null, null]]
  if (name === 'indexes')
    return pg
      ? [['items_idx', 'CREATE INDEX items_idx ON items (id)', 'INDEX', 0]]
      : [['items_idx', 'INDEX', 'BTREE', 'id', null, 'A', null]]
  if (name === 'referencedBy')
    return pg ? [['main', 'children', 'FOREIGN KEY (owner)']] : [reference('main', 'children')]
  if (name === 'others') return [reference('archive', 'history')]
  if (name === 'rowSecurity') return [[0, 0]]
  if (name === 'ddl') return [['items', 'CREATE TABLE items']]
  return []
}

function classify(sql: string) {
  if (sql.startsWith('SHOW CREATE')) return 'ddl'
  if (sql.includes('pg_policies')) return 'policies'
  if (sql.includes('AS forced')) return 'rowSecurity'
  if (sql.includes('AS generation')) return 'columns'
  if (sql.includes('AS iname')) return 'indexes'
  if (sql.includes('k.table_schema<>')) return 'others'
  if (sql.includes('confrelid') || sql.includes('k.referenced_table_name=')) return 'referencedBy'
  return 'constraints'
}

/** Opens a table and holds every Structure read until the test answers it. */
async function open(page: Page, engine: Dialect) {
  const held: Read[] = []
  const failures: string[] = []
  page.on('pageerror', (error) => failures.push(error.message))
  await page.route('**/structure-test', async (route) => {
    const { sql, params } = route.request().postDataJSON()
    const reply = (result: unknown) => route.fulfill({ json: { ok: true, result } })
    if (sql.includes('information_schema.tables'))
      return reply(['items', 'other'].map((name) => ['main', name, 'BASE TABLE']))
    if (sql.includes('AS reference_info')) return reply([['id', 'integer', 'NO', null, 1, null, 1]])
    if (/pg_catalog|information_schema|^SHOW CREATE/.test(sql))
      held.push({ name: classify(sql), params, route })
    else await reply([[1]])
  })
  await page.goto('/')
  await page.locator('parker-studio').evaluate((node, dialect) => {
    Object.assign(node, {
      config: {
        dialect,
        databaseId: 'held',
        endpoint: '/structure-test',
        features: { readOnly: true },
        onError: (error: Error) => {
          ;(node as HTMLElement).dataset.errors =
            ((node as HTMLElement).dataset.errors ?? '') + error.message + ';'
        },
      },
    })
  }, engine)
  await page.getByRole('button', { name: 'Structure', exact: true }).click()
  const names = () => held.map((read) => read.name).sort()
  const take = (name: string) => {
    const index = held.findIndex((read) => read.name === name)
    if (index < 0) throw Error('No pending read: ' + name)
    return held.splice(index, 1)[0]
  }
  return {
    failures,
    held,
    names,
    release: (name: string) =>
      take(name).route.fulfill({ json: { ok: true, result: answer(engine, name) } }),
    fail: (name: string) =>
      take(name).route.fulfill({ json: { ok: false, error: { message: 'Declined ' + name } } }),
  }
}

const shared = ['columns', 'constraints', 'indexes', 'referencedBy']
const expected = {
  postgresql: [...shared, 'policies', 'rowSecurity'].sort(),
  mysql: [...shared, 'ddl'].sort(),
  mariadb: [...shared, 'ddl'].sort(),
}

for (const engine of ['postgresql', 'mysql', 'mariadb'] as const)
  test(`requests every ${engine} section at once and fills each one separately`, async ({
    page,
  }) => {
    const host = await open(page, engine)
    const region = (name: string) => page.getByRole('region', { name })
    const loading = (name: string) => region(name).getByRole('status')
    const ddl = region('DDL preview')
    await expect.poll(host.names).toEqual(expected[engine])

    await host.release('indexes')
    await expect(region('Indexes')).toContainText('items_idx')
    await expect(loading('Constraints')).toBeVisible()
    await expect(loading('Referenced by')).toBeVisible()
    await host.fail('referencedBy')
    await expect(region('Referenced by')).toContainText('Unavailable')
    await expect(loading('Constraints')).toBeVisible()
    await host.release('columns')
    await expect(page.getByRole('table', { name: 'Columns' })).toContainText('AUTO_INCREMENT')
    if (engine === 'postgresql') {
      // The preview needs three sections, and nothing else.
      await expect(loading('DDL preview')).toBeVisible()
      await host.release('constraints')
      await expect(ddl).toContainText('CONSTRAINT "items_pkey" PRIMARY KEY (id)')
      await expect(ddl).toContainText('CREATE INDEX items_idx')
      await expect(loading('Policies')).toBeVisible()
      await host.fail('rowSecurity')
      await host.release('policies')
      await expect(region('Policies')).toContainText('No policies')
    } else {
      await host.release('ddl')
      await expect(ddl).toContainText('CREATE TABLE items')
      await expect(loading('Constraints')).toBeVisible()
      await host.release('constraints')
    }
    await expect(region('Constraints')).toContainText('PRIMARY KEY')
    expect(
      await page
        .locator('.structure > .card')
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label'))),
    ).toEqual([
      null,
      'Constraints',
      'Indexes',
      'Referenced by',
      ...(engine === 'postgresql' ? ['Row level security', 'Policies'] : []),
      'DDL preview',
    ])
    expect(host.held).toEqual([])
    expect(host.failures).toEqual([])
  })

for (const leave of ['the view', 'the table', 'the connection'])
  test(`ignores late Structure answers after leaving ${leave}`, async ({ page }) => {
    const host = await open(page, 'postgresql')
    await expect.poll(host.names).toEqual(expected.postgresql)
    if (leave === 'the view') await page.getByRole('button', { name: 'Data', exact: true }).click()
    else if (leave === 'the table')
      await page.locator('aside button').filter({ hasText: 'other' }).click()
    else
      await page.locator('parker-studio').evaluate((node) => {
        const studio = node as import('../src').ParkerStudio
        if (studio.config) studio.config = { ...studio.config, databaseId: 'next' }
      })
    await expect(page.locator('.structure')).toHaveCount(0)
    await expect(page.getByRole('gridcell')).toHaveText('1')
    // Disconnecting aborts the requests themselves, so answering them may fail.
    await host.fail('constraints').catch(() => {})
    for (const name of host.names()) await host.release(name).catch(() => {})
    await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)))
    await expect(page.locator('.structure')).toHaveCount(0)
    await expect(page.locator('parker-studio')).not.toHaveAttribute('data-errors')
    expect(host.held).toEqual([])
    expect(host.failures).toEqual([])
  })

test('shares pending reads with a reopened Structure view', async ({ page }) => {
  const host = await open(page, 'postgresql')
  await expect.poll(host.names).toEqual(expected.postgresql)
  await page.getByRole('button', { name: 'Data', exact: true }).click()
  await expect(page.locator('.structure')).toHaveCount(0)
  await page.getByRole('button', { name: 'Structure', exact: true }).click()
  const structure = page.locator('.structure')
  await expect(structure.getByRole('status')).toHaveCount(6)
  // The closed view waits for the same answers but must neither render nor report them.
  await host.fail('indexes')
  await expect(page.getByRole('region', { name: 'Indexes' })).toContainText('Unavailable')
  for (const name of host.names()) await host.release(name)
  await expect(page.getByRole('region', { name: 'Constraints' })).toContainText('PRIMARY KEY')
  await expect(structure.getByRole('status')).toHaveCount(0)
  await expect(structure.locator('.card')).toHaveCount(7)
  await expect(page.locator('parker-studio')).toHaveAttribute('data-errors', 'Declined indexes;')
  expect(host.held).toEqual([])
  expect(host.failures).toEqual([])
})

test('searches other MariaDB databases only on request', async ({ page }) => {
  const host = await open(page, 'mariadb')
  await expect.poll(host.names).toEqual(expected.mariadb)
  const own = host.held.find((read) => read.name === 'referencedBy')
  expect(own?.params).toEqual(['main', 'items', 'main', 'main'])
  const references = page.getByRole('region', { name: 'Referenced by' })
  const search = references.getByRole('button', { name: 'Search other databases' })
  await host.release('referencedBy')
  await expect(references).toContainText('main.children')
  await expect(references).toContainText('Only the current database was searched.')
  expect(host.names()).not.toContain('others')

  // A failed search keeps the listed references and can be started again.
  await search.focus()
  await search.evaluate((node: HTMLElement) => {
    node.click()
    node.click()
  })
  await expect(references.getByRole('status')).toBeVisible()
  await expect(references).toBeFocused()
  await expect.poll(host.names).toContain('others')
  expect(host.names().filter((name) => name === 'others')).toHaveLength(1)
  await host.fail('others')
  await expect(references).toContainText('Unavailable')
  await expect(references).toContainText('main.children')
  await expect(references).toContainText('Only the current database was searched.')

  await search.click()
  await expect.poll(host.names).toContain('others')
  const others = host.held.find((read) => read.name === 'others')
  expect(others?.params).toEqual(['main', 'items', 'main', 'main'])
  await host.release('others')
  await expect(references).toContainText('archive.history')
  await expect(references.locator('.catalog-entry')).toHaveCount(2)
  await expect(references.locator('.bar span')).toHaveText('2')
  await expect(references).not.toContainText('Unavailable')
  await expect(references).not.toContainText('current database')
  await expect(search).toHaveCount(0)
  await expect(references).toBeFocused()
  expect(host.failures).toEqual([])
})
