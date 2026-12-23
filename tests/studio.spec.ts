import { expect, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
})
test('virtualizes and pages rows', async ({ page }) => {
  await expect(page.getByText('Field Notes 1', { exact: true })).toBeVisible()
  expect(await page.getByRole('row').count()).toBeLessThan(50)
  await page.getByRole('button', { name: 'Next' }).click()
  await expect(page.getByText('51–100')).toBeVisible()
  await page.getByText('Structure', { exact: true }).click()
  await expect(page.getByRole('table', { name: 'Columns' })).toContainText('PK')
})
test('deleting the last page returns to the preceding range', async ({ page }) => {
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('1–50')
  await page.getByLabel('Limit', { exact: true }).fill('1')
  await page.getByLabel('Offset', { exact: true }).fill('239')
  await click('Apply')
  await expect(page.getByText('240–240')).toBeVisible()
  await page.getByLabel('Select row 1', { exact: true }).check()
  await click('Delete')
  await page.getByRole('dialog').getByText('Delete', { exact: true }).click()
  await expect(page.getByText('239–239')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled()
})

test('edits a row with explicit save', async ({ page }) => {
  await page.getByLabel('Select row 1', { exact: true }).check()
  await page.getByText('Edit', { exact: true }).click()
  await page.getByRole('textbox', { name: 'name', exact: true }).fill('Sample change')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByText('Sample change')).toBeVisible()
})
test('filters and runs a query', async ({ page }) => {
  await page.getByText('Filter', { exact: true }).click()
  await page.getByPlaceholder('Value').fill('42')
  await page.getByText('Apply').click()
  await expect(page.getByText('1–1', { exact: true })).toBeVisible()
  await page.getByText('SQL console', { exact: true }).click()
  await expect(page.locator('.cm-content')).toBeVisible()
  await page.getByText('Run', { exact: true }).click()
  await expect(page.getByText('result', { exact: true })).toBeVisible()
})
test('switches families and updates theme', async ({ page }) => {
  await page.getByLabel('Database', { exact: true }).selectOption('valkey')
  await expect(page.getByText('forest')).toBeVisible()
  await page.getByLabel('Theme', { exact: true }).selectOption('dark')
  await expect(page.locator('.studio')).toHaveAttribute('data-mode', 'dark')
  await page.getByLabel('Database', { exact: true }).selectOption('postgresql')
  await expect(page.getByText('Field Notes 1', { exact: true })).toBeVisible()
})
test('uses the HTTP contract in read-only mode', async ({ page }) => {
  const requests: string[] = []
  await page.route('**/fixture', async (route) => {
    const { version, databaseId, sql } = route.request().postDataJSON()
    expect(version).toBe(1)
    expect(databaseId).toBe('sandbox')
    requests.push(sql)
    const id = { pk: 1, field: 'id', dtype: 'integer', nullable: 'NO', default_value: null }
    // The first columns are read along with the catalog and name their table.
    const early = sql.includes('AS owner_name')
    const result = early
      ? [{ ...id, owner_schema: 'public', owner_name: 'items' }]
      : sql.includes('information_schema.tables')
        ? [{ entity: 'items', kind: 'BASE TABLE', ns: 'public' }]
        : sql.includes('information_schema.columns')
          ? [id]
          : [[732]]
    await route.fulfill({ json: { ok: true, result } })
  })
  await page.locator('parker-studio').evaluate((node) => {
    Object.assign(node, {
      config: {
        dialect: 'mysql',
        databaseId: 'sandbox',
        endpoint: '/fixture',
        pageSize: 17,
        features: { readOnly: true },
      },
    })
  })
  await expect(page.getByText('732', { exact: true })).toBeVisible()
  await expect(page.getByText('Add record')).toHaveCount(0)
  await expect(page.getByText('Console')).toHaveCount(0)
  expect(requests).toHaveLength(3)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('1–1')
  await expect(page.getByLabel('Limit', { exact: true })).toHaveValue('17')
  await click('Cancel')
  await click('Refresh data')
  await expect.poll(() => requests.length).toBe(4)
  expect(requests[3]).toBe(requests[2])
  await expect(page.getByText('732', { exact: true })).toBeVisible()
  await click('Refresh schema')
  await expect.poll(() => requests.length).toBe(7)
  // The last table is known by then, so its columns are read by name.
  expect([requests[4], requests[6]]).toEqual([requests[0], requests[2]])
  expect(requests[5]).toContain('c.table_name=?')
})
test('discards late results after a connection change', async ({ page }) => {
  await page.locator('parker-studio').evaluate(async (node) => {
    const studio = node as HTMLElement & { config: unknown }
    let complete: (data: unknown[]) => void = () => {}
    const slow = new Promise<unknown[]>((resolve) => {
      complete = resolve
    })
    let started = () => {}
    const ready = new Promise<void>((resolve) => {
      started = resolve
    })
    studio.config = {
      dialect: 'mysql',
      queryFn: () => {
        started()
        return slow
      },
    }
    await ready
    studio.config = { dialect: 'redis', commandFn: async () => ['0', []] }
    complete([])
  })
  await expect(page.getByText('No keys in this batch')).toBeVisible()
  await expect(page.getByText('No tables found.')).toHaveCount(0)
})
test('embeds the built distribution with lazy chunks', async ({ page }) => {
  const requests: string[] = []
  await page.route('**/preview/**', async (route) => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1)
    if (!name)
      return route.fulfill({
        contentType: 'text/html',
        body: `<parker-studio style="height:500px"></parker-studio><script type="module">
 import './index.js'
 document.querySelector('parker-studio').config={dialect:'redis',commandFn:async ([command])=>({SCAN:['0',['sample']],TYPE:'string',GET:'Built module loaded',TTL:-1})[command]}
 </script>`,
      })
    if (!/^[a-zA-Z0-9_-]+\.js$/.test(name)) return route.abort()
    requests.push(name)
    return route.fulfill({ path: 'dist/' + name, contentType: 'text/javascript' })
  })
  await page.goto('/preview/')
  await expect(page.getByText('Built module loaded')).toBeVisible()
  expect(requests.some((n) => n.startsWith('keys-'))).toBe(true)
  expect(requests.some((n) => /^(tables|console|editor|grid)-/.test(n))).toBe(false)
})
test('paginates collection values without fetching other keys', async ({ page }) => {
  await page.locator('parker-studio').evaluate((node) => {
    Object.assign(node, {
      config: {
        dialect: 'redis',
        commandFn: async ([command, , cursor]: string[]) => {
          if (command === 'SCAN') return ['0', ['sample']]
          if (command === 'TYPE') return 'hash'
          if (command === 'TTL') return -1
          return cursor === '0' ? ['17', ['a', 'one']] : ['0', ['b', 'two']]
        },
      },
    })
  })
  await page.getByText('Next batch').click()
  await expect(page.locator('main').getByRole('gridcell')).toHaveText(['b', 'two'])
  await expect(page.getByText('Next batch')).toHaveCount(0)
})

