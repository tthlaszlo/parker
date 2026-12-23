import { expect, type Page, test } from '@playwright/test'
import type { Config, ParkerStudio, RequestBody } from '../src'

type Reply = (body: RequestBody) => unknown

// The host answers from Node, so each test controls the reported row counts.
async function connect(page: Page, dialect: Config['dialect'], reply: Reply) {
  await page.route('**/lost-writes', async (route) => {
    await route.fulfill({ json: { ok: true, result: reply(route.request().postDataJSON()) } })
  })
  await page.goto('/')
  await page.locator('parker-studio').evaluate((node: ParkerStudio, engine) => {
    node.config = {
      dialect: engine,
      databaseId: 'lost-writes',
      endpoint: '/lost-writes',
      onEvent: (event, data) => {
        if (event === 'saved') node.dataset.saved = JSON.stringify(data)
      },
      onError: (error) => {
        node.dataset.error = error.message
      },
    }
  }, dialect)
}

function table(rows: () => unknown[][], write: Reply): Reply {
  return (body) => {
    if (body.type !== 'query' || !body.sql.startsWith('SELECT')) return write(body)
    if (body.sql.includes('information_schema.tables')) return [['public', 'items', 'BASE TABLE']]
    if (body.sql.includes('information_schema.columns'))
      return [
        ['id', 'integer', 'NO', null, 1],
        ['label', 'text', 'YES', null, 0],
      ]
    return rows()
  }
}
const affected = (rowCount: number | string) => ({ columns: [], rows: [], rowCount })
const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click()
const confirm = (page: Page, name: string) =>
  page.getByRole('dialog').getByRole('button', { name, exact: true }).click()

test('keeps the record draft when an update matches no row', async ({ page }) => {
  // Drivers can report counts as strings.
  const counts = [0, '0', 1]
  const writes: unknown[] = []
  await connect(
    page,
    'postgresql',
    table(
      () => [[1, writes.length > 2 ? 'Changed' : 'Alpha']],
      (body) => {
        writes.push(body)
        return affected(counts[writes.length - 1])
      },
    ),
  )
  const studio = page.locator('parker-studio')
  const dialog = page.getByRole('dialog')
  const label = dialog.getByRole('textbox', { name: 'label', exact: true })
  await page.getByLabel('Select row 1', { exact: true }).check()
  await click(page, 'Edit')
  await label.fill('Changed')
  for (const attempt of [1, 2]) {
    await click(page, 'Save')
    await expect(dialog.getByRole('alert')).toContainText('No row was changed')
    await expect(label).toHaveValue('Changed')
    await expect(studio).not.toHaveAttribute('data-saved')
    await expect(studio).toHaveAttribute('data-error', /No row was changed/)
    expect(writes).toHaveLength(attempt)
  }
  await click(page, 'Save')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByRole('gridcell')).toHaveText(['1', 'Changed'])
  await expect(studio).toHaveAttribute('data-saved', '{"count":1}')
  expect(writes).toHaveLength(3)
})

test('keeps the record form closed for changes staged while it loads', async ({ page }) => {
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/slow-record', async (route) => {
    const { sql } = route.request().postDataJSON()
    // The form reads the hidden column before it opens.
    const hidden = sql.startsWith('SELECT "note"')
    if (hidden) await held
    const result = sql.includes('information_schema.tables')
      ? [['public', 'items', 'BASE TABLE']]
      : sql.includes('information_schema.columns')
        ? [
            ['id', 'integer', 'NO', null, 1],
            ['label', 'text', 'YES', null, 0],
            ['note', 'jsonb', 'YES', null, 0],
          ]
        : hidden
          ? [['{}']]
          : [[1, 'Alpha']]
    await route.fulfill({ json: { ok: true, result } })
  })
  await page.goto('/')
  await page.locator('parker-studio').evaluate((node: ParkerStudio) => {
    node.config = { dialect: 'postgresql', databaseId: 'slow-record', endpoint: '/slow-record' }
  })
  const dialog = page.getByRole('dialog')
  const reading = page.waitForRequest((r) => !!r.postData()?.includes('SELECT \\"note'))
  await page.getByRole('gridcell', { name: '1', exact: true }).dblclick()
  await reading
  await page.getByRole('gridcell', { name: 'Alpha' }).dblclick()
  await dialog.locator('textarea').fill('Changed')
  await click(page, 'Stage change')
  await expect(page.getByText('Changed rows: 1')).toBeVisible()
  const read = page.waitForResponse('**/slow-record')
  release()
  await (await read).finished()
  // Lets the answer reach the view.
  await page.evaluate(() => new Promise((done) => setTimeout(done, 100)))
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText('Changed rows: 1')).toBeVisible()
})

