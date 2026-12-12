import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, test } from '@playwright/test'
import mysql from 'mysql2/promise'
import pg from 'pg'
import type { RequestBody, Statement } from '../src/types'

const images = { mariadb: 'mariadb:11.4', mysql: 'mysql:8.4', postgresql: 'postgres:17-alpine' }
type Engine = keyof typeof images
const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim()

async function connect(
  postgres: boolean,
  port: number,
  password: string,
  serverPublicKey?: string,
) {
  const config = { host: '127.0.0.1', user: 'fixture', database: 'fixture', port, password }
  if (postgres) {
    const client = new pg.Client(config)
    await client.connect()
    return {
      close: () => client.end(),
      async query({ sql, params }: Statement) {
        const result = await client.query({
          text: sql,
          values: params as unknown[],
          rowMode: 'array',
        })
        return { columns: result.fields.map((f) => f.name), rows: result.rows }
      },
    }
  }
  const client = await mysql.createConnection({
    ...config,
    rowsAsArray: true,
    serverPublicKey,
    bigNumberStrings: true,
    supportBigNumbers: true,
  })
  return {
    close: () => client.end(),
    async query({ sql, params }: Statement) {
      if (['START TRANSACTION', 'COMMIT', 'ROLLBACK'].includes(sql)) {
        await client.query(sql)
        return { columns: [], rows: [] }
      }
      if (params && !Array.isArray(params)) throw Error('Expected positional parameters')
      const values = params ?? []
      if (!values.every((v) => v === null || typeof v === 'string' || typeof v === 'number'))
        throw Error('Unexpected fixture value')
      const [rows, fields] = await client.execute(sql, values)
      return { columns: fields?.map((f) => f.name) ?? [], rows: Array.isArray(rows) ? rows : [] }
    },
  }
}

async function database(
  engine: Engine,
  run: (query: Awaited<ReturnType<typeof connect>>['query']) => Promise<void>,
) {
  const postgres = engine === 'postgresql',
    password = randomUUID(),
    port = postgres ? '5432' : '3306'
  const env = postgres
    ? ['POSTGRES_USER=fixture', 'POSTGRES_PASSWORD=' + password]
    : [
        'MYSQL_DATABASE=fixture',
        'MYSQL_USER=fixture',
        'MYSQL_PASSWORD=' + password,
        'MYSQL_RANDOM_ROOT_PASSWORD=yes',
      ]
  const id = docker(
    'run',
    '--rm',
    '-d',
    '-p',
    '127.0.0.1::' + port,
    ...env.flatMap((v) => ['-e', v]),
    images[engine],
  )
  try {
    const local = Number(docker('port', id, port).split(':').at(-1))
    if (!local) throw Error('Missing fixture port')
    for (let i = 0; i < 90; i++) {
      let key: string | undefined
      if (engine === 'mysql') {
        try {
          key = execFileSync('docker', ['exec', id, 'cat', '/var/lib/mysql/public_key.pem'], {
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
          })
        } catch {
          await delay(500)
          continue
        }
      }
      const client = await connect(postgres, local, password, key).catch((err) => {
        if (i === 89) throw Error('Connection failed: ' + err.code)
        return null
      })
      if (!client) {
        await delay(500)
        continue
      }
      try {
        await run(client.query)
      } finally {
        await client.close()
      }
      return
    }
    throw Error('Fixture did not start')
  } finally {
    docker('rm', '-f', '-v', id)
  }
}

