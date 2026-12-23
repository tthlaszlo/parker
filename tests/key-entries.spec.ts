import { expect, type Page, test } from '@playwright/test'
import type { ParkerStudio, RequestBody } from '../src'
import { keyHost, serve } from './support/host'

type Options = {
  readOnly?: boolean
  before?: (body: RequestBody & { type: 'command' }) => Promise<void> | void
}
async function open(
  page: Page,
  entries: Parameters<typeof keyHost>[0],
  { readOnly, before }: Options = {},
) {
  const host = keyHost(entries)
  const commands: string[][] = []
  await serve(page, { main: host }, async (_, body) => {
    if (body.type !== 'command') return
    commands.push(body.args)
    await before?.(body)
  })
  await page.locator('parker-studio').evaluate((node: ParkerStudio, readOnly) => {
    node.config = { dialect: 'redis', databaseId: 'main', endpoint: 'api', features: { readOnly } }
  }, !!readOnly)
  const value = (key: string) => host.keys.get(key)?.value
  return { host, commands, value }
}

const main = (page: Page) => page.locator('main')
const dialog = (page: Page) => page.getByRole('dialog')
const cell = (page: Page, row: number, column: number) =>
  main(page).locator(`[data-at="${row}:${column}"]`)
const click = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).click()
const box = (page: Page, name: string) => dialog(page).getByRole('textbox', { name, exact: true })
const alert = (page: Page) => dialog(page).getByRole('alert')
const remove = (page: Page) => dialog(page).getByRole('button', { name: 'Delete', exact: true })

const samples = () => ({
  hash: { type: 'hash', value: ['name', '<b>Atlas</b>', 'owner', 'demo'], ttl: -1 },
  list: { type: 'list', value: ['first', 'second', 'third'], ttl: -1 },
  set: { type: 'set', value: ['blue', 'green'], ttl: -1 },
  stream: {
    type: 'stream',
    value: [
      ['1-0', ['event', 'created', 'by', 'demo']],
      ['2-0', ['event', 'closed']],
    ],
    ttl: -1,
  },
  zset: { type: 'zset', value: ['low', '-inf', 'mid', '1.5e+30', 'top', 'inf'], ttl: -1 },
})

test('shows each collection type as entries of plain text', async ({ page }) => {
  await open(page, samples())
  const texts = () => main(page).getByRole('gridcell')
  await expect(texts()).toHaveText(['name', '<b>Atlas</b>', 'owner', 'demo'])
  await expect(texts().locator('b')).toHaveCount(0)
  await click(page, 'list')
  await expect(texts()).toHaveText(['0', 'first', '1', 'second', '2', 'third'])
  await click(page, 'set')
  await expect(texts()).toHaveText(['blue', 'green'])
  await click(page, 'zset')
  await expect(texts()).toHaveText(['low', '-inf', 'mid', '1.5e+30', 'top', 'inf'])
  await click(page, 'stream')
  await expect(texts()).toHaveText(['1-0', 'event: created · by: demo', '2-0', 'event: closed'])
  await cell(page, 0, 1).dblclick()
  await expect(box(page, 'event')).toHaveValue('created')
  await expect(box(page, 'by')).toHaveValue('demo')
  await expect(box(page, 'event')).toHaveJSProperty('readOnly', true)
  await expect(dialog(page).getByRole('button', { name: 'Save' })).toHaveCount(0)
})

test('shows long values in full and copies them', async ({ context, page }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const long = `start ${'x'.repeat(5000)}\nend`
  await open(page, { hash: { type: 'hash', value: ['long', long], ttl: -1 } })
  await cell(page, 0, 1).focus()
  await page.keyboard.press('Enter')
  await expect(box(page, 'Value')).toHaveValue(long)
  await click(page, 'Cancel')
  await cell(page, 0, 1).hover()
  await cell(page, 0, 1).getByRole('button', { name: 'Copy cell value' }).click()
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(long)
})

test('offers no changes in read-only mode', async ({ page }) => {
  const { commands } = await open(page, samples(), { readOnly: true })
  for (const key of ['hash', 'list', 'set', 'stream', 'zset']) {
    await click(page, key)
    await expect(main(page).locator('strong')).toHaveText(key)
    await cell(page, 0, 0).hover()
    await expect(main(page).getByRole('button', { name: 'Edit cell' })).toHaveCount(0)
    await cell(page, 0, 0).dblclick()
    await expect(dialog(page).getByRole('button', { name: /^(Save|Delete)$/ })).toHaveCount(0)
    for (const field of await dialog(page).getByRole('textbox').all())
      await expect(field).toHaveJSProperty('readOnly', true)
    await click(page, 'Cancel')
    await expect(main(page).getByRole('button', { name: /^(Delete|Add entry)$/ })).toHaveCount(0)
  }
  expect(commands.filter(([name]) => ['EVAL', 'LLEN', 'SREM', 'XDEL'].includes(name))).toEqual([])
})