test('keeps the selection gutter aligned and selects only the current page', async ({ page }) => {
  const first = page.getByRole('row').nth(1)
  await expect(first).toContainText('Field Notes 1')
  const box = await first.getByRole('checkbox').boundingBox()
  const cell = await first.getByRole('gridcell').first().boundingBox()
  if (!box || !cell) throw Error('Missing grid cells')
  expect(Math.abs(box.y + box.height / 2 - cell.y - cell.height / 2)).toBeLessThan(4)
  await page.getByLabel('Select page').check()
  await expect(page.getByText('50 selected')).toBeVisible()
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(page.getByText('51–100')).toBeVisible()
  await expect(page.getByLabel('Select page')).not.toBeChecked()
})

test('navigates table history and toggles the rail', async ({ page }) => {
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('teams')
  await expect(page.getByText('Engineering')).toBeVisible()
  await click('Back')
  await expect(page.getByText('Field Notes 1', { exact: true })).toBeVisible()
  await click('Forward')
  await expect(page.getByText('Engineering')).toBeVisible()
  await click('Toggle sidebar')
  await expect(page.locator('aside')).toBeHidden()
  await click('Toggle sidebar')
  await click('Settings')
  await page.getByLabel('Compact rows').check()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('row').first()).toHaveCSS('height', '28px')
  await click('Tools')
  await click('Open database schema')
  await expect(page.getByRole('dialog').locator('pre')).toContainText('projects')
})

