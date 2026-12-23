import { expect, type Page, test } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText('Structure', { exact: true })).toBeVisible()
})

test('previews without a console, cancels and preserves the form on failure', async ({ page }) => {
  let writes = 0
  let matches = false
  let expected = ''
  await page.route('**/schema-test', async (route) => {
    const { sql } = route.request().postDataJSON()
    if (sql.includes('information_schema.tables'))
      return route.fulfill({ json: { ok: true, result: [] } })
    writes++
    matches = sql === expected
    await route.fulfill({ json: { ok: false, error: { message: 'Fixture declined change' } } })
  })
  await page.locator('parker-studio').evaluate((node) => {
    Object.assign(node, {
      config: { dialect: 'postgresql', endpoint: '/schema-test', features: { console: false } },
    })
  })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(page.getByText('No tables found.')).toBeVisible()
  await click('Create table')
  await dialog.getByLabel('Table name').fill('notes')
  await click('Preview SQL')
  await expect(dialog.locator('pre')).toContainText('CREATE TABLE "notes"')
  await click('Cancel')
  await expect(dialog).toHaveCount(0)
  expect(writes).toBe(0)
  await click('Create table')
  await dialog.getByLabel('Table name').fill('notes')
  await dialog.getByLabel('Default').fill('oops')
  await click('Preview SQL')
  await expect(dialog.getByRole('alert')).toContainText('Invalid default')
  await expect(dialog.getByLabel('Default')).toHaveValue('oops')
  await dialog.getByLabel('Default').fill('12')
  await click('Preview SQL')
  await click('Back to form')
  await dialog.getByLabel('Column name').fill('a"<b>')
  await click('Preview SQL')
  await expect(dialog.locator('pre')).toContainText('"a""<b>" INTEGER NOT NULL DEFAULT 12')
  await expect(dialog.locator('pre b')).toHaveCount(0)
  expected = (await dialog.locator('pre').textContent()) ?? ''
  expect(writes).toBe(0)
  await click('Confirm change')
  await expect(dialog.getByRole('alert')).toContainText('Fixture declined change')
  await expect(dialog.getByLabel('Column name')).toHaveValue('a"<b>')
  await expect(dialog.getByLabel('Default')).toHaveValue('12')
  await expect(dialog.getByLabel('Primary key')).toBeChecked()
  await expect(dialog.getByRole('button', { name: 'Confirm change' })).toHaveCount(0)
  await click('Cancel')
  expect(matches).toBe(true)
  expect(writes).toBe(1)
})

test('hides schema actions under all three restrictions', async ({ page }) => {
  for (const features of [{ readOnly: true }, { schemaReadOnly: true }, { schemaEditor: false }]) {
    await page.locator('parker-studio').evaluate((node, flags) => {
      Object.assign(node, {
        config: { ...document.querySelector('parker-studio')?.config, features: flags },
      })
    }, features)
    await page.getByText('Structure', { exact: true }).click()
    await expect(page.getByRole('table', { name: 'Columns' })).toContainText('PK')
    await expect(page.locator('.list input[type=checkbox]')).toHaveCount(0)
    await expect(
      page.getByRole('button', { name: /^(Create|Alter|Drop|Truncate) (table|view)$/ }),
    ).toHaveCount(0)
  }
})