test('saves edited values, members and scores', async ({ page }) => {
  const { commands, value } = await open(page, samples())
  await cell(page, 0, 1).hover()
  await cell(page, 0, 1).getByRole('button', { name: 'Edit cell' }).click()
  await expect(box(page, 'Field')).toHaveJSProperty('readOnly', true)
  await box(page, 'Value').fill('Borealis')
  await click(page, 'Save')
  await expect(cell(page, 0, 1)).toHaveText('Borealis')
  expect(value('hash')).toEqual(['name', 'Borealis', 'owner', 'demo'])

  await click(page, 'list')
  await cell(page, 1, 1).dblclick()
  await box(page, 'Value').fill("'; redis.call('FLUSHALL') --")
  await click(page, 'Save')
  await expect(cell(page, 1, 1)).toHaveText("'; redis.call('FLUSHALL') --")
  expect(value('list')).toEqual(['first', "'; redis.call('FLUSHALL') --", 'third'])

  await click(page, 'set')
  await cell(page, 0, 0).dblclick()
  await box(page, 'Member').fill('red')
  await click(page, 'Save')
  await expect(cell(page, 0, 0)).toHaveText('red')
  expect(value('set')).toEqual(['red', 'green'])

  await click(page, 'zset')
  await cell(page, 2, 1).dblclick()
  await box(page, 'Score').fill('2e3')
  await click(page, 'Save')
  await expect(cell(page, 2, 1)).toHaveText('2e3')
  await cell(page, 0, 0).dblclick()
  await box(page, 'Member').fill('lowest')
  await click(page, 'Save')
  await expect(cell(page, 0, 0)).toHaveText('lowest')
  expect(value('zset')).toEqual(['lowest', '-inf', 'mid', '1.5e+30', 'top', '2e3'])

  // Saving without a change sends nothing.
  const sent = commands.length
  await cell(page, 0, 0).dblclick()
  await click(page, 'Save')
  await expect(dialog(page)).toHaveCount(0)
  expect(commands).toHaveLength(sent)
})

test('reports taken members without merging them', async ({ page }) => {
  const { value } = await open(page, samples())
  for (const [key, taken] of [
    ['set', 'green'],
    ['zset', 'top'],
  ]) {
    await click(page, key)
    await cell(page, 0, 0).dblclick()
    await box(page, 'Member').fill(taken)
    await click(page, 'Save')
    await expect(alert(page)).toContainText('already exists')
    await expect(box(page, 'Member')).toHaveValue(taken)
    await click(page, 'Cancel')
  }
  expect(value('set')).toEqual(['blue', 'green'])
  expect(value('zset')).toEqual(samples().zset.value)
})

test('keeps the draft when the entry changed or is gone', async ({ page }) => {
  const { host, value } = await open(page, samples())
  await click(page, 'list')
  await cell(page, 1, 1).dblclick()
  await box(page, 'Value').fill('mine')
  // Another client removes the head, so the index now points elsewhere.
  ;(value('list') as string[]).shift()
  await click(page, 'Save')
  await expect(alert(page)).toContainText('changed since it was read')
  await expect(box(page, 'Value')).toHaveValue('mine')
  await expect(cell(page, 0, 1)).toHaveText('second')
  expect(value('list')).toEqual(['second', 'third'])
  // Saving the same draft again stays a conflict.
  await click(page, 'Save')
  await expect(alert(page)).toContainText('changed since it was read')
  expect(value('list')).toEqual(['second', 'third'])
  await click(page, 'Cancel')

  await click(page, 'hash')
  await cell(page, 1, 1).dblclick()
  await box(page, 'Value').fill('typed before expiry')
  host.keys.delete('hash')
  await click(page, 'Save')
  await expect(alert(page)).toContainText('no longer exists')
  await expect(box(page, 'Value')).toHaveValue('typed before expiry')
  await expect(main(page)).toContainText('Unavailable key · none')
  expect(host.keys.has('hash')).toBe(false)
})