test('reorders columns, sorts and clears inline filters', async ({ page }) => {
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('Columns')
  await page.getByRole('button', { name: 'Move down' }).first().click()
  await click('Apply')
  await expect(page.getByRole('columnheader').first()).toContainText('name')
  await click('Next')
  await expect(page.getByText('51–100')).toBeVisible()
  await click('Sort by')
  await page.getByLabel('Direction').selectOption('Descending')
  await click('Apply')
  await expect(page.getByRole('gridcell').first()).toHaveText('Ember 240')
  await click('Next')
  await expect(page.getByText('51–100')).toBeVisible()
  await click('Filter')
  await page.getByPlaceholder('Value').fill('2')
  await click('Apply filters')
  await expect(page.getByText('Atlas 2', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Filter · 1' })).toHaveAttribute(
    'aria-expanded',
    'true',
  )
  await click('Clear')
  await expect(page.getByRole('gridcell').first()).toHaveText('Ember 240')
})

test('loads PostgreSQL metadata on demand and manages session snippets', async ({ page }) => {
  await page.getByLabel('Database', { exact: true }).selectOption('postgresql')
  await page.getByText('Enums', { exact: true }).click()
  await page.getByRole('button', { name: 'project_status' }).click()
  await expect(page.getByRole('dialog')).toContainText('Active, Draft, Archived')
  await page.keyboard.press('Escape')
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('SQL console')
  await expect(page.locator('.cm-content')).toBeVisible()
  await click('Explain')
  await expect(page.getByText('Sample query plan')).toBeVisible()
  await page.getByText('Request SQL').click()
  await expect(page.locator('.output code')).toHaveText('EXPLAIN SELECT 1')
  await click('Save snippet')
  await page.getByLabel('Folder/name').fill('sample')
  await click('Save')
  await click('New snippet')
  await page.getByLabel('Search snippets').fill('sam')
  await click('sample')
  await click('Run all')
  await expect(page.getByText('result', { exact: true })).toBeVisible()
  await click('Delete snippet')
  await click('Delete')
  await expect(page.getByRole('button', { name: 'sample', exact: true })).toHaveCount(0)
})

test('counts only on request and restores console drafts after browsing', async ({ page }) => {
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await expect(page.getByText('1–50', { exact: true })).toBeVisible()
  await expect(page.getByText('of 240')).toHaveCount(0)
  await click('Settings')
  await page.getByLabel('Show total row count').check()
  await page.keyboard.press('Escape')
  await expect(page.getByText('of 240')).toBeVisible()
  await click('SQL console')
  const editor = page.locator('.cm-content')
  await editor.fill('SELECT 42')
  await page.getByLabel('Parameters (JSON)').fill('[42]')
  await click('Tables')
  await expect(page.getByText('of 240')).toBeVisible()
  await click('SQL console')
  await expect(editor).toContainText('SELECT 42')
  await expect(page.getByLabel('Parameters (JSON)')).toHaveValue('[42]')
})

test('labels console settings and restores queries from the history menu', async ({ page }) => {
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('SQL console')
  const editor = page.locator('.cm-content')
  const params = page.getByLabel('Parameters (JSON)')
  await expect(page.locator('.parameters')).toContainText('Parameters (JSON)')
  await expect(params).toHaveAccessibleDescription(/Placeholder values in order/)
  const settings = page.locator('.preferences')
  await expect(settings.getByText('Font size', { exact: true })).toBeVisible()
  await expect(settings.getByText('Keybindings', { exact: true })).toBeVisible()
  await expect(settings.getByLabel('Font size')).toContainText('13 px')
  const menu = page.getByRole('dialog', { name: 'History' })
  await click('History')
  await expect(menu).toContainText('Queries and commands you run appear here.')
  await page.keyboard.press('Escape')
  await editor.fill('SELECT 1')
  await click('Run')
  await expect(page.locator('.output')).toContainText('Rows:')
  await editor.fill('SELECT 42')
  await params.fill('[42]')
  await click('History')
  await menu.getByRole('button', { name: 'SELECT 1', exact: true }).click()
  await expect(menu).toHaveCount(0)
  await expect(editor).toHaveText('SELECT 1')
  await expect(params).toHaveValue('[]')
})

test('switches tables in place and cancels stale grid loads', async ({ page }) => {
  const studio = page.locator('parker-studio')
  await studio.evaluate((node) => {
    const host = node as import('../src').ParkerStudio
    const config = host.config
    const query = config?.queryFn
    if (!config || !query) throw Error('Missing fixture')
    host.config = {
      ...config,
      queryFn: async (sql, params, options) => {
        if (sql.includes('information_schema.columns') && Object.values(params)[1] === 'teams') {
          await new Promise<void>((resolve) => {
            options.signal.addEventListener(
              'abort',
              () => {
                host.dataset.cancelled = 'true'
                resolve()
              },
              { once: true },
            )
          })
          throw Error('Late response')
        }
        return query(sql, params, options)
      },
    }
  })
  await expect(page.getByText('Field Notes 1', { exact: true })).toBeVisible()
  const search = page.getByLabel('Search tables')
  await search.fill('e')
  const rail = await page.locator('.rail').elementHandle()
  const toolbar = await page.locator('main .toolbar').elementHandle()
  const teams = page.getByRole('button', { name: 'teams', exact: true })
  await teams.click()
  await expect(page.getByRole('status')).toContainText('Loading teams')
  await expect(page.locator('main .skeleton')).toBeVisible()
  await expect(page.locator('main .spinner')).toBeVisible()
  await expect(page.locator('.startup')).toHaveCount(0)
  await expect(teams).toBeFocused()
  await expect(page.getByRole('button', { name: 'Add record' })).toBeDisabled()
  await page.getByRole('button', { name: 'Back', exact: true }).click()
  await expect(studio).toHaveAttribute('data-cancelled', 'true')
  await expect(page.getByText('Field Notes 1', { exact: true })).toBeVisible()
  await expect(search).toHaveValue('e')
  expect(await rail?.evaluate((node) => node.isConnected)).toBe(true)
  expect(await toolbar?.evaluate((node) => node.isConnected)).toBe(true)
  await expect(page.locator('.table-loader')).toHaveCount(0)
  await expect(page.getByRole('alert')).toBeEmpty()
})

test('keeps navigation available after a failed table read', async ({ page }) => {
  await page.locator('parker-studio').evaluate((node) => {
    const host = node as import('../src').ParkerStudio
    const config = host.config
    const query = config?.queryFn
    if (!config || !query) throw Error('Missing fixture')
    let fail = true
    host.config = {
      ...config,
      queryFn: async (sql, params, options) => {
        if (
          fail &&
          sql.includes('information_schema.columns') &&
          Object.values(params)[1] === 'teams'
        ) {
          fail = false
          throw Error('Fixture unavailable')
        }
        return query(sql, params, options)
      },
    }
  })
  await page.getByRole('button', { name: 'teams', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('Fixture unavailable')
  await expect(page.locator('.table-loader')).toHaveCount(0)
  await page.getByRole('button', { name: 'Retry loading table' }).click()
  await expect(page.getByText('Engineering')).toBeVisible()
  await expect(page.getByRole('alert')).toBeEmpty()
})

test('reuses columns of opened tables until the schema may have changed', async ({ page }) => {
  await page.locator('parker-studio').evaluate((node) => {
    const names = ['t000', 't001']
    const log: string[] = []
    Object.assign(window, { log, fail: '' })
    Object.assign(node, {
      config: {
        dialect: 'postgresql',
        databaseId: 'column-cache',
        features: { columnPreload: false },
        queryFn: async (sql: string, params: unknown) => {
          if (sql.includes('information_schema.tables'))
            return names.map((name) => ['public', name, 'BASE TABLE'])
          if (sql.includes('information_schema.columns')) {
            log.push(`columns ${Object.values(params as object)[1]}`)
            return [['id', 'integer', 'NO', null, 1]]
          }
          const name = /"(t\d+)"/.exec(sql)?.[1] ?? ''
          log.push(`rows ${name}`)
          if ((window as unknown as { fail: string }).fail === name) throw Error('Unknown column')
          return [[`${name} row`]]
        },
      },
    })
  })
  const take = () =>
    page.evaluate(() => (window as unknown as { log: string[] }).log.splice(0) as string[])
  const fail = (name: string) => page.evaluate((fail) => Object.assign(window, { fail }), name)
  const table = (name: string) => page.getByRole('button', { name, exact: true })
  const open = async (name: string) => {
    await table(name).click()
    await expect(page.getByText(`${name} row`, { exact: true })).toBeVisible()
  }
  await expect(page.getByText('t000 row', { exact: true })).toBeVisible()
  await open('t001')
  expect(await take()).toEqual(['columns t000', 'rows t000', 'columns t001', 'rows t001'])
  await open('t000')
  await open('t001')
  expect(await take()).toEqual(['rows t000', 'rows t001'])

  // A failed read may mean the columns changed elsewhere.
  await fail('t000')
  await table('t000').click()
  await expect(page.getByRole('alert')).toContainText('Unknown column')
  await fail('')
  await page.getByRole('button', { name: 'Retry loading table' }).click()
  await expect(page.getByText('t000 row', { exact: true })).toBeVisible()
  expect(await take()).toEqual(['rows t000', 'columns t000', 'rows t000'])

  // One failed read, such as a bad filter value, does not cost the whole list.
  await page.getByRole('button', { name: 'SQL console', exact: true }).click()
  await page.getByRole('button', { name: 'Tables', exact: true }).click()
  await expect(page.getByText('t000 row', { exact: true })).toBeVisible()
  expect(await take()).toEqual(['rows t000'])
  await page.getByRole('button', { name: 'Refresh schema', exact: true }).click()
  await expect.poll(take).toEqual(['columns t000', 'rows t000'])
  await expect(page.getByText('t000 row', { exact: true })).toBeVisible()
})

test('grows catalog pages and searches references on request in large MariaDB catalogs', async ({
  page,
}) => {
  const connect = (batchSizes?: { tables: number }) =>
    page.locator('parker-studio').evaluate((node, batchSizes) => {
      const names = Array.from({ length: 3000 }, (_, i) => `t${String(i).padStart(4, '0')}`)
      const log: string[] = []
      Object.assign(window, { log })
      Object.assign(node, {
        config: {
          dialect: 'mariadb',
          databaseId: `large-${batchSizes?.tables}`,
          batchSizes,
          queryFn: async (sql: string) => {
            if (sql.includes('information_schema.tables') && !sql.includes('AS owner_name')) {
              const [, size, offset] = /LIMIT (\d+) OFFSET (\d+)/.exec(sql) ?? []
              log.push(`${size}@${offset}`)
              return names
                .slice(Number(offset), Number(offset) + Number(size))
                .map((name) => ['main', name, 'BASE TABLE'])
            }
            if (sql.includes('referenced_table_schema=')) {
              log.push('references')
              const key = ['t0001', 'owner_fk', 'FOREIGN KEY', 'owner', 'main', 't0000', 'id']
              return [['main', ...key, 'CASCADE', 'RESTRICT', null]]
            }
            if (sql.includes('AS reference_info')) return [['id', 'int', 'NO', null, 1]]
            if (sql.startsWith('SHOW CREATE')) return [['t0000', 'CREATE TABLE t0000']]
            if (sql.includes('AS generation')) log.push('columns')
            return sql.includes('information_schema') ? [] : [[1]]
          },
        },
      })
    }, batchSizes)
  const take = () =>
    page.evaluate(() => (window as unknown as { log: string[] }).log.splice(0) as string[])
  const heading = page.getByText('Tables (3,000)', { exact: true })
  await connect({ tables: 1000 })
  await expect(heading).toBeVisible()
  expect(await take()).toEqual(['1000@0', '1000@1000', '1000@2000', '1000@3000'])
  await connect()
  await expect(page.getByRole('gridcell')).toHaveCount(1)
  await expect(heading).toBeVisible()
  expect(await take()).toEqual(['250@0', '100000@250'])

  await page.getByRole('button', { name: 'Structure', exact: true }).click()
  await expect(page.locator('.structure pre')).toContainText('CREATE TABLE t0000')
  expect(await take()).toEqual([])
  const references = page.getByRole('region', { name: 'Referenced by' })
  await references.getByRole('button', { name: 'Find references' }).click()
  await expect(references).toContainText('FOREIGN KEY (`owner`)')
  await expect(references.getByRole('button', { name: 'Find references' })).toHaveCount(0)
  expect(await take()).toEqual(['references'])
  await expect(references.getByRole('button', { name: 'Search other databases' })).toBeVisible()
})

test('keeps only nearby rows of a long table list in the document', async ({ page }) => {
  await page.locator('parker-studio').evaluate((node) => {
    const names = Array.from({ length: 5000 }, (_, i) => `t${String(i).padStart(4, '0')}`)
    Object.assign(node, {
      config: {
        dialect: 'mariadb',
        databaseId: 'long-list',
        batchSizes: { tables: 10000 },
        queryFn: async (sql: string) => {
          if (sql.includes('information_schema.tables'))
            return names.map((name) => ['main', name, 'BASE TABLE'])
          return sql.includes('information_schema') ? [['id', 'int', 'NO', null, 1]] : [[1]]
        },
      },
    })
  })
  const list = page.locator('.rail .list')
  const rows = list.locator('button[data-table]')
  const table = (name: string) => list.locator(`button[data-table="${name}"]`)
  const scroll = (top: number) => list.evaluate((node, top) => node.scrollTo({ top }), top)
  await expect(page.getByText('Tables (5,000)', { exact: true })).toBeVisible()
  const height = await list.evaluate((node) => node.scrollHeight)
  await page.getByLabel('Select t0001', { exact: true }).check()
  // The selection bar loads on demand and shortens the list.
  await expect(page.getByRole('button', { name: 'Clear selection' })).toBeVisible()

  // A block keeps its rows while it holds the focus.
  await page.getByLabel('Search tables').focus()
  await scroll(height)
  await expect(table('t4999')).toBeInViewport()
  await expect(table('t0001')).toHaveCount(0)
  expect(await rows.count()).toBeLessThan(500)
  expect(await list.evaluate((node) => node.scrollHeight)).toBe(height)
  await table('t4990').click()
  await expect(table('t4990')).toHaveClass(/active/)

  // Rows are rebuilt with their selection and the blocks left behind are emptied.
  await scroll(0)
  await expect(table('t0001')).toBeInViewport()
  await expect(page.getByLabel('Select t0001', { exact: true })).toBeChecked()

  // Filling happens before the next paint, so fast scrolling never shows an empty list.
  const filled = await list.evaluate(async (node) => {
    node.scrollTop = node.scrollHeight / 2
    await new Promise(requestAnimationFrame)
    const { left, top, height } = node.getBoundingClientRect()
    const root = node.getRootNode() as ShadowRoot
    return !!root.elementFromPoint(left + 60, top + height / 2)?.closest('.relation')
  })
  expect(filled).toBe(true)

  // The open table is brought into view after the list is rebuilt.
  await page.getByRole('button', { name: 'Refresh schema', exact: true }).click()
  await expect(table('t4990')).toBeInViewport()
  await page.getByLabel('Search tables').fill('t49')
  await expect(rows).toHaveCount(100)
})

test('inserts once, preserves a rejected draft and distinguishes skip, empty text and NULL', async ({
  page,
}) => {
  let writes = 0
  let inserted = false
  let release = () => {}
  const pending = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/insert-test', async (route) => {
    const { sql, params } = route.request().postDataJSON()
    const reply = (result: unknown[]) => route.fulfill({ json: { ok: true, result } })
    if (sql.includes('information_schema.tables')) return reply([['main', 'notes', 'BASE TABLE']])
    if (sql.includes('information_schema.columns'))
      return reply([
        ['id', 'integer', 'NO', null, 1],
        ['title', 'text', 'NO', 'Untitled', 0],
        ['note', 'text', 'YES', null, 0],
        ['tag', 'text', 'YES', null, 0],
      ])
    if (sql.startsWith('INSERT')) {
      writes++
      expect(params).toEqual(["O'Brien", null, ''])
      if (writes === 1) {
        await pending
        return route.fulfill({ json: { ok: false, error: { message: 'Fixture declined change' } } })
      }
      inserted = true
      return reply([])
    }
    return reply(inserted ? [[1, "O'Brien", null, '']] : [])
  })
  await page.locator('parker-studio').evaluate((node) => {
    Object.assign(node, {
      config: { dialect: 'mysql', databaseId: 'sample', endpoint: '/insert-test' },
    })
  })
  const add = page.getByRole('button', { name: 'Add record' })
  await expect(page.getByText('notes', { exact: true }).first()).toBeVisible()
  await add.click()
  const dialog = page.getByRole('dialog')
  const title = dialog.getByLabel('title', { exact: true })
  await expect(title).toHaveAttribute('placeholder', 'Default · Untitled')
  await title.fill("O'Brien")
  await dialog.getByLabel('note mode').selectOption('NULL')
  await dialog.getByLabel('tag mode').selectOption('Value')
  await page.keyboard.press('Control+Enter')
  await expect(dialog).toHaveAttribute('aria-busy', 'true')
  await page.keyboard.press('Control+Enter')
  await page.keyboard.press('Escape')
  await expect(dialog).toBeVisible()
  release()
  await expect(dialog.getByRole('alert')).toHaveText('Fixture declined change')
  await expect(title).toHaveValue("O'Brien")
  expect(writes).toBe(1)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('gridcell', { name: "O'Brien" })).toBeVisible()
  await page.getByLabel('Select row 1', { exact: true }).check()
  await page.getByRole('button', { name: 'Duplicate' }).click()
  await expect(dialog.getByLabel('id mode')).toHaveValue('Skip')
  await expect(title).toHaveValue("O'Brien")
  await expect(dialog.getByLabel('note mode')).toHaveValue('NULL')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  expect(writes).toBe(2)
})