for (const engine of Object.keys(images) as Engine[]) {
  test(engine, async ({ page }) => {
    test.setTimeout(180000)
    await database(engine, async (query) => {
      for (const sql of [
        'CREATE TABLE entries (group_id INTEGER, item INTEGER, note VARCHAR(64), amount DECIMAL(30,4), PRIMARY KEY(group_id,item))',
        'CREATE INDEX note_idx ON entries(note)',
        "INSERT INTO entries VALUES (1,1,'alpha',1),(1,2,'beta',2),(2,1,'gamma',3)",
        'CREATE VIEW summary AS SELECT note FROM entries',
        'CREATE TABLE links (g INTEGER,i INTEGER, FOREIGN KEY (g,i) REFERENCES entries(group_id,item))',
        'INSERT INTO links VALUES (1,2)',
      ])
        await query({ sql })
      let rolledBack = false
      await page.route('**/sql-test', async (route) => {
        const body: RequestBody & { version: number; databaseId: string } = route
          .request()
          .postDataJSON()
        expect([body.version, body.databaseId]).toEqual([1, engine])
        try {
          let result: unknown
          if (body.type === 'query') result = await query(body)
          else if (body.type === 'transaction') {
            await query({ sql: 'START TRANSACTION' })
            const results = []
            try {
              for (const statement of body.queries) results.push(await query(statement))
              await query({ sql: 'COMMIT' })
              result = results
            } catch {
              await query({ sql: 'ROLLBACK' })
              rolledBack = results.length === 1
              throw Error()
            }
          } else throw Error()
          await route.fulfill({ json: { ok: true, result } })
        } catch {
          await route.fulfill({
            json: { ok: false, error: { message: 'Fixture rejected operation' } },
          })
        }
      })
      await page.goto('/')
      await page.locator('parker-studio').evaluate((node, dialect) => {
        Object.assign(node, {
          config: {
            dialect,
            databaseId: dialect,
            endpoint: '/sql-test',
            pageSize: 2,
            batchSizes: { tables: 2, columns: 2, indexes: 1 },
          },
        })
      }, engine)
      const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
      const cells = page.getByRole('gridcell')
      await expect(cells).toContainText(['alpha', 'beta'])
      await click('Structure')
      for (const name of ['group_id', 'item'])
        await expect(
          page.getByRole('row').filter({ hasText: name }).getByRole('gridcell').last(),
        ).toHaveText('1')
      await click('Indexes')
      await expect(cells).toContainText(['note_idx'])
      await click('Data')
      await click('Next')
      await expect(cells).toContainText(['gamma'])
      await click('note')
      await expect(cells).toContainText(['alpha', 'beta'])
      await click('note')
      await expect(cells).toContainText(['gamma', 'beta'])
      await click('Filter')
      await page.getByPlaceholder('Value').fill('1')
      await click('Apply')
      await expect(cells).toContainText(['beta', 'alpha'])
      await page.evaluate(() => {
        Object.defineProperty(window, 'showSaveFilePicker', { value: undefined })
      })
      await click('Export')
      await page.getByLabel('Scope').selectOption('All filtered rows')
      await page.getByLabel('Format', { exact: true }).selectOption('JSON')
      const saved = page.waitForEvent('download')
      await click('Download')
      const file = await saved
      const exported = JSON.parse(await readFile(await file.path(), 'utf8'))
      expect(exported.columns).toEqual(['group_id', 'item', 'note', 'amount'])
      expect(exported.rows.map((row: unknown[]) => row[2])).toEqual(['beta', 'alpha'])
      await click('Refresh')
      await expect(cells).toContainText(['alpha', 'beta'])
      const select = (i: number) => page.getByLabel('Select row ' + i).check()
      const remove = async () => {
        await click('Delete')
        await page.getByRole('dialog').getByText('Delete', { exact: true }).click()
      }
      await select(1)
      await select(2)
      await remove()
      await expect(page.getByRole('alert')).toContainText('Fixture rejected')
      expect(rolledBack).toBe(true)
      await click('Refresh')
      await expect(cells).toContainText(['alpha', 'beta'])
      await select(1)
      await click('Edit')
      const fill = (name: string, value: string) =>
        page.getByRole('textbox', { name, exact: true }).fill(value)
      const exact = '9007199254740993.0123'
      await fill('amount', exact)
      await page.getByLabel('note mode', { exact: true }).selectOption('NULL')
      await click('Save')
      await expect(cells).toContainText(['NULL', exact, 'beta'])
      await select(1)
      await remove()
      await expect(cells).toHaveCount(4)
      await click('Add record')
      await fill('group_id', '1')
      await fill('item', '1')
      await fill('note', "O'Brien")
      await click('Save')
      await expect(cells).toContainText(["O'Brien", 'beta'])
      await page.locator('aside button').filter({ hasText: 'summary' }).click()
      await expect(cells).toHaveCount(2)
      await expect(page.getByText('Add record')).toHaveCount(0)

      const dialog = page.getByRole('dialog')
      const apply = async () => {
        await click('Preview SQL')
        await click('Confirm change')
        await expect(dialog).toHaveCount(0)
      }
      const headers = page.getByRole('columnheader')
      await click('Create table')
      await fill('Table name', 'parts')
      await click('Add column')
      await dialog.getByLabel('Column name').last().fill('code')
      await dialog.getByLabel('Primary key').last().check()
      await apply()
      await expect(headers).toContainText(['id', 'code'])
      await click('Structure')
      for (const column of ['id', 'code'])
        await expect(
          page.getByRole('row').filter({ hasText: column }).getByRole('gridcell').last(),
        ).toHaveText('1')
      await click('Alter table')
      await expect(dialog.getByLabel('Primary key')).toBeDisabled()
      await fill('Column name', 'note')
      await dialog.getByLabel('Data type').selectOption('VARCHAR(255)')
      await dialog.getByLabel('Nullable').uncheck()
      await fill('Default', "O'Brien")
      await apply()
      await expect(headers).toContainText(['note'])
      await click('Add record')
      await fill('id', '1')
      await fill('code', '2')
      await click('Save')
      await expect(cells).toContainText(["O'Brien"])
      await click('Structure')
      await click('Alter table')
      await dialog.getByLabel('Change').selectOption('Rename column')
      await dialog.getByLabel('Current name').selectOption('note')
      await fill('New name', 'title')
      await apply()
      await expect(headers).toContainText(['title'])
      await click('Structure')
      await click('Create view')
      await fill('View name', 'part_names')
      await dialog.getByLabel('title').uncheck()
      await apply()
      await expect(cells).toHaveCount(2)
      await click('Structure')
      await click('Alter view')
      await dialog
        .getByLabel('Source')
        .selectOption(engine === 'postgresql' ? '"public"."parts"' : 'parts')
      await dialog.getByLabel('title').check()
      await apply()
      await expect(headers).toContainText(['id', 'code', 'title'])
      await expect(cells).toContainText(["O'Brien"])
    })
  })
}