test('blocks a second submission and ignores late writes after switching connections', async ({
  page,
}) => {
  const studio = page.locator('parker-studio')
  await studio.evaluate((node) => {
    const element = node as HTMLElement
    Object.assign(node, {
      config: {
        dialect: 'mysql',
        databaseId: 'original',
        queryFn: async (sql: string, _: unknown, { signal }: { signal: AbortSignal }) => {
          if (sql.includes('information_schema.tables')) return []
          element.dataset.writes = String(Number(element.dataset.writes ?? 0) + 1)
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => {
              element.dataset.aborted = 'true'
              resolve()
            }),
          )
          return []
        },
        onEvent: (event: string) => {
          if (event === 'saved') element.dataset.saved = 'true'
        },
      },
    })
  })
  await page.getByText('No tables found.').waitFor()
  await page.getByText('Create table').click()
  await page.getByLabel('Table name').fill('notes')
  await page.getByText('Preview SQL').click()
  await page.getByText('Confirm change').click()
  await expect(page.getByText('Applying…')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toBeVisible()
  await studio.evaluate((node) => {
    Object.assign(node, {
      config: { dialect: 'redis', databaseId: 'other', commandFn: async () => ['0', []] },
    })
  })
  await expect(page.getByText('No keys in this batch')).toBeVisible()
  await expect(studio).toHaveAttribute('data-writes', '1')
  await expect(studio).toHaveAttribute('data-aborted', 'true')
  await expect(studio).not.toHaveAttribute('data-saved')
  await expect(page.getByRole('dialog')).toHaveCount(0)
})

test('supports keyboard review and dismissal in a narrow dark workspace', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 720 })
  await page.getByLabel('Theme', { exact: true }).selectOption('dark')
  await expect(page.locator('.studio')).toHaveAttribute('data-mode', 'dark')
  const launch = page.getByRole('button', { name: 'Create table' })
  await expect(launch).toBeEnabled()
  await launch.press('Enter')
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Table name')).toBeFocused()
  await page.keyboard.type('notes')
  await dialog.getByRole('button', { name: 'Preview SQL' }).press('Enter')
  await expect(dialog.getByText('Back to form')).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog.getByLabel('Table name')).toBeFocused()
  await expect(dialog.getByLabel('Table name')).toHaveValue('notes')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(launch).toBeFocused()
})

test('reviews ordered index columns and reloads metadata after confirmation', async ({ page }) => {
  const studio = page.locator('parker-studio')
  await studio.evaluate((node) => {
    const host = node as import('../src').ParkerStudio
    const config = host.config
    const query = config?.queryFn
    if (!config || !query) throw Error('Missing fixture')
    let writes = 0
    host.dataset.writes = '0'
    host.config = {
      ...config,
      dialect: 'postgresql',
      queryFn: async (sql, params, options) => {
        if (sql.startsWith('CREATE INDEX')) {
          host.dataset.writes = String(++writes)
          if (sql !== 'CREATE INDEX "by_name" ON "public"."projects" ("name", "id")')
            throw Error('Unexpected index')
          return []
        }
        if (writes && sql.includes('information_schema.tables')) host.dataset.reloaded = 'yes'
        if (writes && sql.includes('pg_catalog.pg_index'))
          return [{ iname: 'by_name', definition: 'Fixture index', kind: 'INDEX', owned: 0 }]
        return query(sql, params, options)
      },
    }
  })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const dialog = page.getByRole('dialog')
  await click('Structure')
  for (const action of ['Cancel', 'Confirm change']) {
    await click('Alter table')
    await dialog.getByLabel('Change').selectOption('Create index')
    await dialog.getByLabel('Index name').fill('by_name')
    await click('Preview SQL')
    await expect(dialog.getByRole('alert')).toContainText('Add at least one column')
    for (const name of ['id', 'name']) {
      await dialog.getByLabel('Available column').selectOption(name)
      await click('Add column')
    }
    await dialog.getByText('Move up').last().click()
    await click('Preview SQL')
    await expect(dialog.locator('pre')).toHaveText(
      'CREATE INDEX "by_name" ON "public"."projects" ("name", "id")',
    )
    await expect(studio).toHaveAttribute('data-writes', '0')
    await click(action)
    await expect(dialog).toHaveCount(0)
  }
  await expect(studio).toHaveAttribute('data-reloaded', 'yes')
  await click('Structure')
  await expect(page.getByRole('region', { name: 'Indexes' })).toContainText('by_name')
  await expect(studio).toHaveAttribute('data-writes', '1')
})

