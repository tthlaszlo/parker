import { readFile } from 'node:fs/promises'
import { expect, type Page, test } from '@playwright/test'
import type { ParkerStudio } from '../src'

async function start(page: Page, format: string, filtered = true) {
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const dialog = page.getByRole('dialog')
  if (filtered) await dialog.getByLabel('Scope').selectOption('All filtered rows')
  await dialog.getByLabel('Format').selectOption(format)
  await dialog.getByText('Download').click()
}

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await page.getByText('Structure', { exact: true }).waitFor()
})

test('exports selected rows in grid order without hidden keys via the download fallback', async ({
  page,
}) => {
  await page.evaluate(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined })
  })
  await page.getByText('Columns', { exact: true }).click()
  await page.getByRole('dialog').getByLabel('id', { exact: true }).uncheck()
  await page.getByText('Apply', { exact: true }).click()
  for (const i of [3, 1]) await page.getByLabel(`Select row ${i}`, { exact: true }).check()
  const saved = page.waitForEvent('download')
  await start(page, 'JSON', false)
  const file = await saved
  expect(file.suggestedFilename()).toBe('export.json')
  expect(JSON.parse(await readFile(await file.path(), 'utf8'))).toEqual({
    columns: ['name', 'status', 'owner', 'tasks', 'created_at'],
    rows: [
      ['Field Notes 1', 'Active', 'Ava', 0, '2026-03-01'],
      ['Juniper 3', 'Archived', 'Kai', 34, '2026-03-03'],
    ],
  })
})

for (const format of ['CSV', 'JSON']) {
  test(`${format} keeps the projection, filter, order and escaping across pages`, async ({
    page,
  }) => {
    await page.locator('parker-studio').evaluate((node) => {
      Object.assign(window, {
        async showSaveFilePicker({ suggestedName }: { suggestedName: string }) {
          return (await navigator.storage.getDirectory()).getFileHandle(suggestedName, {
            create: true,
          })
        },
      })
      const studio = node as ParkerStudio
      studio.config = {
        dialect: 'postgresql',
        queryFn: async (sql, params) => {
          if (sql.includes('information_schema.tables')) return [['public', 'items', 'BASE TABLE']]
          if (sql.includes('information_schema.columns'))
            return [
              ['id', 'integer', 'NO', null, 1],
              ['note', 'text', 'YES', null, 0],
              ['rank', 'integer', 'NO', null, 0],
            ]
          if (!sql.includes('LIMIT 500')) return [[1, 'sample', 1]]
          const query =
            'SELECT "note", "rank" FROM "public"."items" WHERE "id" > $1 ORDER BY "rank" DESC, "id" ASC LIMIT 500 OFFSET '
          if (!sql.startsWith(query) || Object.values(params)[0] !== '7')
            throw Error('Unexpected export statement')
          const start = Number(sql.slice(query.length))
          if (![0, 500, 1000].includes(start)) throw Error('Unexpected offset')
          const rows = Array.from({ length: Math.min(500, 1001 - start) }, (_, i) => {
            const n = start + i
            const value =
              n === 499 ? 'a,"b"\r\n🍐' : n === 500 ? '=1+2' : n === 1000 ? null : 'item'
            return [1001 - n, value]
          })
          return { columns: ['rank', 'note'], rows }
        },
      }
    })
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
    await click('Columns')
    await page.getByRole('dialog').getByLabel('id', { exact: true }).uncheck()
    await click('Apply')
    await click('Filter')
    await page.getByLabel('Operator').selectOption('>')
    await page.getByPlaceholder('Value').fill('7')
    await click('Apply filters')
    const rank = page.getByRole('columnheader', { name: /^rank\b/ })
    await rank.getByRole('button').click()
    await expect(rank).toHaveAttribute('aria-sort', 'ascending')
    await rank.getByRole('button').click()
    await expect(rank).toHaveAttribute('aria-sort', 'descending')
    await start(page, format)
    await expect(page.getByRole('progressbar')).toHaveCount(0)
    await expect(page.getByRole('alert')).toBeEmpty()
    const content = await page.evaluate(async (name) => {
      const handle = await (await navigator.storage.getDirectory()).getFileHandle(name)
      return (await handle.getFile()).text()
    }, `export.${format.toLowerCase()}`)
    if (format === 'JSON') {
      const data = JSON.parse(content)
      expect(data.columns).toEqual(['note', 'rank'])
      expect(data.rows).toHaveLength(1001)
      expect(data.rows.slice(499, 501)).toEqual([
        ['a,"b"\r\n🍐', 502],
        ['=1+2', 501],
      ])
      expect(data.rows.at(-1)).toEqual([null, 1])
    } else {
      expect(content.startsWith('note,rank\r\nitem,1001')).toBe(true)
      expect(content).toContain(`item,503\r\n"a,""b""\r\n🍐",502\r\n"'=1+2",501\r\nitem,500`)
      expect(content.endsWith('item,2\r\n,1')).toBe(true)
      expect(content.split('\r\n')).toHaveLength(1003)
    }
  })
}

