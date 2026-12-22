import { expect, type Locator, type Page, test } from '@playwright/test'
import type { ParkerStudio } from '../src'

type Options = { count?: number; keepAlive?: boolean; slow?: boolean }
type Host = {
  log: string[]
  names: string[]
  /** A listed table that reports no columns. */
  bare: string
  /** Holds column reads. */
  wait: boolean
  /** Holds catalog pages after the first one. */
  slow: boolean
  cancelled: number
  release: () => void
}
type Fixture = ParkerStudio & { host: Host }

/** Gives the element a synthetic database whose console statements create and drop tables. */
async function connect(
  studio: Locator,
  { count = 2, keepAlive = false, slow = false }: Options = {},
) {
  await studio.evaluate(
    (node, { count, keepAlive, slow }) => {
      const element = node as Fixture
      const names = Array.from({ length: count }, (_, i) => `t${String(i).padStart(4, '0')}`)
      const host: Host = { log: [], names, bare: '', wait: false, slow, cancelled: 0, release() {} }
      element.host = host
      const held = () =>
        new Promise<void>((resolve) => {
          host.release = resolve
        })
      element.config = {
        dialect: 'postgresql',
        databaseId: 'console-return',
        keepAlive,
        batchSizes: count < 100 ? { tables: 1 } : {},
        features: { snippets: false },
        queryFn: async (sql, params, { signal }) => {
          if (sql.includes('information_schema.tables') && !sql.includes('AS owner_name')) {
            const size = Number(/LIMIT (\d+)/.exec(sql)?.[1])
            const offset = Number(/OFFSET (\d+)/.exec(sql)?.[1])
            host.log.push('tables')
            const page = host.names.slice(offset, offset + size)
            signal.addEventListener('abort', () => host.cancelled++)
            if (host.slow && offset) await held()
            return page.map((name) => ['public', name, 'BASE TABLE'])
          }
          if (sql.includes('information_schema.columns')) {
            // The first read picks its table and names it.
            const early = sql.includes('AS owner_name')
            const name = early ? host.names[0] : String(Object.values(params)[1])
            host.log.push(`columns ${name}`)
            if (host.wait) await held()
            if (!host.names.includes(name) || name === host.bare) return []
            const id = ['id', 'integer', 'NO', null, 1]
            return [early ? [...id, null, null, null, null, 'public', name] : id]
          }
          const read = /FROM "public"\."(\w+)"/.exec(sql)?.[1]
          if (read) {
            host.log.push(`rows ${read}`)
            if (!host.names.includes(read)) throw Error(`Missing table ${read}`)
            return [[`${read} row`]]
          }
          host.log.push('console')
          const created = /CREATE TABLE (\w+)/.exec(sql)?.[1]
          if (sql.includes('unattended')) {
            // Like fetch: the request ends at once and the server finishes later.
            void held().then(() => host.names.push(created ?? ''))
            return new Promise((_, reject) => {
              signal.addEventListener('abort', () => reject(signal.reason))
            })
          }
          if (created) host.names.push(created)
          const dropped = /DROP TABLE (\w+)/.exec(sql)?.[1]
          if (dropped) host.names = host.names.filter((name) => name !== dropped)
          if (sql.includes('hang')) await held()
          if (sql.includes('fail')) throw Error('Statement failed')
          return { columns: ['done'], rows: [[1]] }
        },
      }
    },
    { count, keepAlive, slow },
  )
}
const host = (studio: Locator) => ({
  take: () => studio.evaluate((node) => (node as Fixture).host.log.splice(0)),
  set: (values: Partial<Host>) =>
    studio.evaluate((node, values) => {
      Object.assign((node as Fixture).host, values)
    }, values),
  release: () => studio.evaluate((node) => (node as Fixture).host.release()),
})
const button = (scope: Locator, name: string) => scope.getByRole('button', { name, exact: true })
const shown = (scope: Locator, name: string) =>
  expect(scope.getByText(`${name} row`, { exact: true })).toBeVisible()
async function visit(studio: Locator, sql?: string, done = 'done') {
  await button(studio, 'SQL console').click()
  if (sql) {
    await studio.locator('.cm-content').fill(sql)
    await button(studio, 'Run').click()
    await expect(studio.locator('.output, [role="alert"]').filter({ hasText: done })).toHaveCount(1)
  }
}
const browse = (studio: Locator) => button(studio, 'Tables').click()

async function start(page: Page, options?: Options) {
  await page.goto('/')
  const studio = page.locator('parker-studio')
  await expect(studio.locator('[data-table]').first()).toBeVisible()
  await connect(studio, options)
  await shown(studio, 't0000')
  return studio
}

test('returns to a large catalog after a long time with one request', async ({ page }) => {
  await page.clock.install()
  const studio = await start(page, { count: 2500 })
  const { take } = host(studio)
  await expect(studio.getByText('Tables (2,500)', { exact: true })).toBeVisible()
  await visit(studio)
  await take()
  await page.clock.fastForward('10:00')
  await browse(studio)
  await shown(studio, 't0000')
  await expect(studio.getByText('Tables (2,500)', { exact: true })).toBeVisible()
  expect(await take()).toEqual(['rows t0000'])
})