test('reports a single delete that matches no row and refreshes the grid', async ({ page }) => {
  let deletes = 0
  await connect(
    page,
    'mysql',
    table(
      () => (deletes ? [[2, 'Beta']] : [[1, 'Alpha']]),
      () => {
        deletes++
        return affected(0)
      },
    ),
  )
  await page.getByLabel('Select row 1', { exact: true }).check()
  await click(page, 'Delete')
  await confirm(page, 'Delete')
  await expect(page.getByRole('alert')).toContainText('Records not found for deletion: 1')
  await expect(page.getByRole('gridcell')).toHaveText(['2', 'Beta'])
  await expect(page.locator('parker-studio')).not.toHaveAttribute('data-saved')
  expect(deletes).toBe(1)
})

test('counts only the deleted rows of a batch', async ({ page }) => {
  let deleted = false
  await connect(
    page,
    'mariadb',
    table(
      () =>
        deleted
          ? [[3, 'Gamma']]
          : [
              [1, 'Alpha'],
              [2, 'Beta'],
              [3, 'Gamma'],
            ],
      (body) => {
        if (body.type !== 'transaction') throw Error('Expected one transaction')
        deleted = true
        return [affected(1), affected(0)]
      },
    ),
  )
  for (const row of [1, 2]) await page.getByLabel(`Select row ${row}`, { exact: true }).check()
  await click(page, 'Delete')
  await confirm(page, 'Delete')
  await expect(page.getByRole('alert')).toContainText('Records not found for deletion: 1')
  await expect(page.getByRole('gridcell')).toHaveText(['3', 'Gamma'])
  await expect(page.locator('parker-studio')).toHaveAttribute('data-saved', '{"count":1}')
})

for (const dialect of ['redis', 'valkey'] as const)
  test(`${dialect} reports writes to an expired key and keeps the string draft`, async ({
    page,
  }) => {
    let live = true
    let value = 'original'
    const writes: string[][] = []
    await connect(page, dialect, (body) => {
      if (body.type !== 'command') throw Error('Expected a command')
      const [command] = body.args
      if (command === 'SCAN') return ['0', ['session']]
      if (command === 'TYPE') return live ? 'string' : 'none'
      if (command === 'TTL') return live ? 60 : -2
      if (command === 'GET') return live ? value : null
      writes.push(body.args)
      if (command === 'EXPIRE') return Number(live)
      if (live) value = body.args[2]
      return live ? 'OK' : null
    })
    const dialog = page.getByRole('dialog')
    const box = dialog.getByRole('textbox', { name: 'Value', exact: true })
    await expect(page.locator('main pre')).toHaveText('original')
    await click(page, 'TTL')
    await dialog.getByPlaceholder('Seconds').fill('120')
    live = false
    await click(page, 'Save')
    await expect(page.getByRole('alert')).toContainText('The key no longer exists')
    await click(page, 'Edit')
    await box.fill('typed by hand')
    await click(page, 'Save')
    await expect(dialog.getByRole('alert')).toContainText('The key no longer exists')
    await expect(box).toHaveValue('typed by hand')
    expect(writes).toEqual([
      ['EXPIRE', 'session', '120'],
      ['SET', 'session', 'typed by hand', 'XX', 'KEEPTTL'],
    ])
    live = true
    await click(page, 'Save')
    await expect(dialog).toHaveCount(0)
    await expect(page.locator('main pre')).toHaveText('typed by hand')
  })