test('reviews composite foreign keys, cancels and refreshes after one confirmed constraint', async ({
  page,
}) => {
  const studio = page.locator('parker-studio')
  await studio.evaluate((node) => {
    const host = node as import('../src').ParkerStudio
    const config = host.config
    const query = config?.queryFn
    if (!config || !query) throw Error('Missing fixture')
    host.dataset.writes = '0'
    host.config = {
      ...config,
      dialect: 'postgresql',
      queryFn: async (sql, params, options) => {
        if (sql.startsWith('ALTER TABLE')) {
          host.dataset.writes = String(Number(host.dataset.writes) + 1)
          if (sql !== 'ALTER TABLE "public"."projects" ADD UNIQUE ("name", "id")')
            throw Error('Unexpected change')
          return []
        }
        if (host.dataset.writes === '1' && sql.includes('information_schema.tables'))
          host.dataset.reloaded = 'yes'
        return query(sql, params, options)
      },
    }
  })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const dialog = page.getByRole('dialog')
  await click('Structure')
  for (const kind of ['FOREIGN KEY', 'UNIQUE']) {
    await click('Alter table')
    await dialog.getByLabel('Change').selectOption('Add constraint')
    await dialog.getByLabel('Constraint type').selectOption(kind)
    const add = async (group: string, name: string) => {
      const fieldset = dialog.getByRole('group', { name: group })
      await fieldset.getByLabel('Available column').selectOption(name)
      await fieldset.getByText('Add column').click()
    }
    await add('Local columns', 'name')
    await add('Local columns', 'id')
    if (kind === 'FOREIGN KEY') {
      await dialog.getByLabel('Referenced table').selectOption({ index: 1 })
      await add('Referenced columns', 'id')
      await click('Preview SQL')
      await expect(dialog.getByRole('alert')).toContainText('same number')
      await add('Referenced columns', 'name')
    }
    await click('Preview SQL')
    await expect(dialog.locator('pre')).toHaveText(
      'ALTER TABLE "public"."projects" ADD ' +
        kind +
        ' ("name", "id")' +
        (kind === 'FOREIGN KEY' ? ' REFERENCES "public"."projects" ("id", "name")' : ''),
    )
    await expect(studio).toHaveAttribute('data-writes', '0')
    await click(kind === 'UNIQUE' ? 'Confirm change' : 'Cancel')
    await expect(dialog).toHaveCount(0)
  }
  await expect(studio).toHaveAttribute('data-reloaded', 'yes')
  await expect(studio).toHaveAttribute('data-writes', '1')
})

