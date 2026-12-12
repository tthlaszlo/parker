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
  await expect(page.getByText('Primary key')).toBeVisible()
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
  await page.getByText('Console', { exact: true }).click()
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
    const result = sql.includes('information_schema.tables')
      ? [{ entity: 'items', kind: 'BASE TABLE', ns: 'public' }]
      : sql.includes('information_schema.columns')
        ? [{ pk: 1, field: 'id', dtype: 'integer', nullable: 'NO', default_value: null }]
        : [[732]]
    await route.fulfill({ json: { ok: true, result } })
  })
  await page.locator('parker-studio').evaluate((node) => {
    Object.assign(node, {
      config: {
        dialect: 'mysql',
        databaseId: 'sandbox',
        endpoint: '/fixture',
        features: { readOnly: true },
      },
    })
  })
  await expect(page.getByText('732', { exact: true })).toBeVisible()
  await expect(page.getByText('Add record')).toHaveCount(0)
  await expect(page.getByText('Console')).toHaveCount(0)
  expect(requests).toHaveLength(3)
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
  await expect(page.locator('pre')).toContainText('two')
  await expect(page.getByText('Next batch')).toHaveCount(0)
})
