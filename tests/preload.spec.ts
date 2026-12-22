import { expect, type Page, test } from '@playwright/test'
import type { ParkerStudio } from '../src'
import type { Config } from '../src/types'

// Tables t000 and up, answered on demand. A preload is logged with the tables it asks for.
type Host = {
  /** Every request by its short name, in order. */
  log: string[]
  /** Held requests, released by name. All preloads are named `preload`. */
  held: Record<string, ((fail?: boolean) => void)[]>
  hold: string[]
  aborted: string[]
  errors: string[]
  /** Tables of each preload request. */
  preloads: string[][]
  /** How preloads answer. */
  preload: 'ok' | 'fail' | 'odd' | 'full' | 'empty'
}
type Options = {
  count?: number
  hold?: string[]
  preload?: Host['preload']
  config?: Partial<Config>
}

async function connect(page: Page, { count = 3, hold = [], preload = 'ok', config }: Options = {}) {
  await page.goto('/')
  await expect(page.locator('parker-studio [data-table]').first()).toBeVisible()
  await page.locator('parker-studio').evaluate(
    (node, { count, hold, preload, config }) => {
      const host: Host = {
        log: [],
        held: {},
        hold,
        aborted: [],
        errors: [],
        preloads: [],
        preload,
      }
      Object.assign(window, { host })
      const names = Array.from({ length: count }, (_, i) => `t${String(i).padStart(3, '0')}`)
      const column = ['id', 'int', 'NO', null, 1, 'int', 0, null, null]
      function answer(sql: string, params: unknown[]): [string, string, unknown[][]] {
        if (sql.includes('AS column_total')) {
          const tables = [...new Set(params.filter((_, i) => i % 2) as string[])]
          host.preloads.push(tables)
          const total = host.preload === 'full' ? 2 : 1
          const rows = tables.map((name) =>
            host.preload === 'odd' ? column : [...column, 'main', name, 1, total],
          )
          return ['preload', `preload ${tables.join()}`, host.preload === 'empty' ? [] : rows]
        }
        if (sql.includes('AS owner_name'))
          return ['first', 'columns t000', [[...column, 'main', 't000']]]
        if (sql.includes('information_schema.columns'))
          return [`columns ${params[1]}`, `columns ${params[1]}`, [column]]
        if (sql.includes('information_schema.tables')) {
          const [, size, offset] = /LIMIT (\d+) OFFSET (\d+)/.exec(sql) ?? []
          const rows = names
            .slice(Number(offset), Number(offset) + Number(size))
            .map((name) => ['main', name, 'BASE TABLE'])
          return ['catalog', 'catalog', rows]
        }
        const table = /FROM `main`\.`(\w+)`/.exec(sql)?.[1]
        if (table) return [`rows ${table}`, `rows ${table}`, [[`${table} row`]]]
        return ['other', 'other', []]
      }
      Object.assign(node, {
        config: {
          dialect: 'mariadb',
          databaseId: 'preload',
          onError: (error: Error) => host.errors.push(error.message),
          queryFn: async (sql: string, params: unknown[], { signal }: { signal: AbortSignal }) => {
            const [name, entry, result] = answer(sql, params)
            host.log.push(entry)
            const mode = host.preload
            if (host.hold.includes(name)) {
              signal.addEventListener('abort', () => host.aborted.push(name))
              const fail = await new Promise<boolean | undefined>((resolve) => {
                host.held[name] ??= []
                host.held[name].push(resolve)
              })
              if (fail) throw Error(`Fixture failed: ${name}`)
            }
            if (name === 'preload' && mode === 'fail') throw Error('Fixture failed: preload')
            return result
          },
          ...config,
        },
      })
    },
    { count, hold, preload, config },
  )
}

const read = <K extends keyof Host>(page: Page, key: K) =>
  page.evaluate((key) => (window as unknown as { host: Host }).host[key], key) as Promise<Host[K]>
const update = (page: Page, patch: Partial<Host>) =>
  page.evaluate((patch) => Object.assign((window as unknown as { host: Host }).host, patch), patch)
async function release(page: Page, name: string, fail = false) {
  await expect
    .poll(() =>
      page.evaluate((name) => (window as unknown as { host: Host }).host.held[name]?.length, name),
    )
    .toBeTruthy()
  await page.evaluate(
    ({ name, fail }) => {
      const { host } = window as unknown as { host: Host }
      host.hold = host.hold.filter((held) => held !== name)
      for (const resolve of host.held[name]?.splice(0) ?? []) resolve(fail)
    },
    { name, fail },
  )
}
const table = (page: Page, name: string) =>
  page.locator(`parker-studio .rail [data-table="${name}"]`)