test('deletes entries after a confirmation that names them', async ({ page }) => {
  const { host, value } = await open(page, samples())
  for (const [key, name, left] of [
    ['hash', 'Field: name', ['owner', 'demo']],
    ['list', 'Index: 0', ['second', 'third']],
    ['set', 'Member: blue', ['green']],
    ['stream', 'ID: 1-0', [['2-0', ['event', 'closed']]]],
    ['zset', 'Member: low', ['mid', '1.5e+30', 'top', 'inf']],
  ] as const) {
    await click(page, key)
    await expect(main(page).locator('strong')).toHaveText(key)
    await cell(page, 0, 0).dblclick()
    await remove(page).click()
    await expect(dialog(page)).toContainText('Delete entry?')
    await expect(dialog(page)).toContainText(name)
    await click(page, 'Cancel')
    await expect(dialog(page)).toHaveCount(0)
    expect(value(key)).toEqual(samples()[key].value)
    await cell(page, 0, 0).dblclick()
    await remove(page).click()
    await remove(page).click()
    await expect.poll(() => value(key)).toEqual(left)
    await expect(main(page).getByRole('row')).toHaveCount(
      key === 'list' ? 3 : left.length / (key === 'hash' || key === 'zset' ? 2 : 1) + 1,
    )
  }
  // Removing the last entry removes the key, as in the database.
  await click(page, 'set')
  await cell(page, 0, 0).dblclick()
  await remove(page).click()
  await remove(page).click()
  await expect(page.locator('aside .list button')).toHaveText(['hash', 'list', 'stream', 'zset'])
  expect(host.keys.has('set')).toBe(false)
})

test('does not delete an entry that changed or is gone', async ({ page }) => {
  const { value } = await open(page, samples())
  await cell(page, 1, 1).dblclick()
  await remove(page).click()
  ;(value('hash') as string[])[3] = 'someone else'
  await remove(page).click()
  await expect(page.getByRole('alert')).toContainText('changed since it was read')
  await expect(cell(page, 1, 1)).toHaveText('someone else')
  expect(value('hash')).toHaveLength(4)
  for (const key of ['set', 'stream']) {
    await click(page, key)
    await expect(main(page).locator('strong')).toHaveText(key)
    await cell(page, 0, 0).dblclick()
    await remove(page).click()
    ;(value(key) as unknown[]).shift()
    await remove(page).click()
    await expect(page.getByRole('alert')).toContainText('no longer exists')
    await expect(main(page).getByRole('row')).toHaveCount(2)
  }
})

test('explains a host that rejects EVAL and keeps the draft', async ({ page }) => {
  const { value } = await open(page, samples(), {
    before: ({ args }) => {
      // The in-memory host reports this as a failed request.
      if (args[0] === 'EVAL') args[1] = 'rejected'
    },
  })
  await cell(page, 0, 1).dblclick()
  await box(page, 'Value').fill('draft')
  await click(page, 'Save')
  await expect(alert(page)).toContainText('uses EVAL, which the server must allow')
  await expect(alert(page)).toContainText('Unknown script')
  await expect(box(page, 'Value')).toHaveValue('draft')
  expect(value('hash')).toEqual(samples().hash.value)
})

test('stays on the batch after a write and steps back when it runs out', async ({ page }) => {
  const list = Array.from({ length: 101 }, (_, i) => `item ${i}`)
  const { value } = await open(page, { list: { type: 'list', value: list, ttl: -1 } })
  await click(page, 'Next batch')
  await expect(main(page).getByRole('gridcell')).toHaveText(['100', 'item 100'])
  await cell(page, 0, 1).dblclick()
  await box(page, 'Value').fill('last')
  await click(page, 'Save')
  await expect(cell(page, 0, 1)).toHaveText('last')
  await expect(main(page)).toContainText('Batch · 100')
  await cell(page, 0, 1).dblclick()
  await remove(page).click()
  await remove(page).click()
  await expect(main(page)).toContainText('Batch · 0')
  await expect(cell(page, 0, 1)).toHaveText('item 0')
  expect(value('list')).toHaveLength(100)
})