for (const failAddition of [false, true]) {
  test(
    failAddition
      ? 'reports partial rename success and refreshes without retrying'
      : 'discards or applies rename before generated column and refreshes the new table',
    async ({ page }) => {
      const studio = page.locator('parker-studio')
      await studio.evaluate((node, rejectAddition) => {
        const host = node as import('../src').ParkerStudio
        const config = host.config
        const query = config?.queryFn
        if (!config || !query) throw Error('Missing fixture')
        const writes: string[] = []
        host.dataset.writes = '[]'
        host.config = {
          ...config,
          dialect: 'postgresql',
          queryFn: async (sql, params, options) => {
            if (sql.startsWith('ALTER TABLE')) {
              writes.push(sql)
              host.dataset.writes = JSON.stringify(writes)
              if (rejectAddition && writes.length === 2) throw Error('Rejected addition')
              return []
            }
            if (writes.length && sql.includes('information_schema.tables'))
              return [
                ['public', 'other', 'BASE TABLE'],
                ['public', 'portfolio', 'BASE TABLE'],
              ]
            if (writes.length && Object.values(params ?? {}).includes('portfolio')) {
              host.dataset.reloaded = 'yes'
              return query(
                sql,
                Object.values(params ?? {}).map((value) =>
                  value === 'portfolio' ? 'projects' : value,
                ),
                options,
              )
            }
            return query(sql.replaceAll('"portfolio"', '"projects"'), params, options)
          },
        }
      }, failAddition)
      const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
      const dialog = page.getByRole('dialog')
      const statements = [
        'ALTER TABLE "public"."projects" RENAME TO "portfolio"',
        'ALTER TABLE "public"."portfolio"\n  ADD COLUMN "doubled" INTEGER GENERATED ALWAYS AS ("id" * 2) STORED',
      ]
      await click('Structure')
      for (const action of ['Cancel', 'Confirm change']) {
        await click('Alter table')
        await expect(dialog.getByLabel('Table name')).toHaveValue('projects')
        await expect(dialog.getByLabel('Generated expression')).toHaveValue('')
        await dialog.getByLabel('Table name').fill('portfolio')
        await dialog.getByLabel('Column name').fill('doubled')
        await dialog.getByLabel('Generated expression').fill('id * 2')
        await click('Preview SQL')
        await expect(dialog.locator('pre')).toHaveText(statements.join(';\n'))
        await expect(studio).toHaveAttribute('data-writes', '[]')
        await click(action)
        if (failAddition && action === 'Confirm change') {
          await expect(dialog.getByRole('alert')).toContainText('Table renamed.')
          await expect(dialog.getByRole('alert')).toContainText('Rejected addition')
          await dialog.getByRole('button', { name: 'Close' }).click()
        }
        await expect(dialog).toHaveCount(0)
      }
      await expect(studio).toHaveAttribute('data-writes', JSON.stringify(statements))
      await expect(studio).toHaveAttribute('data-reloaded', 'yes')
    },
  )
}

test('cancels, handles denial once, refreshes truncated rows and removes the active table', async ({
  page,
}) => {
  const studio = page.locator('parker-studio')
  await studio.evaluate((node) => {
    const host = node as import('../src').ParkerStudio
    const config = host.config
    const query = config?.queryFn
    if (!config || !query) throw Error('Missing fixture')
    let writes = 0
    host.dataset.writes = '0'
    host.config = {
      ...config,
      dialect: 'postgresql',
      features: { console: false },
      queryFn: async (sql, params, options) => {
        if (/^(DROP|TRUNCATE)/.test(sql)) {
          host.dataset.writes = String(++writes)
          host.dataset.statement = sql
          if (writes === 1) throw Error('Permission denied')
          return []
        }
        if (writes === 3 && sql.includes('information_schema.tables')) return []
        if (writes === 2 && sql.includes('FROM "public"."projects"')) {
          host.dataset.refreshed = 'yes'
          return []
        }
        return query(sql, params, options)
      },
    }
  })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const dialog = page.getByRole('dialog')
  await click('Structure')
  await click('Drop table')
  await click('Cancel')
  await expect(studio).toHaveAttribute('data-writes', '0')
  for (const [index, name] of ['Drop table', 'Truncate table', 'Drop table'].entries()) {
    await click(name)
    const sql = (index === 1 ? 'TRUNCATE TABLE ONLY' : 'DROP TABLE') + ' "public"."projects"'
    await expect(dialog.locator('pre')).toHaveText(sql)
    await expect(dialog.getByText(/permanently deletes/)).toBeVisible()
    await expect(dialog.getByText('Confirm change')).toBeDisabled()
    await dialog.getByRole('checkbox').check()
    await click('Confirm change')
    await expect(studio).toHaveAttribute('data-statement', sql)
    if (index === 0) {
      await expect(dialog.getByRole('alert')).toContainText('Permission denied')
      await click('Cancel')
    } else if (index === 1) {
      await expect(studio).toHaveAttribute('data-refreshed', 'yes')
      await click('Structure')
    } else await expect(page.getByText('No tables found.')).toBeVisible()
    await expect(studio).toHaveAttribute('data-writes', String(index + 1))
  }
})