test('cancels the pending read and output, reports failures and allows a fresh export', async ({
  page,
}) => {
  const studio = page.locator('parker-studio')
  await studio.evaluate((node) => {
    const element = node as ParkerStudio
    const base = element.config
    const query = base?.queryFn
    if (!base || !query) throw Error('Missing fixture')
    let attempt = 0
    element.config = {
      ...base,
      openExport: async () => {
        attempt++
        return new WritableStream({
          abort() {
            element.dataset.aborts = String(attempt)
          },
          close() {
            element.dataset.closed = String(attempt)
          },
        })
      },
      queryFn: async (sql, params, options) => {
        if (!sql.includes('LIMIT 500')) return query(sql, params, options)
        if (sql.endsWith('OFFSET 0'))
          return Array.from({ length: 500 }, (_, i) => [i, 'name', null, null, null, null])
        if (attempt === 1 || attempt === 4) {
          element.dataset.pending = String(attempt)
          return new Promise((_, reject) =>
            options.signal.addEventListener(
              'abort',
              () => {
                element.dataset.cancelled = String(attempt)
                reject(options.signal.reason)
              },
              { once: true },
            ),
          )
        }
        if (attempt === 2) throw Error('Fixture unavailable')
        return []
      },
    }
  })
  await start(page, 'JSON')
  await expect(studio).toHaveAttribute('data-pending', '1')
  await page.getByText('Cancel export · 500').click()
  await expect(studio).toHaveAttribute('data-cancelled', '1')
  await expect(studio).toHaveAttribute('data-aborts', '1')
  await expect(page.getByRole('alert')).toBeEmpty()
  await start(page, 'JSON')
  await expect(page.getByRole('alert')).toContainText('Fixture unavailable')
  await expect(studio).toHaveAttribute('data-aborts', '2')
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  await start(page, 'JSON')
  await expect(studio).toHaveAttribute('data-closed', '3')
  await expect(page.getByRole('alert')).toBeEmpty()
  await start(page, 'JSON')
  await expect(studio).toHaveAttribute('data-pending', '4')
  await studio.evaluate((node) => {
    ;(node as ParkerStudio).config = undefined
  })
  await expect(studio).toHaveAttribute('data-cancelled', '4')
  await expect(studio).toHaveAttribute('data-aborts', '4')
  await expect(studio).toHaveAttribute('data-closed', '3')
})