test('does not paint a finished write over another key', async ({ page }) => {
  let release = () => {}
  const held = new Promise<void>((done) => {
    release = done
  })
  const { commands, value } = await open(page, samples(), {
    before: async ({ args }) => {
      if (args[0] === 'EVAL') await held
    },
  })
  await cell(page, 0, 1).dblclick()
  await box(page, 'Value').fill('late')
  await click(page, 'Save')
  await click(page, 'set')
  await expect(cell(page, 0, 0)).toHaveText('blue')
  const sent = commands.length
  release()
  await expect.poll(() => (value('hash') as string[])[1]).toBe('late')
  // A refresh of the hash would follow the reply. Another click shows that none did.
  await cell(page, 0, 0).dblclick()
  await expect(box(page, 'Member')).toHaveValue('blue')
  await expect(main(page).locator('strong')).toHaveText('set')
  expect(commands.slice(sent)).toEqual([])
})

test('refuses changes that would not keep the stored text', async ({ page }) => {
  const { value } = await open(page, {
    hash: {
      type: 'hash',
      value: ['binary', 'a\ufffdb', 'mixed', 'a\r\nb\nc', 'windows', 'a\r\nb'],
      ttl: -1,
    },
  })
  await cell(page, 0, 1).dblclick()
  await expect(dialog(page)).toContainText('Binary data')
  await expect(box(page, 'Value')).toHaveJSProperty('readOnly', true)
  await expect(dialog(page).getByRole('button', { name: /^(Save|Delete)$/ })).toHaveCount(0)
  await click(page, 'Cancel')
  await cell(page, 1, 1).dblclick()
  await expect(dialog(page)).toContainText('line breaks')
  await expect(dialog(page).getByRole('button', { name: 'Save' })).toHaveCount(0)
  await expect(remove(page)).toBeVisible()
  await click(page, 'Cancel')
  await cell(page, 2, 1).dblclick()
  await box(page, 'Value').fill('a\nchanged')
  await click(page, 'Save')
  await expect.poll(() => (value('hash') as string[])[5]).toBe('a\r\nchanged')
})

test('leaves list elements next to binary data unchanged', async ({ page }) => {
  await open(page, { list: { type: 'list', value: ['a\ufffd', 'text', 'more', 'last'], ttl: -1 } })
  await cell(page, 1, 1).dblclick()
  await expect(dialog(page)).toContainText('Binary data')
  await expect(dialog(page).getByRole('button', { name: /^(Save|Delete)$/ })).toHaveCount(0)
  await click(page, 'Cancel')
  await cell(page, 2, 1).dblclick()
  await expect(remove(page)).toBeVisible()
})

test('keeps cursors across empty batches and drops repeated entries', async ({ page }) => {
  await page.goto('/')
  await page.locator('parker-studio').evaluate((node: ParkerStudio) => {
    const batches: Record<string, [string, string[]]> = {
      '0': ['7', []],
      '7': ['0', ['a', '1', 'a', '2', 'b', '3']],
    }
    const deleted: [string, string[]] = ['0', []]
    node.config = {
      dialect: 'redis',
      databaseId: 'cursors',
      commandFn: async ([command, , cursor]) => {
        if (command === 'SCAN') return ['0', ['sample']]
        if (command === 'TYPE') return 'hash'
        if (command === 'EVAL') {
          batches['7'] = deleted
          return 'ok'
        }
        return command === 'TTL' ? -1 : batches[cursor]
      },
    }
  })
  await expect(main(page)).toContainText('No entries in this batch')
  await click(page, 'Next batch')
  await expect(main(page)).toContainText('Batch · 7')
  await expect(main(page).getByRole('gridcell')).toHaveText(['a', '2', 'b', '3'])
  // A batch emptied by a deletion stays on its cursor.
  await cell(page, 0, 0).dblclick()
  await remove(page).click()
  await remove(page).click()
  await expect(main(page)).toContainText('No entries in this batch')
  await expect(main(page)).toContainText('Batch · 7')
})

const gate = () => {
  let release = () => {}
  const held = new Promise<void>((done) => {
    release = done
  })
  return { held, release }
}