const cell = (page: Page, name: string) => page.getByRole('gridcell', { name: `${name} row` })
const open = async (page: Page, name: string) => {
  await table(page, name).click()
  await expect(cell(page, name)).toBeVisible()
}
const preloads = (page: Page) => read(page, 'preloads')
/** Longer than the pause that starts a preload. */
const settled = (page: Page) => page.waitForTimeout(700)
const visible = (page: Page) =>
  page.locator('parker-studio .rail .list').evaluate((list) => {
    const box = list.getBoundingClientRect()
    return Array.from(list.querySelectorAll<HTMLElement>('[data-table]'))
      .filter((entry) => {
        const { top, bottom } = entry.getBoundingClientRect()
        return bottom > box.top && top < box.bottom
      })
      .map((entry) => entry.dataset.table)
  })
const scroll = (page: Page, top: number) =>
  page.locator('parker-studio .rail .list').evaluate((list, top) => {
    list.scrollTop = top
  }, top)

test('reads visible columns after the first rows, so the next table needs rows only', async ({
  page,
}) => {
  await connect(page, { hold: ['rows t000'] })
  await settled(page)
  expect(await preloads(page)).toEqual([])
  await release(page, 'rows t000')
  await expect.poll(() => preloads(page)).toEqual([['t001', 't002']])
  await settled(page)
  await update(page, { log: [] })
  await open(page, 't001')
  await open(page, 't002')
  expect(await read(page, 'log')).toEqual(['rows t001', 'rows t002'])
  expect(await preloads(page)).toHaveLength(1)
})

test('does not wait for a preload that is on its way', async ({ page }) => {
  await connect(page, { count: 4, hold: ['preload', 'columns t002'] })
  await expect.poll(() => preloads(page)).toHaveLength(1)
  // The normal read answers first.
  await open(page, 't001')
  expect(await read(page, 'log')).toContain('columns t001')
  // The preload answers first.
  await table(page, 't002').click()
  await expect.poll(() => read(page, 'log')).toContain('columns t002')
  await release(page, 'preload')
  await expect(cell(page, 't002')).toBeVisible()
  await release(page, 'columns t002', true)
  await expect(page.getByRole('alert')).toBeEmpty()
  await update(page, { log: [] })
  await open(page, 't003')
  expect(await read(page, 'log')).toEqual(['rows t003'])
  expect(await read(page, 'errors')).toEqual([])
})

for (const [name, preloadFails] of [
  ['the preload fails', true],
  ['the normal read fails first', false],
] as const)
  test(`opens the clicked table when ${name}`, async ({ page }) => {
    await connect(page, {
      hold: ['preload', 'columns t001'],
      preload: preloadFails ? 'fail' : 'ok',
    })
    await expect.poll(() => preloads(page)).toHaveLength(1)
    await table(page, 't001').click()
    await expect.poll(() => read(page, 'log')).toContain('columns t001')
    await release(page, preloadFails ? 'preload' : 'columns t001', !preloadFails)
    await release(page, preloadFails ? 'columns t001' : 'preload')
    await expect(cell(page, 't001')).toBeVisible()
    await expect(page.getByRole('alert')).toBeEmpty()
    expect(await read(page, 'errors')).toEqual([])
  })

test('reports the normal failure when the preload has no answer either', async ({ page }) => {
  await connect(page, { hold: ['preload', 'columns t001'], preload: 'fail' })
  await expect.poll(() => preloads(page)).toHaveLength(1)
  await table(page, 't001').click()
  await release(page, 'columns t001', true)
  await release(page, 'preload')
  await expect(page.getByRole('alert')).toContainText('Fixture failed: columns t001')
})

for (const mode of ['fail', 'odd'] as const)
  test(`stays silent and stops after ${mode === 'fail' ? 'a failed' : 'an odd'} preload`, async ({
    page,
  }) => {
    await connect(page, { count: 200, preload: mode })
    await expect.poll(() => preloads(page)).toHaveLength(1)
    await settled(page)
    await update(page, { preload: 'ok' })
    await scroll(page, 3000)
    await settled(page)
    // Also after the schema was read again.
    await page.getByRole('button', { name: 'Refresh schema' }).click()
    await expect(cell(page, 't000')).toBeVisible()
    await settled(page)
    expect(await preloads(page)).toHaveLength(1)
    await expect(page.getByRole('alert')).toBeEmpty()
    expect(await read(page, 'errors')).toEqual([])
  })

test('keeps going after tables without readable columns', async ({ page }) => {
  await connect(page, { count: 200, preload: 'empty' })
  await expect.poll(() => preloads(page)).toHaveLength(1)
  await settled(page)
  await update(page, { preload: 'ok' })
  await scroll(page, 3000)
  await expect.poll(() => preloads(page)).toHaveLength(2)
})