test('lists a table created in the console', async ({ page }) => {
  const studio = await start(page)
  await visit(studio, 'CREATE TABLE added (id int)')
  await browse(studio)
  await expect(button(studio, 'added')).toBeVisible()
})

test('reads the schema again after a failed statement', async ({ page }) => {
  const studio = await start(page)
  await visit(studio, 'CREATE TABLE added (id int) -- fail', 'Statement failed')
  await browse(studio)
  await expect(button(studio, 'added')).toBeVisible()
})

test('reads the schema again after a statement left while running', async ({ page }) => {
  const studio = await start(page)
  const { take, release } = host(studio)
  await button(studio, 'SQL console').click()
  await studio.locator('.cm-content').fill('CREATE TABLE added (id int) -- hang')
  await take()
  await button(studio, 'Run').click()
  await expect.poll(take).toEqual(['console'])
  await browse(studio)
  await expect(button(studio, 'added')).toBeVisible()
  expect(await take()).toContain('tables')
  // The list read while the statement ran is not kept once it ends.
  await release()
  await visit(studio)
  await take()
  await browse(studio)
  await shown(studio, 't0000')
  expect(await take()).toContain('tables')
})

test('reads the schema again after a cancelled statement that the server finishes', async ({
  page,
}) => {
  const studio = await start(page)
  const { take, release } = host(studio)
  await button(studio, 'SQL console').click()
  await studio.locator('.cm-content').fill('CREATE TABLE added (id int) -- unattended')
  await take()
  await button(studio, 'Run').click()
  await expect.poll(take).toEqual(['console'])
  await browse(studio)
  await shown(studio, 't0000')
  await expect(button(studio, 't0001')).toBeVisible()
  await expect(button(studio, 'added')).toHaveCount(0)
  await release()
  await visit(studio)
  await browse(studio)
  await expect(button(studio, 'added')).toBeVisible()
  // From then on the list is kept again.
  await expect(studio.getByText('Loading the rest of the tables…')).toHaveCount(0)
  await visit(studio)
  await take()
  await browse(studio)
  await shown(studio, 't0000')
  expect(await take()).toEqual(['rows t0000'])
})

test('reads columns again after a failure in a view that outlived the kept schema', async ({
  page,
}) => {
  const studio = await start(page)
  const { take, set, release } = host(studio)
  await button(studio, 'SQL console').click()
  await studio.locator('.cm-content').fill('ALTER TABLE t0000 ADD note text -- hang')
  await take()
  await button(studio, 'Run').click()
  await expect.poll(take).toEqual(['console'])
  await browse(studio)
  await shown(studio, 't0000')
  await expect(button(studio, 't0001')).toBeVisible()
  await release()
  await set({ names: ['t0001'] })
  await button(studio, 'Refresh data').click()
  await expect(studio.getByRole('alert')).toContainText('Missing table t0000')
  await set({ names: ['t0000', 't0001'] })
  await button(studio, 't0001').click()
  await shown(studio, 't0001')
  await take()
  await button(studio, 't0000').click()
  await shown(studio, 't0000')
  expect(await take()).toEqual(['columns t0000', 'rows t0000'])
})

test('keeps the schema after statements that only read or write rows', async ({ page }) => {
  const studio = await start(page)
  const { take } = host(studio)
  await expect(button(studio, 't0001')).toBeVisible()
  await visit(studio, 'SELECT 1; SHOW search_path; DELETE FROM notes')
  await take()
  await browse(studio)
  await shown(studio, 't0000')
  expect(await take()).toEqual(['rows t0000'])
})

test('clears the kept schema on refresh, reset, reload and connection change', async ({ page }) => {
  const studio = await start(page)
  const { take } = host(studio)
  await expect(button(studio, 't0001')).toBeVisible()
  const fresh = ['tables', 'columns t0000', 'rows t0000']
  const again = async (action: () => Promise<unknown>) => {
    await take()
    await action()
    await shown(studio, 't0000')
    await expect(button(studio, 't0001')).toBeVisible()
    const log = await take()
    for (const request of fresh) expect(log).toContain(request)
  }
  await again(() => button(studio, 'Refresh schema').click())
  await again(() => studio.evaluate((node) => (node as Fixture).refresh()))
  await again(() => studio.evaluate((node) => (node as Fixture).reset()))
  await again(() =>
    studio.evaluate((node) => {
      const element = node as Fixture
      element.config = { ...element.config!, databaseId: 'other' }
    }),
  )
  // Also from the console, where no list is shown.
  await again(async () => {
    await visit(studio)
    await studio.evaluate((node) => (node as Fixture).refresh())
  })
})