for (const action of ['save', 'delete', 'string edit']) {
  test(`keeps loading another key when a ${action} fails`, async ({ page }) => {
    const write = gate()
    const read = gate()
    const { host } = await open(
      page,
      { ...samples(), text: { type: 'string', value: 'old', ttl: -1 } },
      {
        before: async ({ args }) => {
          if (['EVAL', 'SET'].includes(args[0])) await write.held
          if (args[0] === 'TYPE' && args[1] === 'set') await read.held
        },
      },
    )
    await page.locator('parker-studio').evaluate((node: ParkerStudio) => {
      const config = node.config as NonNullable<ParkerStudio['config']>
      node.config = {
        ...config,
        onError: (error) => {
          node.dataset.errors = `${node.dataset.errors ?? ''}${error.message};`
        },
      }
    })
    if (action === 'string edit') {
      await click(page, 'text')
      await click(page, 'Edit')
      await dialog(page).locator('textarea').fill('draft')
      host.keys.delete('text')
      await click(page, 'Save')
    } else {
      await cell(page, 0, 1).dblclick()
      ;(host.keys.get('hash')?.value as string[])[1] = 'someone else'
      if (action === 'save') {
        await box(page, 'Value').fill('draft')
        await click(page, 'Save')
      } else {
        await remove(page).click()
        await remove(page).click()
      }
    }
    await click(page, 'set')
    write.release()
    const message = action === 'string edit' ? 'no longer exists' : 'changed since it was read'
    const banner = page.locator('.error')
    await expect(banner).toContainText(message)
    if (action !== 'delete') {
      await expect(alert(page)).toContainText(message)
      await expect(dialog(page).locator('textarea').last()).toHaveValue('draft')
    }
    await expect(main(page).locator('.loading')).toHaveCount(1)
    read.release()
    await expect(main(page).locator('strong')).toHaveText('set')
    await expect(cell(page, 0, 0)).toHaveText('blue')
    await expect(banner).toContainText(message)
    expect(await page.locator('parker-studio').getAttribute('data-errors')).toMatch(/^[^;]+;$/)
  })
}

const long = () => ({
  list: { type: 'list', value: Array.from({ length: 100 }, (_, i) => `item ${i}`), ttl: -1 },
})
const viewport = (page: Page) => main(page).getByRole('grid')
const scrolled = (page: Page) => viewport(page).evaluate((view) => view.scrollTop)
async function openLast(page: Page) {
  await cell(page, 0, 1).focus()
  await page.keyboard.press('Control+End')
  await expect(cell(page, 99, 1)).toBeFocused()
  const top = await scrolled(page)
  expect(top).toBeGreaterThan(1000)
  await page.keyboard.press('Enter')
  return top
}

test('keeps focus and scroll position across saves and deletions', async ({ page }) => {
  await open(page, long())
  let top = await openLast(page)
  await box(page, 'Value').fill('saved')
  await click(page, 'Save')
  await expect(cell(page, 99, 1)).toHaveText('saved')
  await expect(cell(page, 99, 1)).toBeFocused()
  expect(await scrolled(page)).toBe(top)
  // The last row moves up when it is deleted.
  await page.keyboard.press('Enter')
  await remove(page).click()
  await remove(page).click()
  await expect(cell(page, 98, 1)).toBeFocused()
  await expect(cell(page, 99, 1)).toHaveCount(0)
  top = await scrolled(page)
  expect(top).toBeGreaterThan(1000)
})

test('returns to the cell when Cancel follows a failed save', async ({ page }) => {
  const { value } = await open(page, long())
  const top = await openLast(page)
  await box(page, 'Value').fill('mine')
  ;(value('list') as string[])[99] = 'theirs'
  await click(page, 'Save')
  await expect(alert(page)).toContainText('changed since it was read')
  await expect.poll(() => scrolled(page)).toBe(top)
  await expect(cell(page, 99, 1)).toHaveText('theirs')
  await click(page, 'Cancel')
  await expect(cell(page, 99, 1)).toBeFocused()
  expect(await scrolled(page)).toBe(top)
})

test('leaves focus where it moved while saving', async ({ page }) => {
  const write = gate()
  await open(page, long(), {
    before: async ({ args }) => {
      if (args[0] === 'EVAL') await write.held
    },
  })
  const top = await openLast(page)
  await box(page, 'Value').fill('saved')
  await click(page, 'Save')
  const pattern = page.getByPlaceholder('Pattern')
  await pattern.focus()
  write.release()
  await expect(cell(page, 99, 1)).toHaveText('saved')
  await expect(pattern).toBeFocused()
  expect(await scrolled(page)).toBe(top)
})

test('opens the first batch when the current and previous ones are empty', async ({ page }) => {
  const list = Array.from({ length: 201 }, (_, i) => `item ${i}`)
  const { value } = await open(page, { list: { type: 'list', value: list, ttl: -1 } })
  await click(page, 'Next batch')
  await expect(main(page)).toContainText('Batch · 100')
  await click(page, 'Next batch')
  await expect(cell(page, 0, 1)).toHaveText('item 200')
  await cell(page, 0, 1).dblclick()
  await box(page, 'Value').fill('mine')
  // Another client trims the list to less than the previous batch.
  ;(value('list') as string[]).splice(50)
  await click(page, 'Save')
  await expect(main(page)).toContainText('Batch · 0')
  await expect(cell(page, 0, 1)).toHaveText('item 0')
})