test('gives way to a table it does not cover, and resumes afterwards', async ({ page }) => {
  await connect(page, { hold: ['preload'] })
  await expect.poll(() => preloads(page)).toHaveLength(1)
  await update(page, { hold: ['rows t000'] })
  await table(page, 't000').click()
  await expect.poll(() => read(page, 'aborted')).toEqual(['preload'])
  // The fixture ignores the signal until it is released.
  await release(page, 'preload')
  await settled(page)
  expect(await preloads(page)).toHaveLength(1)
  await release(page, 'rows t000')
  await expect.poll(() => preloads(page)).toEqual(Array(2).fill(['t001', 't002']))
  await settled(page)
  await update(page, { log: [] })
  await open(page, 't001')
  expect(await read(page, 'log')).toEqual(['rows t001'])
  expect(await read(page, 'errors')).toEqual([])
})

test('opens the last of several tables clicked during a preload', async ({ page }) => {
  const problems: string[] = []
  page.on('pageerror', (error) => problems.push(error.message))
  await connect(page, { hold: ['preload', 'columns t001', 'columns t002'] })
  await expect.poll(() => preloads(page)).toHaveLength(1)
  await table(page, 't001').click()
  await expect.poll(() => read(page, 'log')).toContain('columns t001')
  await table(page, 't002').click()
  await expect.poll(() => read(page, 'log')).toContain('columns t002')
  await release(page, 'columns t001', true)
  await release(page, 'preload')
  await expect(cell(page, 't002')).toBeVisible()
  await release(page, 'columns t002', true)
  await update(page, { log: [] })
  await open(page, 't001')
  expect(await read(page, 'log')).toEqual(['rows t001'])
  expect(await read(page, 'aborted')).not.toContain('preload')
  expect(await read(page, 'errors')).toEqual([])
  expect(problems).toEqual([])
})

test('leaves tables that fill a page to the normal read', async ({ page }) => {
  await connect(page, { preload: 'full' })
  await expect.poll(() => preloads(page)).toHaveLength(1)
  await settled(page)
  await update(page, { log: [] })
  await open(page, 't001')
  expect(await read(page, 'log')).toEqual(['columns t001', 'rows t001'])
  expect(await preloads(page)).toHaveLength(1)
})

test('asks for at most 25 visible tables at a time and 100 in all', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 2200 })
  await connect(page, { count: 600, hold: ['preload'] })
  await page.locator('parker-studio').evaluate((node) => {
    node.style.height = '2100px'
  })
  await expect.poll(() => preloads(page)).toHaveLength(1)
  const shown = await visible(page)
  expect(shown.length).toBeGreaterThan(30)
  // One request at a time.
  await scroll(page, 10)
  await settled(page)
  expect(await preloads(page)).toHaveLength(1)
  await scroll(page, 0)
  await release(page, 'preload')
  await expect.poll(async () => (await preloads(page)).flat().length).toBeGreaterThan(30)
  await settled(page)
  const first = await preloads(page)
  expect(first[0]).toHaveLength(25)
  // The rest of what is visible follows, and nothing else.
  expect(first.flat()).toEqual((await visible(page)).filter((name) => name !== 't000'))
  for (let top = 2000; top < 12000; top += 2000) {
    await scroll(page, top)
    await settled(page)
  }
  const all = await preloads(page)
  expect(all.every((group) => group.length <= 25)).toBe(true)
  expect(all.flat()).toHaveLength(100)
  expect(new Set(all.flat()).size).toBe(100)
})

test('reads what is shown after searching and scrolling settle', async ({ page }) => {
  await connect(page, { count: 400 })
  await expect.poll(() => preloads(page)).toHaveLength(1)
  await settled(page)
  const search = page.getByLabel('Search tables')
  await search.pressSequentially('t39', { delay: 30 })
  await expect.poll(async () => (await preloads(page)).length).toBe(2)
  expect((await preloads(page))[1]).toEqual(Array.from({ length: 10 }, (_, i) => `t39${i}`))
  await search.fill('')
  await settled(page)
  const before = (await preloads(page)).length
  await scroll(page, 4000)
  await expect.poll(async () => (await preloads(page)).length).toBe(before + 1)
  const shown = await visible(page)
  expect((await preloads(page)).at(-1)).toEqual(shown)
})