test('reviews selected base tables, stops on failure and refreshes the catalog', async ({
  page,
}) => {
  const studio = page.locator('parker-studio')
  await studio.evaluate((node) => {
    const host = node as import('../src').ParkerStudio
    const config = host.config!
    const query = config.queryFn!
    let writes = 0
    host.dataset.writes = '0'
    host.config = {
      ...config,
      dialect: 'postgresql',
      queryFn: async (sql, params, options) => {
        if (sql.includes('information_schema.tables'))
          return ['projects', 'teams', 'later', 'report', 'unknown']
            .slice(writes ? 1 : 0)
            .map((entity) => ({
              ns: 'public',
              entity,
              kind: entity === 'report' ? 'VIEW' : entity === 'unknown' ? 'OTHER' : 'BASE TABLE',
            }))
        if (sql.startsWith('DROP')) {
          host.dataset.writes = String(++writes)
          if (writes === 2) throw Error('Denied')
          return []
        }
        return query(sql, params, options)
      },
    }
  })
  const boxes = page.locator('.list input[type=checkbox]')
  await expect(boxes).toHaveCount(3)
  for (const box of await boxes.all()) await box.check()
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('Truncate')
  const dialog = page.getByRole('dialog')
  await expect(dialog.locator('pre')).toContainText('TRUNCATE TABLE ONLY "public"."later"')
  await click('Cancel')
  await expect(studio).toHaveAttribute('data-writes', '0')
  await click('Drop')
  await expect(dialog.locator('pre')).toHaveText(
    ['projects', 'teams', 'later'].map((name) => 'DROP TABLE "public"."' + name + '"').join(';\n'),
  )
  await dialog.getByRole('checkbox').check()
  await click('Confirm change')
  await expect(dialog.getByRole('alert')).toContainText('Completed 1. Failed at "public"."teams"')
  await click('Close')
  await expect(boxes).toHaveCount(2)
  await expect(boxes.first()).not.toBeChecked()
  await expect(studio).toHaveAttribute('data-writes', '2')
  await boxes.first().check()
  await studio.evaluate((node) => {
    const host = node as import('../src').ParkerStudio
    host.config = { ...host.config!, databaseId: 'other' }
  })
  await expect(boxes.first()).not.toBeChecked()
})

for (const interrupt of [false, true]) {
  test(
    interrupt ? 'connection change stops pending truncates' : 'refreshes after both truncates',
    async ({ page }) => {
      const studio = page.locator('parker-studio')
      await studio.evaluate((node, pause) => {
        const host = node as import('../src').ParkerStudio
        const config = host.config!
        const query = config.queryFn!
        let writes = 0
        host.config = {
          ...config,
          dialect: 'mysql',
          queryFn: async (sql, params, options) => {
            if (sql.startsWith('TRUNCATE')) {
              host.dataset.writes = String(++writes)
              if (pause)
                await new Promise<void>((resolve) =>
                  options.signal.addEventListener('abort', () => {
                    host.dataset.aborted = 'yes'
                    resolve()
                  }),
                )
              return []
            }
            if (writes === 2 && sql.includes('information_schema.tables'))
              host.dataset.refreshed = 'yes'
            return query(sql, params, options)
          },
        }
      }, interrupt)
      const boxes = page.locator('.list input[type=checkbox]')
      await boxes.nth(0).check()
      await boxes.nth(1).check()
      await page.getByRole('button', { name: 'Truncate', exact: true }).click()
      const dialog = page.getByRole('dialog')
      await expect(dialog.locator('li')).toHaveText(['projects', 'teams'])
      await expect(dialog.locator('pre')).toHaveText(
        'TRUNCATE TABLE `public`.`projects`;\nTRUNCATE TABLE `public`.`teams`',
      )
      await dialog.getByRole('checkbox').check()
      await dialog.getByText('Confirm change').click()
      if (interrupt) {
        await expect(studio).toHaveAttribute('data-writes', '1')
        await studio.evaluate((node) => {
          const host = node as import('../src').ParkerStudio
          host.config = { ...host.config!, databaseId: 'new' }
        })
        await expect(studio).toHaveAttribute('data-aborted', 'yes')
      } else await expect(studio).toHaveAttribute('data-refreshed', 'yes')
      await expect(boxes.first()).not.toBeChecked()
      await expect(studio).toHaveAttribute('data-writes', interrupt ? '1' : '2')
    },
  )
}