for (const type of ['hash', 'set']) {
  test(`shows a null ${type} batch reply as it is`, async ({ page }) => {
    const errors: Error[] = []
    page.on('pageerror', (error) => errors.push(error))
    await page.goto('/')
    await page.locator('parker-studio').evaluate((node: ParkerStudio, type) => {
      node.config = {
        dialect: 'redis',
        databaseId: 'null',
        commandFn: async ([command]) => {
          if (command === 'SCAN') return ['0', ['gone']]
          if (command === 'TYPE') return type
          return command === 'TTL' ? -2 : null
        },
      }
    }, type)
    await expect(main(page).locator('pre')).toHaveText('null')
    await expect(main(page)).toContainText('Batch · 0')
    await expect(page.locator('.error')).toBeEmpty()
    expect(errors).toEqual([])
  })
}

// The boxes to fill, then what a new entry and one that is there look like.
const additions = [
  ['hash', ['Field', 'Value'], ['team', 'core'], ['name', 'other'], 'field already exists'],
  ['list', ['Value'], ['fourth'], undefined, ''],
  ['set', ['Member'], ['red'], ['blue'], 'member already exists'],
  ['stream', ['Field', 'Value'], ['event', 'reopened'], undefined, ''],
  ['zset', ['Score', 'Member'], ['7', 'new'], ['7', 'low'], 'member already exists'],
] as const

async function add(page: Page, names: readonly string[], values: readonly string[]) {
  await click(page, 'Add entry')
  for (const [i, name] of names.entries()) await box(page, name).fill(values[i])
  await click(page, 'Save')
}

test('adds entries without replacing one or losing the expiry', async ({ page }) => {
  const entries = samples()
  for (const entry of Object.values(entries)) entry.ttl = 600
  const { host, value } = await open(page, entries)
  for (const [key, names, fresh, taken, message] of additions) {
    await click(page, key)
    await expect(main(page).locator('strong')).toHaveText(key)
    const rows = await main(page).getByRole('grid').getAttribute('aria-rowcount')
    if (taken) {
      await add(page, names, taken)
      await expect(alert(page)).toContainText(message)
      for (const [i, name] of names.entries()) await expect(box(page, name)).toHaveValue(taken[i])
      await click(page, 'Cancel')
      expect(value(key)).toEqual(samples()[key].value)
    }
    await add(page, names, fresh)
    await expect(main(page).getByRole('grid')).toHaveAttribute(
      'aria-rowcount',
      String(Number(rows) + 1),
    )
    await expect(dialog(page)).toHaveCount(0)
    expect(host.keys.get(key)?.ttl).toBe(600)
  }
})

test('does not recreate a key that is gone when adding to it', async ({ page }) => {
  const { host, commands } = await open(page, samples())
  for (const [key, names, fresh] of additions) {
    await click(page, key)
    await expect(main(page).locator('strong')).toHaveText(key)
    await click(page, 'Add entry')
    for (const [i, name] of names.entries()) await box(page, name).fill(fresh[i])
    host.keys.delete(key)
    await click(page, 'Save')
    await expect(alert(page)).toContainText('no longer exists')
    for (const [i, name] of names.entries()) await expect(box(page, name)).toHaveValue(fresh[i])
    await expect(main(page)).toContainText('Unavailable key · none')
    // Saving the kept draft again is refused as well.
    await click(page, 'Save')
    await expect(alert(page)).toContainText('no longer exists')
    expect(host.keys.has(key)).toBe(false)
    await click(page, 'Cancel')
  }
  expect(commands.filter(([name]) => ['RPUSH', 'HSET', 'SADD', 'ZADD'].includes(name))).toEqual([])
})

test('refuses a score that is not a number', async ({ page }) => {
  const { value } = await open(page, samples())
  await click(page, 'zset')
  for (const score of ['', 'many', 'nan']) {
    await add(page, ['Score', 'Member'], [score, 'new'])
    await expect(alert(page)).toContainText('score must be a number')
    await expect(box(page, 'Member')).toHaveValue('new')
    await click(page, 'Cancel')
  }
  expect(value('zset')).toEqual(samples().zset.value)
})
