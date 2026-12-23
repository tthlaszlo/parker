import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const read = (file) => readFileSync(file, 'utf8')
const { name, version } = JSON.parse(read('package.json'))
const chunks = Object.values(JSON.parse(read('dist/.vite/manifest.json')))
const cwd = mkdtempSync(join(tmpdir(), 'parker-consumer-'))
const installed = join(cwd, 'node_modules', name)

function install() {
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', cwd]))
  assert.equal(pack.id, `${name}@${version}`)
  assert.equal(name, '@tthlaszlo/db-studio')
  assert.notEqual(version, '0.0.0')
  const expected = [
    'LICENSE',
    'README.md',
    'package.json',
    'dist/THIRD_PARTY_LICENSES.md',
    'dist/index.d.ts',
    'dist/react.d.ts',
    'dist/types.d.ts',
    ...['console', 'files', 'index', 'inline', 'keys', 'schema', 'sql', 'structure'].map(
      (file) => `dist/messages/${file}.d.ts`,
    ),
    ...chunks.map(({ file }) => `dist/${file}`),
  ]
  assert.deepEqual(pack.files.map(({ path }) => path).sort(), expected.sort())
  writeFileSync(join(cwd, 'package.json'), '{"type":"module","private":true}')
  execFileSync(
    'npm',
    [
      'install',
      '--offline',
      '--ignore-scripts',
      '--no-audit',
      '--no-fund',
      '--package-lock',
      `./${pack.filename}`,
    ],
    { cwd },
  )
  const pkg = JSON.parse(read(join(installed, 'package.json')))
  assert.equal(pkg.license, 'MIT')
  assert.equal(read(join(installed, 'LICENSE')), read('LICENSE'))
  const notices = read(join(installed, 'dist/THIRD_PARTY_LICENSES.md'))
  assert.match(notices, /^## @codemirror\/view /m)
  assert.doesNotMatch(notices, /^## (mysql2|pg|redis|ioredis) /m)
  assert.deepEqual(Object.keys(JSON.parse(read(join(cwd, 'package-lock.json'))).packages).sort(), [
    '',
    `node_modules/${name}`,
  ])
  console.log(pack.id, pack.files.length, 'files,', pack.size, 'packed bytes,', pack.integrity)
}

function checkTypes() {
  const manifest = fileURLToPath(import.meta.resolve('typescript/package.json'))
  const tsc = join(dirname(manifest), JSON.parse(read(manifest)).bin.tsc)
  const check = (file, module, resolution) =>
    execFileSync(
      process.execPath,
      [
        tsc,
        '--noEmit',
        '--strict',
        '--target',
        'ES2022',
        '--jsx',
        'react-jsx',
        '--module',
        module,
        '--moduleResolution',
        resolution,
        file,
      ],
      { cwd, stdio: 'inherit' },
    )
  writeFileSync(
    join(cwd, 'app.ts'),
    `
    import {
      ParkerStudio,
      type CatalogScope,
      type CatalogSnapshot,
      type Config,
    } from '${name}'
    const studio: ParkerStudio = document.createElement('parker-studio')
    const config: Config = { dialect: 'mysql', labels: { tables: { other: 'Tables' } } }
    const stored: CatalogSnapshot = { version: 1, tables: [['shop', 'items', 'VIEW']], columns: [] }
    const catalogStore: Config['catalogStore'] = {
      load: async (_scope: CatalogScope) => stored,
      save() {},
    }
    config.catalogStore = catalogStore
    studio.config = config
    // @ts-expect-error Unknown dialects must fail type checking.
    studio.config = { dialect: 'unknown' }
  `,
  )
  check('app.ts', 'NodeNext', 'NodeNext')

  // Only the JSX consumer opts into the locked React types.
  mkdirSync(join(cwd, 'node_modules/@types'))
  symlinkSync(
    realpathSync('node_modules/@types/react'),
    join(cwd, 'node_modules/@types/react'),
    'junction',
  )
  writeFileSync(
    join(cwd, 'app.tsx'),
    `
    import type {} from '${name}/react'
    const studio = <parker-studio config={{ dialect: 'redis' }} ref={el => el?.refresh()} />
    // @ts-expect-error JSX must enforce the same configuration.
    const invalid = <parker-studio config={{ dialect: 'unknown' }} />
  `,
  )
  check('app.tsx', 'ESNext', 'Bundler')
}

async function checkBrowser() {
  const entry = execFileSync(
    process.execPath,
    ['--input-type=module', '-e', `console.log(import.meta.resolve('${name}'))`],
    { cwd, encoding: 'utf8' },
  ).trim()
  assert.equal(fileURLToPath(entry), realpathSync(join(installed, 'dist/index.js')))
  const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(10000)
    const loaded = new Set()
    await page.route('**/*', (route) => {
      const file = new URL(route.request().url()).pathname.slice(1)
      if (!file)
        return route.fulfill({
          contentType: 'text/html',
          body: '<parker-studio style="height:500px"></parker-studio>',
        })
      if (!chunks.some((chunk) => chunk.file === file)) return route.abort()
      loaded.add(file)
      return route.fulfill({ path: join(installed, 'dist', file), contentType: 'text/javascript' })
    })
    await page.goto('https://consumer.test/')
    const studio = page.locator('parker-studio')
    assert.equal(
      await studio.evaluate(async (el, path) => {
        const { ParkerStudio } = await import(path)
        return el instanceof ParkerStudio && el.packageVersion
      }, '/index.js'),
      version,
    )
    for (const chunk of chunks.filter((item) => item.isDynamicEntry))
      assert(!loaded.has(chunk.file))
    await studio.evaluate((el) => {
      el.config = { dialect: 'mysql', queryFn: async () => [] }
    })
    await page.getByText('No tables found.').waitFor()
    await page.getByRole('button', { name: 'Console' }).click()
    await page.locator('.cm-editor').waitFor()
    await studio.evaluate((el) => {
      el.config = { dialect: 'redis', commandFn: async () => ['0', []] }
    })
    await page.getByText('No keys in this batch').waitFor()
    // Resolve the remaining optional features and their transitive imports from the tarball.
    for (const { file, isDynamicEntry } of chunks) {
      if (isDynamicEntry && !loaded.has(file))
        await page.evaluate(async (path) => {
          await import(path)
        }, `/${file}`)
    }
    assert.deepEqual(loaded, new Set(chunks.map(({ file }) => file)))
  } finally {
    await browser.close()
  }
}

try {
  install()
  checkTypes()
  await checkBrowser()
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