test('keeps table metadata visible when the host declines SHOW CREATE TABLE', async ({ page }) => {
  const studio = page.locator('parker-studio')
  await studio.evaluate((node) => {
    const host = node as import('../src').ParkerStudio
    const config = host.config
    const query = config?.queryFn
    if (!config || !query) throw Error('Missing fixture')
    host.config = {
      ...config,
      dialect: 'mysql',
      features: { readOnly: true },
      queryFn: async (sql, params, options) => {
        if (sql.startsWith('SHOW CREATE TABLE')) throw Error('Unavailable')
        return query(sql, params, options)
      },
      onError: (_, context) => {
        host.dataset.operation = context.operation
      },
    }
  })
  await studio.getByRole('button', { name: 'Structure', exact: true }).click()
  await expect(studio.getByRole('region', { name: 'DDL preview' })).toContainText('Unavailable')
  await expect(studio).toHaveAttribute('data-operation', 'structure')
  await expect(studio.getByRole('region', { name: 'Constraints' })).toContainText(
    'tasks_nonnegative',
  )
  await expect(studio.getByRole('region', { name: 'Indexes' })).toContainText('projects_name_idx')
  await studio.getByRole('button', { name: 'Data', exact: true }).click()
  await expect(studio.getByText('Field Notes 1', { exact: true })).toBeVisible()
})