for (const format of ['CSV', 'JSON']) {
  test(`${format} bounds peak heap and waits for writes during a large export`, async ({
    page,
  }) => {
    const studio = page.locator('parker-studio')
    await studio.evaluate((node) => {
      const element = node as ParkerStudio
      const base = element.config
      const query = base?.queryFn
      if (!base || !query) throw Error('Missing fixture')
      let bytes = 0,
        batches = 0
      element.config = {
        ...base,
        queryFn: async (sql, params, options) => {
          if (!sql.includes('LIMIT 500')) return query(sql, params, options)
          const offset = Number(sql.split('OFFSET ')[1])
          if (offset !== batches * 500) throw Error('Read ahead of the writer')
          if (offset === 100000) return []
          return Array.from({ length: 500 }, (_, i) => [
            offset + i,
            String(offset + i).padEnd(2048, 'x'),
            null,
            null,
            null,
            null,
          ])
        },
        openExport: async () =>
          new WritableStream({
            async write(chunk) {
              bytes += chunk.byteLength
              if (chunk.byteLength > 1000) {
                await new Promise((resolve) => setTimeout(resolve, 1))
                batches++
              }
            },
            close() {
              element.dataset.bytes = String(bytes)
            },
          }),
      }
    })
    await studio.getByText('Structure', { exact: true }).waitFor()
    const cdp = await page.context().newCDPSession(page)
    async function usage() {
      const heap = await cdp.send('Runtime.getHeapUsage')
      return heap.usedSize + heap.backingStorageSize
    }
    await cdp.send('HeapProfiler.collectGarbage')
    const baseline = await usage()
    let peak = baseline
    await start(page, format)
    while (await page.getByRole('progressbar').count()) {
      peak = Math.max(peak, await usage())
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await expect(page.getByRole('alert')).toBeEmpty()
    const bytes = Number(await studio.getAttribute('data-bytes'))
    expect(bytes).toBeGreaterThan(200_000_000)
    console.log(format, 'output bytes', bytes, 'sampled peak heap growth', peak - baseline)
    expect(peak - baseline).toBeLessThan(96 * 1024 * 1024)
  })
}

test('dismissing the native picker does not start a filtered query or report an error', async ({
  page,
}) => {
  await page.evaluate(() => {
    Object.assign(window, {
      async showSaveFilePicker() {
        document.body.dataset.picker = 'opened'
        throw new DOMException('Dismissed', 'AbortError')
      },
    })
    const element = document.querySelector('parker-studio')
    const config = element?.config
    const query = config?.queryFn
    if (!element || !config || !query) throw Error('Missing fixture')
    element.config = {
      ...config,
      queryFn: async (sql, params, options) => {
        if (sql.includes('LIMIT 500')) document.body.dataset.read = 'started'
        return query(sql, params, options)
      },
    }
  })
  await start(page, 'CSV')
  await expect(page.locator('body')).toHaveAttribute('data-picker', 'opened')
  await expect(page.getByRole('progressbar')).toHaveCount(0)
  await expect(page.locator('body')).not.toHaveAttribute('data-read', 'started')
  await expect(page.getByRole('alert')).toBeEmpty()
})

test('console transfer follows display order, tab selection and reruns', async ({ page }) => {
  const rows = [
    ['a,"é"\nb', null],
    ['skip', 1],
    ['', '=sum(A1)'],
  ]
  const columns = ['name', 'note']
  await page.getByText('SQL console', { exact: true }).click()
  await page.locator('.cm-content').fill('SELECT 1; SELECT 2; SELECT 3')
  await page.locator('parker-studio').evaluate(
    (node, result) => {
      Object.defineProperty(window, 'showSaveFilePicker', { value: undefined })
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: (text: string) => (document.title = text) },
      })
      ;(node as ParkerStudio).config!.queryFn = async () => ({
        statementResults: [{ result }, { result: [{ other: 1 }] }, { result: [] }],
      })
    },
    { columns, rows },
  )
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('Run all')
  const first = page.getByLabel('Select row 1', { exact: true })
  await page.getByLabel('Select row 3').check()
  await first.check()
  await click('Query 2')
  await expect(first).not.toBeChecked()
  await click('Query 3')
  await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeDisabled()
  await click('Query 1')
  await expect(first).toBeChecked()
  await click('Export')
  await click('Copy CSV')
  await expect
    .poll(() => page.evaluate(() => document.querySelector('title')?.textContent))
    .toBe('"name","note"\r\n"a,""é""\nb",\r\n"","\'=sum(A1)"')
  await click('Export')
  await page.getByLabel('Scope').selectOption('Current rows')
  await click('Copy JSON')
  await expect(page).toHaveTitle(JSON.stringify(rows.map(([name, note]) => ({ name, note }))))
  for (const format of ['JSON', 'CSV', 'XLSX']) {
    const saved = page.waitForEvent('download')
    await start(page, format, false)
    const bytes = await readFile(await (await saved).path())
    if (format === 'JSON')
      expect(JSON.parse(bytes.toString())).toEqual({ columns, rows: [rows[0], rows[2]] })
    else if (format === 'CSV')
      expect(bytes.toString()).toBe('name,note\r\n"a,""é""\nb",\r\n,"\'=sum(A1)"')
    else expect(bytes.subarray(0, 2).toString()).toBe('PK')
  }
  await click('Run all')
  await expect(first).not.toBeChecked()
})