for (const { fail, stop, expected } of [
  { fail: 0, stop: 0, expected: 'Import complete' },
  { fail: 1, stop: 0, expected: 'No inserts confirmed' },
  { fail: 2, stop: 0, expected: 'Partial import' },
  { fail: 0, stop: 1, expected: 'No inserts confirmed' },
  { fail: 0, stop: 2, expected: 'Partial import' },
]) {
  test(`CSV creation, fail insert ${fail}, cancel during write ${stop}`, async ({ page }) => {
    const writes: string[] = []
    await page.route('**/csv-test', async (route) => {
      const { sql, params } = route.request().postDataJSON()
      if (!sql.includes('information_schema.tables')) {
        writes.push(sql)
        if (writes.length === 2) expect(params).toEqual(['A', 2, ''])
        if (writes.length === 3) expect(params).toEqual(['B', 3, null])
        if (writes.length === stop)
          await page.getByRole('dialog').getByText('Cancel', { exact: true }).click()
      }
      await route.fulfill({
        json:
          fail && writes.length === fail + 1
            ? { ok: false, error: { message: 'fixture' } }
            : { ok: true, result: [] },
      })
    })
    await page.locator('parker-studio').evaluate((node) => {
      Object.assign(node, { config: { dialect: 'postgresql', endpoint: '/csv-test' } })
    })
    await expect(page.getByText('No tables found.')).toBeVisible()
    await page.getByTitle('Create table').click()
    await page.getByText('Create from CSV').click()
    const d = page.getByRole('dialog')
    await d.getByLabel('CSV file').setInputFiles({
      name: 'items.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('label;quantity;note\nA;2;\nB;3'),
    })
    await d.getByLabel('Separator').selectOption(';')
    await d.getByLabel('Table name').fill('a"b')
    await d.getByText('Preview SQL').click()
    await expect(d.locator('pre')).toContainText('CREATE TABLE "a""b"')
    expect(writes).toHaveLength(0)
    await d.getByText('Confirm change').click()
    await expect(d.getByRole('status')).toContainText(expected)
    if (stop) await expect(d.getByRole('status')).toContainText('Cancelled')
    expect(writes).toHaveLength(stop || (fail === 1 ? 2 : 3))
    if (stop === 1) return
    expect(writes[1]).toBe('INSERT INTO "a""b" ("label", "quantity", "note") VALUES ($1, $2, $3)')
  })
}

/** Records column statements on a PostgreSQL host, and lets a test change what the server holds. */
async function columnHost(page: Page, extended = false) {
  const studio = page.locator('parker-studio')
  await studio.evaluate(async (node, extended) => {
    const host = node as import('../src').ParkerStudio
    const { sample } = await import('/sample.ts' as string)
    const query = sample(extended).queryFn
    const writes: string[] = []
    const reads: string[] = []
    host.dataset.writes = '[]'
    host.config = {
      dialect: 'postgresql',
      databaseId: 'columns',
      queryFn: async (sql: string, params: import('../src').Params) => {
        if (/^ALTER /.test(sql)) {
          writes.push(sql)
          host.dataset.writes = JSON.stringify(writes)
          if (host.dataset.refuse) throw Error('cannot cast')
          return []
        }
        if (writes.length) reads.push(sql)
        host.dataset.reads = JSON.stringify(reads)
        const rows = await query(sql, params)
        if (sql.includes('AS identity_kind') && host.dataset.changed)
          return rows.map((row: object) => ({ ...row, required: 0 }))
        if (writes.some((write) => write.includes('DROP COLUMN')))
          return rows.filter((row: { field?: string }) => row.field !== 'owner')
        return rows
      },
    }
  }, extended)
  return studio
}