test('keeps the filter panel and toolbar mounted during overlapping grid reads', async ({
  page,
}) => {
  const studio = page.locator('parker-studio')
  await studio.evaluate((node) => {
    const host = node as import('../src').ParkerStudio
    const config = host.config
    const query = config?.queryFn
    if (!config || !query) throw Error('Missing fixture')
    host.config = {
      ...config,
      queryFn: async (sql, params, options) => {
        if (Object.values(params)[0] === '42') {
          await new Promise<void>((resolve) =>
            host.addEventListener('release', () => resolve(), { once: true }),
          )
          throw Error('Stale request')
        }
        return query(sql, params, options)
      },
    }
  })
  await page.getByRole('button', { name: 'Filter', exact: true }).click()
  const input = page.getByPlaceholder('Value')
  const field = await input.elementHandle()
  const sort = await page.getByRole('button', { name: 'Sort by' }).elementHandle()
  await input.fill('42')
  await input.press('Enter')
  await expect(page.locator('main [aria-busy=true] .skeleton')).toBeVisible()
  await expect(page.getByRole('grid')).toHaveCount(0)
  await expect(input).toBeFocused()
  await input.fill('2')
  await input.press('Enter')
  await expect(page.getByText('Atlas 2', { exact: true })).toBeVisible()
  await studio.dispatchEvent('release')
  await expect(page.getByRole('alert')).toBeEmpty()
  await expect(page.locator('.table-loader')).toHaveCount(0)
  expect(await field?.evaluate((node) => node.isConnected)).toBe(true)
  expect(await sort?.evaluate((node) => node.isConnected)).toBe(true)
})

