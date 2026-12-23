import { execFileSync } from 'node:child_process'
import { expect, type Page, test } from '@playwright/test'
import * as scripts from '../src/features/key-scripts'

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim()
const seed = `
for i=1,680 do
 local v='value-'..i
 redis.call('HSET','test-hash','field-'..i,v)
 redis.call('SADD','test-set',v)
 redis.call('RPUSH','test-list',v)
 redis.call('ZADD','test-zset',i,v)
 redis.call('XADD','test-stream',i..'-0','field',v)
end
redis.call('SET','test-string','original','EX',600)
redis.call('SET','other','occupied')
return 1
`
type Command = (...args: string[]) => unknown

const collections = `
redis.call('HSET','edit-hash','name','old','other','kept')
redis.call('RPUSH','edit-list','a','x','y','x','b')
redis.call('SADD','edit-set','only')
redis.call('ZADD','edit-zset','-inf','low','1.5e300','mid','inf','top','0.1','tenth')
redis.call('XADD','edit-stream','1-0','field','one')
redis.call('XADD','edit-stream','2-0','field','two')
for _,key in ipairs({'edit-hash','edit-list','edit-set','edit-zset','edit-stream'}) do
 redis.call('EXPIRE',key,600)
end
return 1
`

async function editsEntries(page: Page, command: Command, fieldExpiry: boolean) {
  expect(command('EVAL', collections, '0')).toBe(1)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const dialog = page.getByRole('dialog')
  const box = (name: string) => dialog.getByRole('textbox', { name, exact: true })
  const cell = (row: number, column: number) => page.locator(`main [data-at="${row}:${column}"]`)
  const alert = dialog.getByRole('alert')
  const remove = () => dialog.getByRole('button', { name: 'Delete', exact: true }).click()
  async function open(key: string) {
    await click(key)
    await expect(page.locator('main strong')).toHaveText(key)
    await expect(page.getByRole('grid')).toBeVisible()
  }
  /** Opens the entry whose cell in this column holds the text. */
  async function entry(column: number, text: string) {
    await page
      .locator(`main [role="gridcell"][aria-colindex="${column + 1}"]`)
      .getByText(text, { exact: true })
      .dblclick()
  }
  async function save(name: string, text: string) {
    await box(name).fill(text)
    await click('Save')
  }
  const expires = (key: string) => command('PEXPIRETIME', key)

  await page.getByPlaceholder('Pattern').fill('edit-*')
  await click('Scan')
  await expect(page.locator('aside .list button')).toHaveCount(5)
  const keys = ['edit-hash', 'edit-list', 'edit-set', 'edit-zset', 'edit-stream']
  const before = keys.map(expires)

  await open('edit-hash')
  const fieldExpires = () => command('HPEXPIRETIME', 'edit-hash', 'FIELDS', '1', 'name')
  if (fieldExpiry) command('HEXPIRE', 'edit-hash', '300', 'FIELDS', '1', 'name')
  const field = fieldExpiry ? fieldExpires() : undefined
  await entry(0, 'name')
  await save('Value', 'new\nline')
  await expect(dialog).toHaveCount(0)
  await expect.poll(() => command('HGET', 'edit-hash', 'name')).toBe('new\nline')
  if (fieldExpiry) expect(fieldExpires()).toEqual(field)
  await entry(0, 'other')
  command('HSET', 'edit-hash', 'other', 'changed elsewhere')
  await save('Value', 'mine')
  await expect(alert).toContainText('changed since it was read')
  await expect(box('Value')).toHaveValue('mine')
  expect(command('HGET', 'edit-hash', 'other')).toBe('changed elsewhere')
  await click('Cancel')

  await open('edit-list')
  // The second of two equal elements.
  await cell(3, 1).dblclick()
  await save('Value', 'z')
  await expect(cell(3, 1)).toHaveText('z')
  expect(command('LRANGE', 'edit-list', '0', '-1')).toEqual(['a', 'x', 'y', 'z', 'b'])
  await cell(2, 1).dblclick()
  command('LPOP', 'edit-list')
  await save('Value', 'mine')
  await expect(alert).toContainText('changed since it was read')
  expect(command('LRANGE', 'edit-list', '0', '-1')).toEqual(['x', 'y', 'z', 'b'])
  await click('Cancel')
  // Same element and length at the index, but the neighbors moved.
  await expect(cell(0, 1)).toHaveText('x')
  await cell(1, 1).dblclick()
  command('LPOP', 'edit-list')
  command('RPUSH', 'edit-list', 'c')
  command('LSET', 'edit-list', '1', 'y')
  await remove()
  await remove()
  await expect(page.getByRole('alert')).toContainText('changed since it was read')
  expect(command('LRANGE', 'edit-list', '0', '-1')).toEqual(['y', 'y', 'b', 'c'])
  await expect(cell(3, 1)).toHaveText('c')
  await cell(1, 1).dblclick()
  await remove()
  await remove()
  await expect(page.getByRole('grid')).toHaveAttribute('aria-rowcount', '4')
  expect(command('LRANGE', 'edit-list', '0', '-1')).toEqual(['y', 'b', 'c'])

  await open('edit-set')
  // Replacing the only member must not drop the key and its expiry on the way.
  await entry(0, 'only')
  await save('Member', 'next')
  await expect(cell(0, 0)).toHaveText('next')
  expect(command('SMEMBERS', 'edit-set')).toEqual(['next'])
  command('SADD', 'edit-set', 'taken')
  await entry(0, 'next')
  await save('Member', 'taken')
  await expect(alert).toContainText('already exists')
  expect((command('SMEMBERS', 'edit-set') as string[]).sort()).toEqual(['next', 'taken'])
  await click('Cancel')
  await entry(0, 'next')
  command('SREM', 'edit-set', 'next')
  await save('Member', 'mine')
  await expect(alert).toContainText('no longer exists')
  expect(command('SMEMBERS', 'edit-set')).toEqual(['taken'])
  await click('Cancel')

  await open('edit-zset')
  const score = (member: string) => Number(command('ZSCORE', 'edit-zset', member))
  for (const [member, next] of [
    ['mid', '2.5e-7'],
    ['tenth', '+inf'],
    ['low', '-2e3'],
    ['top', '-inf'],
  ]) {
    await entry(0, member)
    await save('Score', next)
    await expect(dialog).toHaveCount(0)
    await expect
      .poll(() => command('ZSCORE', 'edit-zset', member))
      .not.toBe(member === 'low' ? '-inf' : member === 'top' ? 'inf' : null)
  }
  await expect.poll(() => score('mid')).toBe(2.5e-7)
  expect(command('ZSCORE', 'edit-zset', 'tenth')).toBe('inf')
  expect(command('ZSCORE', 'edit-zset', 'top')).toBe('-inf')
  await expect(cell(0, 0)).toHaveText('top')
  await entry(0, 'tenth')
  await save('Member', 'mid')
  await expect(alert).toContainText('already exists')
  expect(score('mid')).toBe(2.5e-7)
  await click('Cancel')
  await entry(0, 'tenth')
  await save('Member', 'renamed')
  await expect(cell(3, 0)).toHaveText('renamed')
  expect(command('ZSCORE', 'edit-zset', 'renamed')).toBe('inf')
  expect(command('ZSCORE', 'edit-zset', 'tenth')).toBeNull()
  await entry(0, 'mid')
  command('ZADD', 'edit-zset', '7', 'mid')
  await remove()
  await remove()
  await expect(page.getByRole('alert')).toContainText('changed since it was read')
  expect(score('mid')).toBe(7)
  await entry(0, 'mid')
  await remove()
  await remove()
  await expect(page.getByRole('grid')).toHaveAttribute('aria-rowcount', '4')
  expect(command('ZSCORE', 'edit-zset', 'mid')).toBeNull()

  await open('edit-hash')
  await entry(0, 'other')
  await remove()
  await remove()
  await expect(page.getByRole('grid')).toHaveAttribute('aria-rowcount', '2')
  expect(command('HKEYS', 'edit-hash')).toEqual(['name'])
  await open('edit-set')
  await entry(0, 'taken')
  command('SADD', 'edit-set', 'more')
  await remove()
  await remove()
  await expect(cell(0, 0)).toHaveText('more')
  expect(command('SMEMBERS', 'edit-set')).toEqual(['more'])
  await open('edit-stream')
  await entry(0, '1-0')
  await remove()
  await remove()
  await expect(cell(0, 0)).toHaveText('2-0')
  expect(command('XLEN', 'edit-stream')).toBe(1)

  // Changes keep the expiry of every key.
  expect(keys.map(expires)).toEqual(before)

  // An expired key is reported and stays absent.
  for (const [key, column, text, name] of [
    ['edit-hash', 0, 'name', 'Value'],
    ['edit-list', 1, 'b', 'Value'],
    ['edit-set', 0, 'more', 'Member'],
    ['edit-zset', 0, 'renamed', 'Score'],
  ] as const) {
    await open(key)
    await entry(column, text)
    command('PEXPIRE', key, '1')
    await expect.poll(() => command('EXISTS', key)).toBe(0)
    await save(name, '1')
    await expect(alert).toContainText('no longer exists')
    await expect(box(name)).toHaveValue('1')
    expect(command('EXISTS', key)).toBe(0)
    await click('Cancel')
  }
  await open('edit-stream')
  await entry(0, '2-0')
  command('DEL', 'edit-stream')
  await remove()
  await remove()
  await expect(page.getByRole('alert')).toContainText('no longer exists')
  expect(command('EXISTS', 'edit-stream')).toBe(0)
}

