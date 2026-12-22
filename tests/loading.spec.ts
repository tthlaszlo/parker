import { readFileSync } from 'node:fs'
import { expect, type Page, test } from '@playwright/test'
import type { ParkerStudio } from '../src'

type Chunk = { file: string; name: string; imports?: string[] }
const manifest: Record<string, Chunk> = JSON.parse(readFileSync('dist/.vite/manifest.json', 'utf8'))

function chunk(name: string) {
  const found = Object.keys(manifest).find((key) => manifest[key].name === name)
  if (!found) throw Error(`Missing chunk: ${name}`)
  return found
}
function files(key: string): string[] {
  return [manifest[key].file, ...(manifest[key].imports ?? []).flatMap(files)]
}

/** Serves the built module and holds back one file until the returned function is called. */
async function open(
  page: Page,
  dialect: 'mysql' | 'redis',
  held = '',
  broken: ReadonlySet<string> = new Set(),
) {
  const requested = new Set<string>()
  let release!: () => void
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/loading/**', async (route) => {
    const file = new URL(route.request().url()).pathname.slice('/loading/'.length)
    if (!file)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><link rel="icon" href="data:,"><parker-studio></parker-studio><script type="module" src="./index.js"></script>',
      })
    requested.add(file)
    if (broken.has(file)) return route.abort()
    if (file === held) await released
    return route.fulfill({ path: `dist/${file}`, contentType: 'text/javascript' })
  })
  await page.goto('/loading/')
  await page.locator('parker-studio').evaluate((el: ParkerStudio, dialect) => {
    el.config =
      dialect === 'redis'
        ? { dialect, commandFn: async () => ['0', []] }
        : { dialect, queryFn: async () => [] }
  }, dialect)
  return { requested, release }
}

// Every file discovered only after another one has arrived delays the first query by a round trip.
test('requests everything the SQL view imports while the view is loading', async ({ page }) => {
  const view = chunk('tables')
  expect(manifest['src/index.ts'].imports).toHaveLength(1)
  // A host may load index.js?v=1. A chunk importing index.js would run a second copy.
  expect(Object.values(manifest).filter((item) => item.imports?.includes('src/index.ts'))).toEqual(
    [],
  )
  const { requested, release } = await open(page, 'mysql', manifest[view].file)
  await expect
    .poll(() => files(view).filter((file) => !requested.has(file)), { timeout: 5000 })
    .toEqual([])
  release()
  await expect(page.getByText('No tables found.')).toBeVisible()
})

test('loads only the key browser for key databases', async ({ page }) => {
  const { requested } = await open(page, 'redis')
  await expect(page.getByText('No keys in this batch')).toBeVisible()
  expect([...requested].sort()).toEqual(
    [...new Set([...files('src/index.ts'), ...files(chunk('keys'))])].sort(),
  )
})

test('reports a grid that fails to load and recovers on refresh', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const broken = new Set([manifest[chunk('grid')].file])
  await open(page, 'mysql', '', broken)
  await expect(page.getByRole('alert')).toContainText('dynamically imported module')
  await expect(page.locator('.startup')).toHaveCount(0)
  broken.clear()
  await page.locator('parker-studio').evaluate((el: ParkerStudio) => el.refresh())
  await expect(page.getByText('No tables found.')).toBeVisible()
  expect(errors).toEqual([])
})