test('grid clipboard scopes exclude filtered streaming', async ({ page }) => {
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: (text: string) => (document.title = text) },
    }),
  )
  await page.getByLabel('Select row 2', { exact: true }).check()
  await page.getByRole('button', { name: 'Export', exact: true }).click()
  const scope = page.getByLabel('Scope')
  await scope.selectOption('All filtered rows')
  await expect(page.getByText('Copy CSV')).toBeDisabled()
  await scope.selectOption('Selected rows')
  await page.getByText('Copy JSON').click()
  await expect(page).toHaveTitle(/^\[\{"id":2,.*\}\]$/)
})

test('copies and downloads only the selected rows in every format', async ({ page }) => {
  await page.evaluate(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { value: undefined })
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (text: string) => localStorage.setItem('copied', text) },
    })
  })
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await expect(page.getByLabel('Select row 3', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Copy rows' })).toHaveCount(0)
  for (const row of [3, 1]) await page.getByLabel(`Select row ${row}`, { exact: true }).check()
  const copied = () => page.evaluate(() => localStorage.getItem('copied'))
  await click('Copy rows')
  await click('TSV')
  await expect
    .poll(copied)
    .toBe(
      'id\tname\tstatus\towner\ttasks\tcreated_at\r\n1\tField Notes 1\tActive\tAva\t0\t2026-03-01\r\n3\tJuniper 3\tArchived\tKai\t34\t2026-03-03',
    )
  await expect(page.getByText('Copied', { exact: true })).toBeVisible()
  await click('Copy rows')
  await click('CSV')
  await expect.poll(copied).toMatch(/^"id","name".*\r\n1,"Field Notes 1".*\r\n3,"Juniper 3"/)
  await click('Copy rows')
  await click('JSON')
  await expect
    .poll(async () => JSON.parse((await copied())?.replace(/^[^[].*/s, '[]') ?? '[]').length)
    .toBe(2)
  for (const format of ['CSV', 'JSON', 'XLSX']) {
    const saved = page.waitForEvent('download')
    await click('Download rows')
    await click(format)
    const file = await saved
    expect(file.suggestedFilename()).toBe(`export.${format.toLowerCase()}`)
    const bytes = await readFile(await file.path())
    if (format === 'JSON')
      expect(JSON.parse(bytes.toString()).rows.map((row: unknown[]) => row[0])).toEqual([1, 3])
    else if (format === 'CSV') expect(bytes.toString().trim().split('\r\n')).toHaveLength(3)
    else expect(bytes.subarray(0, 2).toString()).toBe('PK')
  }
  await expect(page.getByLabel('Select row 3', { exact: true })).toBeChecked()
})

test('hides row copies and downloads when export is off', async ({ page }) => {
  await page.locator('parker-studio').evaluate((node) => {
    const host = node as ParkerStudio
    if (!host.config) throw Error('Missing fixture')
    host.config = { ...host.config, features: { export: false } }
  })
  await page.getByLabel('Select row 1', { exact: true }).check()
  await expect(page.getByText('1 selected')).toBeVisible()
  await expect(page.getByRole('button', { name: /rows$/ })).toHaveCount(0)
})