/** Adds to fresh collections, and refuses what exists and keys that are gone. */
async function addsEntries(page: Page, command: Command) {
  // Every key of the edits has expired or been deleted by now.
  expect(command('EVAL', collections, '0')).toBe(1)
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  const dialog = page.getByRole('dialog')
  const box = (name: string) => dialog.getByRole('textbox', { name, exact: true })
  const alert = dialog.getByRole('alert')
  const state = (key: string) => [command('DUMP', key), command('PEXPIRETIME', key)]
  async function add(values: Record<string, string>) {
    await click('Add entry')
    for (const [name, text] of Object.entries(values)) await box(name).fill(text)
    await click('Save')
  }
  async function refused(key: string, values: Record<string, string>, message: string) {
    const before = state(key)
    await add(values)
    await expect(alert).toContainText(message)
    for (const [name, text] of Object.entries(values)) await expect(box(name)).toHaveValue(text)
    expect(state(key)).toEqual(before)
    await click('Cancel')
  }
  const additions: [string, Record<string, string>, Record<string, string>?][] = [
    ['edit-hash', { Field: 'added', Value: 'v' }, { Field: 'name', Value: 'v' }],
    ['edit-list', { Value: 'added' }],
    ['edit-set', { Member: 'added' }, { Member: 'only' }],
    ['edit-zset', { Score: '-inf', Member: 'added' }, { Score: '1', Member: 'low' }],
    ['edit-stream', { Field: 'field', Value: 'added' }],
  ]
  for (const [key, values, taken] of additions) {
    await click(key)
    await expect(page.locator('main strong')).toHaveText(key)
    if (taken) await refused(key, taken, 'already exists')
    const expiry = command('PEXPIRETIME', key)
    const before = command('DUMP', key)
    await add(values)
    await expect(dialog).toHaveCount(0)
    await expect.poll(() => command('DUMP', key)).not.toEqual(before)
    expect(command('PEXPIRETIME', key)).toBe(expiry)
  }
  await click('edit-zset')
  await expect(page.locator('main strong')).toHaveText('edit-zset')
  for (const score of ['', 'many', 'nan', '1,5'])
    await refused('edit-zset', { Score: score, Member: 'bad' }, 'score must be a number')
  for (const [member, score, stored] of [
    ['plus', '+inf', 'inf'],
    ['exponent', '1e3', '1000'],
  ]) {
    await add({ Score: score, Member: member })
    await expect.poll(() => command('ZSCORE', 'edit-zset', member)).toBe(stored)
  }
  // A key that expired while the dialog was open is not created again.
  for (const [key, values] of additions) {
    await click(key)
    await expect(page.locator('main strong')).toHaveText(key)
    await click('Add entry')
    for (const [name, text] of Object.entries(values)) await box(name).fill(text)
    command('PEXPIRE', key, '1')
    await expect.poll(() => command('EXISTS', key)).toBe(0)
    await click('Save')
    await expect(alert).toContainText('no longer exists')
    expect(command('EXISTS', key)).toBe(0)
    await click('Cancel')
  }
}