test('does not read for a collapsed sidebar or a hidden document', async ({ page }) => {
  await connect(page, { hold: ['rows t000'] })
  await page.getByRole('button', { name: 'Toggle sidebar' }).first().click()
  await release(page, 'rows t000')
  await expect(cell(page, 't000')).toBeVisible()
  await settled(page)
  expect(await preloads(page)).toEqual([])
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  })
  await page.getByRole('button', { name: 'Toggle sidebar' }).click()
  await settled(page)
  expect(await preloads(page)).toEqual([])
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => preloads(page)).toEqual([['t001', 't002']])
})

test('waits until the element is scrolled into the viewport', async ({ page }) => {
  await connect(page, { hold: ['rows t000'] })
  await page.locator('parker-studio').evaluate((node) => {
    const spacer = document.createElement('div')
    spacer.style.cssText = 'height: 5000px; flex: none'
    document.body.prepend(spacer)
    document.documentElement.style.cssText = document.body.style.cssText =
      'height: auto; overflow: visible; display: block'
    node.style.cssText = 'display: block; height: 600px'
    scrollTo(0, 0)
  })
  await release(page, 'rows t000')
  await settled(page)
  expect(await preloads(page)).toEqual([])
  await page.locator('parker-studio').evaluate((node) => node.scrollIntoView())
  await expect.poll(() => preloads(page)).toEqual([['t001', 't002']])
})

test('can be turned off', async ({ page }) => {
  await connect(page, { config: { features: { columnPreload: false } } })
  await expect(cell(page, 't000')).toBeVisible()
  await settled(page)
  expect(await preloads(page)).toEqual([])
})

test('cancels on a console visit, a refresh and a disconnect', async ({ page }) => {
  await connect(page, { hold: ['preload'] })
  await expect.poll(() => preloads(page)).toHaveLength(1)
  await page.getByRole('button', { name: 'SQL console', exact: true }).click()
  await expect.poll(() => read(page, 'aborted')).toEqual(['preload'])
  await page.getByRole('button', { name: 'Tables', exact: true }).click()
  // Cancelled tables are asked for again.
  await expect.poll(() => preloads(page)).toEqual(Array(2).fill(['t001', 't002']))
  await page.getByRole('button', { name: 'Refresh schema' }).click()
  await expect.poll(() => preloads(page)).toHaveLength(3)
  expect(await read(page, 'aborted')).toHaveLength(2)
  await page.locator('parker-studio').evaluate((node: ParkerStudio) => node.remove())
  await expect.poll(() => read(page, 'aborted')).toHaveLength(3)
})

test('keeps a late answer away from a changed schema', async ({ page }) => {
  await connect(page, { hold: ['preload'] })
  await expect.poll(() => preloads(page)).toHaveLength(1)
  // A change that fails leaves the view in place, but the schema may have changed.
  await page.locator('parker-studio').evaluate((node) => {
    const { config } = node as ParkerStudio
    const query = config?.queryFn
    if (!config || !query) throw Error('Missing config')
    config.queryFn = (sql, params, options) => {
      if (/^DROP/.test(sql)) return Promise.reject(Error('Fixture declined'))
      return query(sql, params, options)
    }
  })
  await page.getByRole('button', { name: 'Structure', exact: true }).click()
  await page.getByRole('button', { name: 'Drop table', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button', { name: 'Confirm change' }).click()
  await expect(dialog.getByRole('alert')).toContainText('Fixture declined')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await release(page, 'preload')
  await settled(page)
  await update(page, { log: [] })
  await open(page, 't001')
  expect(await read(page, 'log')).toEqual(['columns t001', 'rows t001'])
})

for (const dialect of ['postgresql', 'mysql', 'mariadb'] as const)
  test(`works with the ${dialect} playground sample`, async ({ page }) => {
    await page.goto('/')
    const studio = page.locator('parker-studio')
    await expect(studio.locator('[data-table]').first()).toBeVisible()
    await studio.evaluate((node: ParkerStudio, dialect) => {
      const log: string[] = []
      Object.assign(window, { log })
      const query = node.config?.queryFn
      if (!query) throw Error('Missing sample')
      node.config = {
        dialect,
        databaseId: 'sample',
        queryFn: (sql, params, options) => {
          log.push(sql)
          return query(sql, params, options)
        },
      }
    }, dialect)
    const log = () => page.evaluate(() => (window as unknown as { log: string[] }).log)
    await expect.poll(async () => (await log()).at(-1)).toContain('AS column_total')
    await settled(page)
    const before = (await log()).length
    await page.locator('parker-studio .rail [data-table*="teams"]').first().click()
    await expect(page.getByRole('gridcell', { name: 'Engineering' })).toBeVisible()
    const sent = (await log()).slice(before)
    expect(sent).toHaveLength(1)
    expect(sent[0]).not.toContain('information_schema')
  })