test('inline stage, cancel, guard navigation and read back', async ({ page }) => {
  const cell = page.getByText('Field Notes 1', { exact: true })
  const editor = page.locator('dialog textarea')
  await cell.dblclick()
  await editor.fill('cancel')
  await editor.press('Escape')
  await cell.dblclick()
  await editor.fill('First')
  await editor.press('Shift+Enter')
  await editor.pressSequentially('Second')
  await editor.press('Enter')
  await page.locator('.list input[type=checkbox]').first().check()
  await page.getByRole('button', { name: 'Drop', exact: true }).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  for (const name of ['1–50', 'Refresh data', 'Refresh schema', 'Structure']) {
    await page.getByRole('button', { name, exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByText('First Second')).toHaveText('First\nSecond')
  }
  await page.getByRole('button', { name: 'Next', exact: true }).click()
  await expect(page.getByText('Save or discard changes before leaving.')).toBeVisible()
  await page.getByText('Save changes', { exact: true }).click()
  await expect(page.getByText('Save changes', { exact: true })).toBeHidden()
  await expect(page.getByText('First Second')).toHaveText('First\nSecond')
})

test('inline saves only changed fields and retains rejected rows', async ({ page }) => {
  const writes: unknown[] = []
  await page.route('**/drafts', async (route) => {
    const { sql, params } = route.request().postDataJSON()
    if (sql.startsWith('UPDATE')) {
      writes.push(params)
      await route.fulfill({
        json:
          writes.length === 1
            ? { ok: true, result: [] }
            : { ok: false, error: { message: 'Denied' } },
      })
      return
    }
    const result = sql.includes('information_schema.tables')
      ? [['public', 'items', 'BASE TABLE']]
      : sql.includes('information_schema.columns')
        ? [
            ['id', 'int', 'NO', null, 1],
            ['label', 'text', 'YES', null, 0],
            ['quantity', 'int', 'NO', 3, 0],
          ]
        : [
            [1, 'Alpha', 3],
            [2, 'Beta', 3],
            [null, 'Incomplete', 3],
          ]
    await route.fulfill({ json: { ok: true, result } })
  })
  await page
    .locator('parker-studio')
    .evaluate((node) => Object.assign(node, { config: { dialect: 'mysql', endpoint: '/drafts' } }))
  await page.getByText('Incomplete', { exact: true }).dblclick()
  await expect(page.locator('dialog input').first()).toHaveJSProperty('readOnly', true)
  await page.keyboard.press('Escape')
  await page.getByText('Alpha', { exact: true }).dblclick()
  await page.locator('dialog textarea').fill('')
  await page.keyboard.press('Enter')
  await page.getByText('Beta', { exact: true }).dblclick()
  await page.locator('dialog input[type=checkbox]').check()
  await page.getByText('Stage change').click()
  expect(writes).toEqual([])
  await page.getByText('Save changes').click()
  await expect(page.getByText('Save failed for rows: 2')).toBeVisible()
  expect(writes).toEqual([
    ['', 1],
    [null, 2],
  ])
  await page.getByText('Save changes').click()
  await expect.poll(() => writes.length).toBe(3)
  await page.getByText('Discard changes').click()
  expect(writes[2]).toEqual([null, 2])
  await expect(page.getByText('Beta', { exact: true })).toBeVisible()
  await expect(page.getByText('Alpha', { exact: true })).toHaveCount(0)
})

test('inline edits use typed controls and stage only real changes', async ({ page }) => {
  const updates: unknown[] = []
  await page.exposeFunction('recordUpdate', (params: unknown) => updates.push(params))
  await page.locator('parker-studio').evaluate((node) => {
    const columns = [
      ['id', 'integer', 'NO', null, 1],
      ['status', 'USER-DEFINED', 'NO', null, 0, 'state', 0, ['Active', 'Draft'], null],
      ['active', 'boolean', 'YES', null, 0],
      ['level', 'boolean', 'NO', null, 0],
      ['due', 'date', 'YES', null, 0],
      ['quantity', 'integer', 'NO', null, 0],
      ['settings', 'jsonb', 'YES', null, 0],
      ['tags', 'ARRAY', 'YES', null, 0],
      ['team_id', 'integer', 'YES', null, 0, 'int4', 0, null, ['public', 'teams', 'id']],
      ['code', 'character varying', 'YES', null, 0],
    ]
    const row = [1, 'Active', true, 2, '2026-03-01', 3, { a: 1 }, ['x'], 7, 'one\ntwo']
    Object.assign(node, {
      config: {
        dialect: 'postgresql',
        queryFn: async (sql: string, params: unknown) => {
          if (sql.startsWith('UPDATE')) {
            await (window as unknown as { recordUpdate(p: unknown): Promise<void> }).recordUpdate(
              params,
            )
            return []
          }
          if (sql.includes('AS caption')) return [['name']]
          if (sql.includes('AS ref_id')) return [[8, 'Research']]
          if (sql.includes('information_schema.tables')) return [['public', 'items', 'BASE TABLE']]
          if (sql.includes('information_schema.columns')) return columns
          return [row]
        },
      },
    })
  })
  const dialog = page.getByRole('dialog')
  const cells = page.getByRole('gridcell')
  const stage = dialog.getByRole('button', { name: 'Stage change' })
  const open = async (index: number) => {
    await cells.nth(index).dblclick()
    await expect(dialog).toBeVisible()
  }
  await page.setViewportSize({ width: 2400, height: 800 })
  await expect(cells).toHaveCount(9)
  // JSON columns start hidden.
  await page
    .getByRole('button', { name: /hidden|Columns/i })
    .first()
    .click()
  await page.getByLabel('settings', { exact: true }).check()
  await page.getByRole('button', { name: 'Apply', exact: true }).click()
  await expect(cells).toHaveCount(10)

  for (let index = 1; index < 10; index++) {
    await open(index)
    await expect(stage).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }
  await open(9)
  await dialog.locator('textarea').fill('changed')
  await expect(stage).toBeEnabled()
  await dialog.locator('textarea').fill('one\ntwo')
  await expect(stage).toBeDisabled()
  await dialog.getByLabel('NULL').check()
  await expect(stage).toBeEnabled()
  await page.keyboard.press('Escape')

  // Returning a draft to its original value removes it, whatever the control normalizes.
  await open(2)
  await dialog.getByRole('switch').uncheck()
  await stage.click()
  await expect(page.getByText('Save changes')).toBeVisible()
  await open(2)
  await expect(stage).toBeDisabled()
  await dialog.getByRole('switch').check()
  await stage.click()
  await expect(page.getByText('Save changes')).toBeHidden()

  await open(1)
  await dialog.getByLabel('status').selectOption('Draft')
  await stage.click()
  await open(2)
  await dialog.getByRole('switch').uncheck()
  await page.keyboard.press('Enter')
  await open(4)
  await expect(dialog.getByLabel('due').locator('visible=true').last()).toHaveAttribute(
    'type',
    'date',
  )
  await dialog.locator('input[type=date]').fill('2026-04-02')
  await page.keyboard.press('Enter')
  await open(5)
  await dialog.locator('input').fill('many')
  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  await dialog.locator('input').fill('12')
  await page.keyboard.press('Enter')
  await open(6)
  await dialog.locator('textarea').fill('{')
  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  await dialog.getByLabel('NULL').check()
  await stage.click()
  await open(7)
  await dialog.getByRole('button', { name: /Add/ }).click()
  await page.keyboard.type('y')
  await page.keyboard.press('Enter')
  await open(7)
  await expect(dialog.locator('.array-items input')).toHaveCount(2)
  await expect(stage).toBeDisabled()
  await page.keyboard.press('Escape')
  await open(8)
  await dialog.locator('summary').click()
  await expect(dialog.getByText('Research (#8)')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeVisible()
  await dialog.getByText('Research (#8)').click()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  expect(updates).toEqual([])
  await page.getByText('Save changes').click()
  await expect
    .poll(() => updates)
    .toEqual([['Draft', '0', '2026-04-02', '12', null, '{"x","y"}', '8', 1]])
})

test('inline drafts are isolated across connections', async ({ page }) => {
  await page.getByText('Field Notes 1', { exact: true }).dblclick()
  await page.locator('dialog textarea').fill('Pending')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Pending', { exact: true })).toBeVisible()
  await page.getByLabel('Database', { exact: true }).selectOption('mysql')
  await expect(page.getByText('Field Notes 1', { exact: true })).toBeVisible()
  await expect(page.getByText('Save changes')).toHaveCount(0)
})

test('Run all keeps ordered results local to one request and clears them on batch failure', async ({
  page,
}) => {
  await page.getByText('SQL console', { exact: true }).click()
  await expect(page.locator('.cm-content')).toBeVisible()
  const sql = 'SELECT 1; SELECT 2'
  await page.locator('.cm-content').fill(sql)
  await page.locator('parker-studio').evaluate((studio) => {
    const config = (studio as import('../src').ParkerStudio).config!
    delete config.queryFn
    config.endpoint = '/batch'
  })
  const requests: string[] = []
  const first = { result: [{ name: 'Atlas' }], durationMs: 0 }
  await page.route('**/batch', (route) => {
    requests.push(route.request().postDataJSON().sql)
    return route.fulfill({
      json:
        requests.length === 2
          ? { ok: false, error: { message: 'Batch rejected' } }
          : {
              ok: true,
              result: {
                statementResults: [
                  first,
                  requests.length === 1
                    ? { result: { columns: ['city'], rows: [['Oslo']] }, durationMs: 12.5 }
                    : { error: { message: '<b>Invalid column</b>' }, durationMs: 3 },
                ],
              },
            },
    })
  })
  const output = page.locator('.output')
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('Run all')
  await expect(output).toContainText('0 ms')
  await click('JSON')
  await click('Query 2')
  await expect(output.getByRole('gridcell')).toHaveText('Oslo')
  await expect(output).toContainText('12.5 ms')
  await click('JSON')
  await expect(output.locator('pre')).toContainText('Oslo')
  await click('Query 1')
  await expect(output.locator('pre')).toContainText('Atlas')
  await click('Run all')
  await expect(page.getByText('Batch rejected')).toBeVisible()
  await expect(output).toBeEmpty()
  await click('Run all')
  await expect(output).toContainText('Atlas')
  await click('Query 2 · Error')
  await expect(output).toContainText('<b>Invalid column</b>')
  await expect(output).toContainText('3 ms')
  await expect(output.getByText('Export')).toHaveCount(0)
  expect(requests).toEqual([sql, sql, sql])
})

test('cell clipboard stages TSV, copies drafts, rejects overflow and saves explicitly', async ({
  page,
}) => {
  await page.evaluate(() => {
    let text = 'Delta\t7\r\nEcho\t8\r\n'
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        async readText() {
          return text
        },
        async writeText(value: string) {
          text = value
        },
      },
    })
  })
  const cell = page.getByText('Field Notes 1', { exact: true })
  const delta = page.getByText('Delta', { exact: true })
  await cell.press('Control+v')
  await expect(delta).toBeVisible()
  await expect(page.getByText('Changed rows: 2')).toBeVisible()
  await delta.click({ button: 'right' })
  await page.getByRole('button', { name: 'Copy', exact: true }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Delta')
  await page.evaluate(() => navigator.clipboard.writeText('bad\t2\t3\t4\t5\t6'))
  await delta.press('Meta+v')
  await expect(page.getByText(/Paste requires/)).toBeVisible()
  await expect(delta).toBeVisible()
  await page.getByText('Discard changes').click()
  await expect(cell).toBeVisible()
  await cell.press('Meta+c')
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('Field Notes 1')
  await page.evaluate(() => navigator.clipboard.writeText('Delta\t7\nEcho\t8'))
  await cell.click({ button: 'right' })
  await page.getByRole('button', { name: 'Paste', exact: true }).click()
  await page.getByText('Save changes', { exact: true }).click()
  await expect(page.getByText('Save changes', { exact: true })).toBeHidden()
  for (const [i, name, value] of [
    [0, 'Delta', '7'],
    [1, 'Echo', '8'],
  ] as const) {
    const cells = page.getByRole('gridcell')
    await expect(cells.nth(i * 6 + 1)).toHaveText(name)
    await expect(cells.nth(i * 6 + 2)).toHaveText(value)
  }
})