/** A script stopped by the ACL at any of its commands must leave the key as it was. */
function refusesWhole(command: Command, restricted: Command, fieldExpiry: boolean) {
  const key = 'acl'
  const state = () => [
    command('DUMP', key),
    command('PEXPIRETIME', key),
    ...(fieldExpiry && command('TYPE', key) === 'hash'
      ? [command('HPEXPIRETIME', key, 'FIELDS', '1', 'a')]
      : []),
  ]
  const hash = () => {
    command('HSET', key, 'a', '1', 'b', '2')
    if (fieldExpiry) command('HEXPIRE', key, '300', 'FIELDS', '1', 'a')
  }
  const list = () => command('RPUSH', key, 'x', 'y', 'z')
  const set = () => command('SADD', key, 'a', 'b')
  const zset = () => command('ZADD', key, '1', 'a', '2', 'b')
  const cases: [string, string[], () => unknown, string[]][] = [
    [scripts.listDelete, ['1', '3', 'y', 'x', 'z', 'marker'], list, ['lrem', 'lset']],
    [scripts.setReplace, ['a', 'c'], set, ['srem', 'sadd']],
    [scripts.zsetSet, ['a', '1', 'c', '3'], zset, ['zrem', 'zadd']],
    [scripts.hashSet, ['a', '1', 'new'], hash, fieldExpiry ? ['hpexpireat', 'hset'] : ['hset']],
  ]
  for (const [script, args, make, denied] of cases) {
    for (const name of denied) {
      command('DEL', key)
      make()
      command('EXPIRE', key, '600')
      const before = state()
      command('ACL', 'SETUSER', 'limited', 'reset', 'on', '>pw', '~*', '+@all', '-' + name)
      expect(String(restricted('EVAL', script, '1', key, ...args)).toLowerCase()).toMatch(
        /acl|permission|noperm/,
      )
      expect(state()).toEqual(before)
    }
    command('ACL', 'SETUSER', 'limited', '+@all')
    expect(restricted('EVAL', script, '1', key, ...args)).toBe('ok')
  }
  for (const [script, args, make, written] of [
    [scripts.hashAdd, ['c', '3'], hash, 'hset'],
    [scripts.setAdd, ['c'], set, 'sadd'],
    [scripts.zsetAdd, ['c', '3'], zset, 'zadd'],
  ] as const) {
    command('DEL', key)
    make()
    const before = state()
    command('ACL', 'SETUSER', 'limited', 'reset', 'on', '>pw', '~*', '+@all', '-' + written)
    expect(String(restricted('EVAL', script, '1', key, ...args)).toLowerCase()).toMatch(
      /acl|permission|noperm/,
    )
    expect(state()).toEqual(before)
  }
  // Without a rename, a sorted set edit needs no ZREM.
  command('DEL', key)
  zset()
  command('ACL', 'SETUSER', 'limited', 'reset', 'on', '>pw', '~*', '+@all', '-zrem')
  expect(restricted('EVAL', scripts.zsetSet, '1', key, 'a', '1', 'a', '5')).toBe('ok')
  command('DEL', key)
}