test('keeps the schema of two elements apart', async ({ page }) => {
  const first = (await start(page)).first()
  await first.evaluate((node) => {
    const second = document.createElement('parker-studio')
    second.id = 'second'
    node.after(second)
  })
  const second = page.locator('#second')
  await connect(second)
  await shown(second, 't0000')
  await visit(second)
  await visit(first, 'CREATE TABLE added (id int)')
  await host(second).take()
  await browse(second)
  await shown(second, 't0000')
  expect(await host(second).take()).toEqual(['rows t0000'])
  await expect(button(second, 'added')).toHaveCount(0)
  await browse(first)
  await expect(button(first, 'added')).toBeVisible()
})

for (const keepAlive of [true, false])
  test(`${keepAlive ? 'keeps' : 'releases'} the schema of a detached element`, async ({ page }) => {
    const studio = await start(page, { keepAlive })
    const { take } = host(studio)
    await expect(button(studio, 't0001')).toBeVisible()
    await take()
    await studio.evaluate((node) => {
      const parent = node.parentElement!
      node.remove()
      parent.append(node)
    })
    await shown(studio, 't0000')
    await visit(studio)
    await browse(studio)
    await shown(studio, 't0000')
    const log = await take()
    expect(log.filter((request) => request !== 'rows t0000')).toEqual(
      keepAlive ? [] : expect.arrayContaining(['columns t0000']),
    )
  })

test('keeps listing while the console is open', async ({ page }) => {
  await page.goto('/')
  const studio = page.locator('parker-studio')
  await expect(studio.locator('[data-table]').first()).toBeVisible()
  await connect(studio, { count: 300, slow: true })
  const { take, release } = host(studio)
  await shown(studio, 't0000')
  await visit(studio)
  await take()
  await browse(studio)
  // The listed part shows at once, and nothing is requested again.
  await shown(studio, 't0000')
  await expect(studio.getByText('Loading the rest of the tables…')).toBeVisible()
  expect(await take()).toEqual(['rows t0000'])
  await visit(studio)
  await release()
  await browse(studio)
  await expect(button(studio, 't0299')).toBeAttached()
  await expect(studio.getByText('Loading the rest of the tables…')).toHaveCount(0)
  expect(await take()).toEqual(['rows t0000'])
})

for (const [action, run] of [
  ['a connection change', (e: Fixture) => Object.assign(e, { config: undefined })],
  ['disconnecting', (e: Fixture) => e.remove()],
  ['a refresh', (e: Fixture) => e.refresh()],
  ['a reset', (e: Fixture) => e.reset()],
] as const)
  test(`cancels a list kept in the console on ${action}`, async ({ page }) => {
    await page.goto('/')
    const studio = page.locator('parker-studio')
    await expect(studio.locator('[data-table]').first()).toBeVisible()
    await connect(studio, { count: 300, slow: true })
    await shown(studio, 't0000')
    await visit(studio)
    const element = await studio.elementHandle()
    const cancelled = () => element!.evaluate((node) => (node as Fixture).host.cancelled)
    // Both pages belong to the list, which leaving the view does not cancel.
    expect(await cancelled()).toBe(0)
    await element!.evaluate(run as (node: Node) => void)
    await expect.poll(cancelled).toBe(2)
  })

test('recovers when a kept table is gone from the server', async ({ page }) => {
  const studio = await start(page)
  const { take, set } = host(studio)
  await expect(button(studio, 't0001')).toBeVisible()
  await visit(studio)
  // Dropped outside Parker.
  await set({ names: ['t0001'] })
  await take()
  await browse(studio)
  await expect(studio.getByRole('alert')).toContainText('Missing table t0000')
  await button(studio, 'Retry loading table').click()
  await shown(studio, 't0001')
  await expect(button(studio, 't0000')).toHaveCount(0)
  expect(await take()).toContain('tables')
})

test('reloads once for a listed table without columns and keeps an open dialog', async ({
  page,
}) => {
  const studio = await start(page)
  const { take, set, release } = host(studio)
  await expect(button(studio, 't0001')).toBeVisible()
  await visit(studio)
  await browse(studio)
  await shown(studio, 't0000')
  await set({ bare: 't0001', wait: true })
  await button(studio, 't0001').click()
  await button(studio, 'Settings').click()
  await take()
  await release()
  const alert = studio.getByRole('alert').filter({ hasText: 'No visible columns' })
  await expect(alert).toHaveCount(1)
  await expect(studio.getByRole('dialog')).toBeVisible()
  expect(await take()).toEqual([])
  await page.keyboard.press('Escape')
  await set({ wait: false })
  await button(studio, 'Retry loading table').click()
  // Without a dialog the list is read again once, and then the table is reported.
  await expect(alert).toHaveCount(1)
  await expect(button(studio, 't0000')).toBeVisible()
  await expect(studio.getByText('Loading the rest of the tables…')).toHaveCount(0)
  expect(await take()).toContain('tables')
  await button(studio, 'Retry loading table').click()
  await expect.poll(take).toEqual(['columns t0001'])
  await expect(alert).toHaveCount(1)
})