test('cell buttons copy and edit inline, also with unsaved drafts and the keyboard', async ({
  page,
}) => {
  await page.evaluate(() => {
    let text = ''
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        readText: async () => text,
        writeText: async (value: string) => {
          text = value
        },
      },
    })
  })
  const copied = () => page.evaluate(() => navigator.clipboard.readText())
  const edit = page.getByRole('button', { name: 'Edit cell', exact: true })
  const copy = page.getByRole('button', { name: 'Copy cell value', exact: true })
  const editor = page.locator('dialog textarea')
  const cells = page.getByRole('gridcell')
  await expect(copy).toHaveCount(0)
  await cells.nth(1).hover()
  await copy.click()
  await expect.poll(copied).toBe('Field Notes 1')
  // A double click on a button must not open the editor as well.
  await copy.dblclick()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await edit.click()
  await editor.fill('Changed')
  await editor.press('Enter')
  await expect(page.getByText('Changed rows: 1')).toBeVisible()
  await page.getByText('Changed', { exact: true }).hover()
  await copy.click()
  await expect.poll(copied).toBe('Changed')
  await cells.nth(7).hover()
  await edit.click()
  await editor.fill('Second')
  await editor.press('Enter')
  await expect(page.getByText('Changed rows: 2')).toBeVisible()
  await page.mouse.move(0, 0)
  await cells.first().focus()
  await page.keyboard.press('Tab')
  await expect(copy).toBeFocused()
  await expect(page.locator('.cell-tools')).toHaveCSS('opacity', '1')
  await page.keyboard.press('Enter')
  await expect.poll(copied).toBe('1')
  // The cells are one Tab stop, so the arrows move on to the next cell.
  await page.keyboard.press('Shift+Tab')
  await expect(cells.first()).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(cells.nth(1)).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(edit).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(editor).toHaveValue('Changed')
})