for (const [dialect, image, cli] of [
  ['redis', 'redis:7.4-alpine', 'redis-cli'],
  ['valkey', 'valkey/valkey:8.1-alpine', 'valkey-cli'],
]) {
  test(dialect, async ({ page }) => {
    test.setTimeout(120000)
    const id = docker('run', '--rm', '--network', 'none', '-d', image)
    const command = (...args: string[]) =>
      JSON.parse(docker('exec', id, cli, '-2', '--json', ...args))
    // The reply or error text of a command sent as the ACL user of the test.
    const restricted = (...args: string[]) =>
      docker(
        'exec',
        id,
        cli,
        '-2',
        '--user',
        'limited',
        '--pass',
        'pw',
        '--no-auth-warning',
        ...args,
      )
    try {
      await expect.poll(() => command('PING')).toBe('PONG')
      expect(command('EVAL', seed, '0')).toBe(1)
      let rest: string[] = []
      // The latest batch reply, since the grid only renders the rows near the view.
      let batch: unknown[] = []
      await page.route('**/key-test', async (route) => {
        const { type, version, databaseId, args } = route.request().postDataJSON()
        expect([type, version, databaseId]).toEqual(['command', 1, dialect])
        let result: unknown
        if (args[0] === 'SCAN' && args[3] === 'test-*') {
          // Replay a real page in three parts to exercise legal but rare SCAN responses.
          if (args[1] === '0') {
            const [end, keys] = command(...args)
            expect(end).toBe('0')
            rest = keys.sort()
            result = ['1', [rest[0]]]
          } else if (args[1] === '1') result = ['2', []]
          else {
            expect(args[1]).toBe('2')
            result = ['0', rest]
          }
        } else result = command(...args)
        if (['HSCAN', 'SSCAN', 'LRANGE', 'ZRANGE', 'XRANGE'].includes(args[0]))
          batch = result as unknown[]
        await route.fulfill({ json: { ok: true, result } })
      })
      await page.goto('/')
      await page.locator('parker-studio').evaluate((node, dialect) => {
        Object.assign(node, { config: { dialect, databaseId: dialect, endpoint: '/key-test' } })
      }, dialect)
      const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
      const list = page.locator('aside .list button')
      await expect(list).toHaveCount(7)
      await page.getByPlaceholder('Pattern').fill('test-*')
      await click('Scan')
      await expect(list).toHaveCount(1)
      const first = await page.getByText('Load more').elementHandle()
      await click('Load more')
      await first.waitForElementState('hidden')
      await expect(list).toHaveCount(1)
      await click('Load more')
      await expect(list).toHaveText([
        'test-hash',
        'test-list',
        'test-set',
        'test-stream',
        'test-string',
        'test-zset',
      ])
      await expect(page.getByText('Load more')).toHaveCount(0)
      const pre = page.locator('main pre')
      for (const kind of ['hash', 'list', 'set', 'stream', 'zset']) {
        const key = 'test-' + kind
        await click(key)
        await expect(page.locator('main strong')).toHaveText(key)
        let cursor = '0'
        const values: string[] = []
        for (let i = 0; i < 15; i++) {
          await expect(page.locator('main .bar small')).toHaveText('Batch · ' + cursor)
          await expect(page.getByRole('grid')).toBeVisible()
          const flat = (kind === 'hash' || kind === 'set' ? batch[1] : batch) as string[]
          const found =
            kind === 'list'
              ? flat.slice(cursor === '0' ? 0 : 1).slice(0, 100)
              : kind === 'stream'
                ? (batch as [string, string[]][]).map(([, fields]) => fields[1])
                : flat.filter((_, i) => kind === 'set' || i % 2 === (kind === 'hash' ? 1 : 0))
          // Lists and sorted sets are seeded in order, so their first value follows from the position.
          const first =
            kind === 'list' || kind === 'zset'
              ? 'value-' + (Number(cursor) + 1)
              : kind === 'stream'
                ? 'field: value-' + (values.length + 1)
                : found[0]
          const column = kind === 'set' || kind === 'zset' ? 0 : 1
          await expect(page.locator(`main [data-at="0:${column}"]`)).toHaveText(first)
          values.push(...found)
          await expect(page.getByRole('grid')).toHaveAttribute(
            'aria-rowcount',
            String(found.length + 1),
          )
          await expect(page.locator('main [data-at^="0:"]').first()).toBeVisible()
          const next = page.getByText('Next batch', { exact: true })
          if (!(await next.count())) break
          cursor =
            kind === 'set' || kind === 'hash'
              ? String(batch[0])
              : kind === 'stream'
                ? (batch as [string, string[]][])[found.length - 1][0]
                : String(Number(cursor) + 100)
          await next.click()
        }
        const expected = Array.from({ length: 680 }, (_, i) => 'value-' + (i + 1))
        if (kind === 'hash' || kind === 'set') expect(new Set(values)).toEqual(new Set(expected))
        else expect(values).toEqual(expected)
        await click('First batch')
        await expect(page.locator('main .bar small')).toHaveText('Batch · 0')
      }
      await click('test-string')
      await expect(pre).toHaveText('original')
      const expiry = () => command('PEXPIRETIME', 'test-string')
      const before = expiry()
      expect(before).toBeGreaterThan(0)
      await click('Edit')
      await page.locator('dialog textarea').fill('updated')
      await click('Save')
      await expect(pre).toHaveText('updated')
      expect(expiry()).toBe(before)
      await click('Rename')
      await page.getByPlaceholder('New key').fill('other')
      await click('Save')
      await expect(page.getByRole('alert')).toContainText('Key exists')
      expect(command('GET', 'other')).toBe('occupied')
      expect(command('GET', 'test-string')).toBe('updated')
      for (const seconds of ['-1', '120']) {
        await click('TTL')
        await page.getByPlaceholder('Seconds').fill(seconds)
        await click('Save')
        await expect(page.locator('main')).toContainText(
          seconds === '-1' ? 'No expiry' : /TTL 1(19|20)s/,
        )
        if (seconds === '-1') expect(expiry()).toBe(-1)
        else expect(command('TTL', 'test-string')).toBeGreaterThan(115)
      }
      await click('Edit')
      const draft = page.locator('dialog textarea')
      await draft.fill('typed before expiry')
      expect(command('DEL', 'test-string')).toBe(1)
      await click('Save')
      await expect(page.getByRole('dialog').getByRole('alert')).toContainText('no longer exists')
      await expect(draft).toHaveValue('typed before expiry')
      expect(command('EXISTS', 'test-string')).toBe(0)
      await click('Cancel')
      await click('TTL')
      await page.getByPlaceholder('Seconds').fill('60')
      await click('Save')
      await expect(page.getByRole('alert')).toContainText('no longer exists')
      await editsEntries(page, command, dialect === 'redis')
      await addsEntries(page, command)
      refusesWhole(command, restricted, dialect === 'redis')
    } finally {
      docker('rm', '-f', '-v', id)
    }
  })
}