async function openColumn(page: Page, change: string, column: string) {
  const dialog = page.getByRole('dialog')
  await page.getByRole('button', { name: 'Alter table', exact: true }).click()
  await dialog.getByLabel('Change').selectOption(change)
  await dialog.getByLabel('Column name').selectOption(column)
  return dialog
}

test('changes only what differs and keeps the form when the server refuses', async ({ page }) => {
  const studio = await columnHost(page)
  await page.getByRole('button', { name: 'Structure', exact: true }).click()
  const dialog = await openColumn(page, 'Change column', 'owner')
  const click = (name: string) => dialog.getByRole('button', { name, exact: true }).click()
  await expect(dialog.getByLabel('Nullable')).not.toBeChecked()
  await click('Preview SQL')
  await expect(dialog.getByRole('alert')).toHaveText('Nothing was changed.')
  await dialog.getByLabel('Nullable').check()
  await click('Preview SQL')
  await expect(dialog.locator('pre')).toHaveText(
    'ALTER TABLE "public"."projects"\n  ALTER COLUMN "owner" DROP NOT NULL',
  )
  // Nothing is lost, so no acknowledgement is asked.
  await expect(dialog.getByRole('checkbox')).toHaveCount(0)
  await click('Back to form')
  await dialog.getByLabel('Data type').selectOption('TEXT')
  await dialog.getByLabel('Default', { exact: true }).selectOption('set')
  await dialog.getByLabel('New default value').fill("O'Brien")
  await click('Preview SQL')
  const statement = [
    'ALTER TABLE "public"."projects"',
    '  ALTER COLUMN "owner" DROP DEFAULT,',
    '  ALTER COLUMN "owner" TYPE TEXT,',
    '  ALTER COLUMN "owner" DROP NOT NULL,',
    `  ALTER COLUMN "owner" SET DEFAULT 'O''Brien'`,
  ].join('\n')
  await expect(dialog.locator('pre')).toHaveText(statement)
  await expect(dialog.getByRole('button', { name: 'Confirm change' })).toBeDisabled()
  await studio.evaluate((node) => {
    node.dataset.refuse = 'yes'
  })
  await dialog.getByRole('checkbox').check()
  await click('Confirm change')
  await expect(dialog.getByRole('alert')).toHaveText('cannot cast')
  await expect(dialog.getByLabel('Data type')).toHaveValue('TEXT')
  await expect(dialog.getByLabel('New default value')).toHaveValue("O'Brien")
  await expect(studio).toHaveAttribute('data-writes', JSON.stringify([statement]))
})

test('does not send a change to a column that was altered meanwhile', async ({ page }) => {
  const studio = await columnHost(page)
  await page.getByRole('button', { name: 'Structure', exact: true }).click()
  const dialog = await openColumn(page, 'Change column', 'name')
  await dialog.getByLabel('Data type').selectOption('TEXT')
  await dialog.getByRole('button', { name: 'Preview SQL' }).click()
  await studio.evaluate((node) => {
    node.dataset.changed = 'yes'
  })
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: 'Confirm change' }).click()
  await expect(dialog.getByRole('alert')).toHaveText(
    'The column changed on the server. Review it again.',
  )
  // The form shows the column as it is now.
  await expect(dialog.getByLabel('Nullable')).toBeChecked()
  await expect(dialog.getByLabel('Data type')).toHaveValue('')
  await expect(studio).toHaveAttribute('data-writes', '[]')
})

