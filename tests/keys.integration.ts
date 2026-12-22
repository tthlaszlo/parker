import { execFileSync } from 'node:child_process'
import { expect, test } from '@playwright/test'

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
for (const [dialect, image, cli] of [
  ['redis', 'redis:7.4-alpine', 'redis-cli'],
  ['valkey', 'valkey/valkey:8.1-alpine', 'valkey-cli'],
]) {
  test(dialect, async ({ page }) => {
    test.setTimeout(120000)
    const id = docker('run', '--rm', '--network', 'none', '-d', image)
    const command = (...args: string[]) =>
      JSON.parse(docker('exec', id, cli, '-2', '--json', ...args))
    try {
      await expect.poll(() => command('PING')).toBe('PONG')
      expect(command('EVAL', seed, '0')).toBe(1)
      let rest: string[] = []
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
          await expect(page.locator('main small')).toHaveText('Batch · ' + cursor)
          const raw = await pre.innerText()
          values.push(...(raw.match(/value-\d+/g) ?? []))
          const next = page.getByText('Next batch', { exact: true })
          if (!(await next.count())) break
          const batch = JSON.parse(raw)
          cursor =
            kind === 'set' || kind === 'hash'
              ? batch[0]
              : kind === 'stream'
                ? batch.at(-1)[0]
                : String(Number(cursor) + 100)
          await next.click()
        }
        const expected = Array.from({ length: 680 }, (_, i) => 'value-' + (i + 1))
        if (kind === 'hash' || kind === 'set') expect(new Set(values)).toEqual(new Set(expected))
        else expect(values).toEqual(expected)
        await click('First batch')
        await expect(page.locator('main small')).toHaveText('Batch · 0')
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
    } finally {
      docker('rm', '-f', '-v', id)
    }
  })
}