test('a focused cell keeps keyboard focus when the grid repaints', async ({ page }) => {
  const cell = page.getByText('Field Notes 1', { exact: true })
  const grid = page.getByRole('grid')
  await cell.focus()
  // A marker on the old node shows that the grid has really replaced it.
  await cell.evaluate((node) => node.setAttribute('data-old', ''))
  await page.setViewportSize({ width: 1280, height: 500 })
  await expect(page.locator('[data-old]')).toHaveCount(0)
  await expect(cell).toBeFocused()
  await cell.evaluate((node) => node.setAttribute('data-old', ''))
  await grid.evaluate((node) => {
    node.scrollTop = 40
  })
  await expect(page.locator('[data-old]')).toHaveCount(0)
  await expect(cell).toBeFocused()
})

test('cell clipboard handles denied access', async ({ page }) => {
  await page.evaluate(() => {
    async function deny() {
      throw new DOMException('Denied', 'NotAllowedError')
    }
    Object.defineProperty(navigator, 'clipboard', { value: { readText: deny, writeText: deny } })
  })
  const cell = page.getByText('Field Notes 1', { exact: true })
  for (const key of ['Control+c', 'Control+v']) {
    await cell.press(key)
    await expect(page.getByText('Clipboard access failed.')).toBeVisible()
    await page.getByRole('button', { name: 'Dismiss' }).click()
    await expect(page.getByText('Save changes', { exact: true })).toBeHidden()
  }
})

test('query feedback tracks the submitted draft and stops on connection change', async ({
  page,
}) => {
  await page.getByText('SQL console', { exact: true }).click()
  const editor = page.locator('.cm-content')
  await editor.fill('SELECT 42')
  await page.locator('parker-studio').evaluate((studio) => {
    const config = (studio as import('../src').ParkerStudio).config!
    config.queryFn = async () => ({ columns: ['value'], rows: [] })
  })
  const output = page.locator('.output')
  await page.getByText('Run all', { exact: true }).click()
  await expect(output).toContainText('Rows: 0')
  await output.getByText('Request SQL').click()
  await editor.fill('SELECT 99')
  await expect(output.locator('code')).toHaveText('SELECT 42')
  await expect(output).toContainText(/Request · [\d,.]+ ms/)
  await page.locator('parker-studio').evaluate((studio) => {
    const config = (studio as import('../src').ParkerStudio).config!
    config.queryFn = () => new Promise(() => {})
  })
  await page.getByText('Run all', { exact: true }).click()
  const timer = output.getByText(/Running · [1-9]/)
  await expect(timer).toBeVisible()
  const handle = await timer.elementHandle()
  await page.getByLabel('Database', { exact: true }).selectOption('valkey')
  await expect(output).toHaveCount(0)
  expect(await handle.evaluate((node) => node.parentElement === null)).toBe(true)
})

test('disk usage is opt-in and scoped to the connection', async ({ page }) => {
  const studio = page.locator('parker-studio').first()
  await studio.evaluate((node) => {
    const host = node as import('../src').ParkerStudio
    const config = host.config
    const query = config?.queryFn
    if (!config || !query) throw Error('Missing fixture')
    host.config = {
      ...config,
      queryFn: async (sql, params, options) => {
        if (sql.includes('AS disk_bytes')) {
          host.dataset.sized = 'yes'
          if (host.dataset.pending) {
            host.dataset.pending = 'started'
            await new Promise<void>((resolve) => {
              options.signal.addEventListener(
                'abort',
                () => {
                  host.dataset.pending = 'cancelled'
                  resolve()
                },
                { once: true },
              )
            })
          }
          if (!host.dataset.allowed) throw Error('Restricted')
          return [
            { ns: 'public', entity: 'projects', kind: 'BASE TABLE', disk_bytes: null },
            { ns: 'public', entity: 'teams', kind: 'BASE TABLE', disk_bytes: '0' },
          ]
        }
        return query(sql, params, options)
      },
    }
  })
  const sizes = studio.locator('[data-table] small')
  await expect(studio.locator('[data-table]')).toHaveCount(2)
  await expect(studio).not.toHaveAttribute('data-sized', 'yes')
  await studio.getByRole('button', { name: 'Settings', exact: true }).click()
  await studio.getByLabel(/^Table disk/).check()
  await page.keyboard.press('Escape')
  await expect(sizes).toHaveText(['—', '—'])
  await expect(studio.getByRole('grid')).toBeVisible()
  await studio.evaluate((node) => {
    const host = node as import('../src').ParkerStudio
    host.dataset.allowed = 'yes'
    host.refresh()
  })
  await expect(sizes).toHaveText(['—', '0 B'])
  await studio.evaluate((node) => {
    const host = node as import('../src').ParkerStudio
    const peer = document.createElement('parker-studio')
    peer.id = 'peer'
    peer.config = host.config
    document.body.append(peer)
  })
  const peer = page.locator('#peer')
  await expect(peer.locator('[data-table]')).toHaveCount(2)
  await expect(peer.locator('[data-table] small')).toHaveCount(0)
  await studio.evaluate((node) => {
    const host = node as import('../src').ParkerStudio
    host.dataset.pending = 'wait'
    host.refresh()
  })
  await expect(studio).toHaveAttribute('data-pending', 'started')
  await studio.evaluate((node) => {
    const host = node as import('../src').ParkerStudio
    if (host.config) host.config = { ...host.config, databaseId: 'other' }
  })
  await expect(studio.locator('[data-table]')).toHaveCount(2)
  await expect(studio).toHaveAttribute('data-pending', 'cancelled')
  await expect(sizes).toHaveCount(0)
})