test('limits what key and identity columns offer', async ({ page }) => {
  await columnHost(page, true)
  await page.getByRole('button', { name: 'Structure', exact: true }).click()
  const dialog = await openColumn(page, 'Change column', 'id')
  await expect(dialog.getByLabel('Nullable')).toBeDisabled()
  await expect(dialog.getByLabel('Default', { exact: true })).toBeDisabled()
  await expect(dialog.getByText('can only change between INTEGER and BIGINT')).toBeVisible()
  await expect(dialog.locator('option[value="TEXT"]')).toBeDisabled()
  await dialog.getByLabel('Change').selectOption('Drop column')
  await dialog.getByLabel('Column name').selectOption('id')
  await expect(dialog.getByText('Primary key columns cannot be dropped here.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Preview SQL' }).click()
  await expect(dialog.getByRole('alert')).toContainText('cannot be dropped')
})

test('drops a filtered and sorted column after acknowledgement', async ({ page }) => {
  const studio = await columnHost(page)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('Filter')
  await click('Column')
  await page.getByRole('option', { name: /^owner/ }).click()
  await page.getByPlaceholder('Value').fill('Ava')
  await click('Apply filters')
  await page
    .getByRole('columnheader', { name: /^owner\b/ })
    .getByRole('button')
    .click()
  await click('Structure')
  const dialog = await openColumn(page, 'Drop column', 'owner')
  await expect(dialog.getByText('character varying(80)')).toBeVisible()
  await click('Preview SQL')
  await expect(dialog.locator('pre')).toHaveText(
    'ALTER TABLE "public"."projects" DROP COLUMN "owner"',
  )
  await expect(dialog.getByRole('button', { name: 'Confirm change' })).toBeDisabled()
  await dialog.getByRole('checkbox').check()
  await click('Confirm change')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('columnheader', { name: /^name\b/ })).toBeVisible()
  await expect(page.getByRole('columnheader', { name: /^owner\b/ })).toHaveCount(0)
  await expect(page.getByRole('gridcell').first()).toBeVisible()
  await expect(page.getByRole('alert')).toBeEmpty()
  const reads: string[] = JSON.parse((await studio.getAttribute('data-reads')) ?? '[]')
  expect(reads.some((sql) => sql.startsWith('SELECT "id"'))).toBe(true)
  expect(reads.filter((sql) => sql.startsWith('SELECT "') && sql.includes('"owner"'))).toEqual([])
})

test('names each casualty once and warns about a serial limit', async ({ page }) => {
  const studio = page.locator('parker-studio')
  await studio.evaluate(async (node) => {
    const { sample } = await import('/sample.ts' as string)
    const query = sample().queryFn
    ;(node as import('../src').ParkerStudio).config = {
      dialect: 'postgresql',
      databaseId: 'serial',
      queryFn: async (sql: string, params: import('../src').Params) => {
        const rows = await query(sql, params)
        if (sql.includes('AS size'))
          return [
            { name: 'twice', kind: 'f', size: 1 },
            { name: 'twice', kind: 'i', size: 1 },
          ]
        if (!sql.includes('AS identity_kind')) return rows
        return rows.map((row: object) => ({
          ...row,
          dtype: 'integer',
          fallback: "nextval('projects_tasks_seq'::regclass)",
          key_column: 0,
        }))
      },
    }
  })
  await page.getByRole('button', { name: 'Structure', exact: true }).click()
  const dialog = await openColumn(page, 'Change column', 'tasks')
  await dialog.getByLabel('Data type').selectOption('BIGINT')
  await dialog.getByRole('button', { name: 'Preview SQL' }).click()
  await expect(dialog.getByText('Change it with ALTER SEQUENCE.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Back to form' }).click()
  await dialog.getByLabel('Change').selectOption('Drop column')
  await dialog.getByLabel('Column name').selectOption('tasks')
  await expect(dialog.locator('p.mono')).toBeVisible()
  await dialog.getByRole('button', { name: 'Preview SQL' }).click()
  await expect(dialog.getByText('Also removes or changes: twice.')).toBeVisible()
})
