import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, test } from '@playwright/test'
import mysql from 'mysql2/promise'
import pg from 'pg'
import { dialect } from '../src/dialects/sql'
import { catalogSection } from '../src/dialects/structure'
import { preloadedColumns, preloadStatement } from '../src/features/preload'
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
        return {
          columns: result.fields.map((f) => f.name),
          rows: result.rows,
          rowCount: result.rowCount ?? undefined,
        }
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
      if (!Array.isArray(rows)) return { columns: [], rows: [], rowCount: rows.affectedRows }
      return { columns: fields?.map((f) => f.name) ?? [], rows }
    },
  }
}

async function database(
  engine: Engine,
  run: (
    query: Awaited<ReturnType<typeof connect>>['query'],
    root: (sql: string) => void,
  ) => Promise<void>,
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
        'MYSQL_ROOT_PASSWORD=' + password,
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
        await run(client.query, (sql) => {
          docker('exec', '-e', 'MYSQL_PWD=' + password, id, 'mariadb', '-uroot', '-e', sql)
        })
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
    await database(engine, async (query, root) => {
      for (const sql of [
        'CREATE TABLE entries (group_id INTEGER, item INTEGER, note VARCHAR(64), amount DECIMAL(30,4), PRIMARY KEY(group_id,item))',
        'CREATE INDEX note_idx ON entries(note)',
        "INSERT INTO entries VALUES (1,1,'alpha',1),(1,2,'beta',2),(2,1,'gamma',3)",
        'CREATE VIEW summary AS SELECT note FROM entries',
        'CREATE TABLE links (g INTEGER,i INTEGER, FOREIGN KEY (g,i) REFERENCES entries(group_id,item))',
        'INSERT INTO links VALUES (1,2)',
      ])
        await query({ sql })
      if (engine === 'postgresql') {
        await query({ sql: 'ALTER TABLE entries ENABLE ROW LEVEL SECURITY' })
        await query({ sql: 'CREATE POLICY visible_entries ON entries FOR SELECT USING (item > 0)' })
      }
      // The reads that shorten startup name the table the catalog lists first.
      const startup = dialect({ dialect: engine })
      const [schema, name] = (await query(startup.tables(0, 1))).rows[0] as string[]
      const named = await query(startup.columns({ schema, name }))
      const early = await query(startup.columns())
      expect(early.rows).toEqual(named.rows.map((row) => [...(row as unknown[]), schema, name]))
      const found = await query(startup.tables(0, 1, '', { schema, name }))
      expect(found.rows).toEqual([[schema, name, 'BASE TABLE']])
      if (engine === 'mariadb') {
        // A full scan opens every table, which stalls servers with very large catalogs.
        const db = dialect({ dialect: engine })
        const target = { schema: 'fixture', name: 'entries' }
        for (const { sql, params } of [
          db.columns(target),
          catalogSection(db, engine, target, 'constraints', 250).statement(0),
          catalogSection(db, engine, target, 'indexes', 250).statement(0),
          preloadStatement(db, [target, { schema: 'fixture', name: 'links' }]),
        ]) {
          const plan = JSON.stringify((await query({ sql: `EXPLAIN ${sql}`, params })).rows)
          expect(plan).toContain('Scanned 0 databases')
          expect(plan).not.toContain('Scanned all databases')
        }
        // References from other databases, which only the on-demand search reads. One name differs
        // only by case, and the account may only read it, which hides its referential rules.
        root(`CREATE DATABASE archive;
          CREATE TABLE archive.history (g INTEGER, i INTEGER, CONSTRAINT history_entry
            FOREIGN KEY (g,i) REFERENCES fixture.entries(group_id,item) ON DELETE CASCADE);
          CREATE DATABASE Fixture;
          CREATE TABLE Fixture.copies (g INTEGER, i INTEGER, CONSTRAINT copied_entry
            FOREIGN KEY (g,i) REFERENCES fixture.entries(group_id,item));
          GRANT SELECT, REFERENCES ON archive.* TO 'fixture'@'%';
          GRANT SELECT ON Fixture.* TO 'fixture'@'%'`)
        const own = catalogSection(db, engine, target, 'referencedBy', 250).statement(0)
        const { rows } = await query({ sql: `EXPLAIN ${own.sql}`, params: own.params })
        const plan = JSON.stringify(rows)
        expect(plan.match(/Scanned 1 database/g)).toHaveLength(2)
        expect(plan).not.toContain('Scanned all databases')
      }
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
            batchSizes: { tables: 2, columns: 2, indexes: 1, fks: 1 },
          },
        })
      }, engine)
      const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
      const cells = page.getByRole('gridcell')
      await expect(cells).toContainText(['alpha', 'beta'])
      await click('Structure')
      const expectPrimary = async (name: string) => {
        await expect(
          page.getByRole('table', { name: 'Columns' }).getByRole('row').filter({ hasText: name }),
        ).toContainText('PK')
      }
      for (const name of ['group_id', 'item']) await expectPrimary(name)
      await click('Indexes')
      const section = (name: string) => page.getByRole('region', { name })
      await expect(section('Indexes')).toContainText('note_idx')
      await expect(section('Constraints')).toContainText(/PRIMARY KEY .*group_id.*, .*item/)
      await expect(section('Referenced by')).toContainText(/FOREIGN KEY .+g.*, .*i.*REFERENCES/)
      if (engine === 'mariadb') {
        const references = section('Referenced by')
        const entries = references.locator('.catalog-entry')
        await expect(entries).toContainText(['fixture.links'])
        await expect(references).toContainText('Only the current database was searched.')
        await click('Search other databases')
        await expect(entries).toContainText(['fixture.links', 'archive.history', 'Fixture.copies'])
        await expect(entries).toHaveCount(3)
        await expect(entries.nth(1)).toContainText('ON DELETE CASCADE')
        await expect(entries.last()).toContainText('FOREIGN KEY (`g`, `i`)')
        await expect(references).not.toContainText('current database')
      }
      if (engine === 'postgresql') {
        await expect(page.locator('.structure pre')).toContainText('numeric(30,4)')
        await expect(page.getByText('RLS enabled')).toBeVisible()
        const policies = page.getByRole('region', { name: 'Policies' })
        await expect(policies).toContainText('visible_entries')
        await expect(policies).toContainText('item > 0')
      } else {
        await expect(section('Indexes')).toContainText('(`group_id`, `item`) USING BTREE')
        await expect(page.locator('.structure pre')).toContainText('CREATE TABLE `entries`')
        await expect(section('Policies')).toHaveCount(0)
        await expect(section('Row level security')).toHaveCount(0)
      }
      await click('Data')
      await click('Next')
      await expect(cells).toContainText(['gamma'])
      const note = page.getByRole('columnheader', { name: /^note\b/ })
      await note.getByRole('button').click()
      await expect(cells).toContainText(['alpha', 'beta'])
      await expect(note).toHaveAttribute('aria-sort', 'ascending')
      await note.getByRole('button').click()
      await expect(cells).toContainText(['gamma', 'beta'])
      await click('Filter')
      await page.getByPlaceholder('Value').fill('1')
      await click('Apply filters')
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
      await click('Refresh schema')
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
      await click('Refresh schema')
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
        const ack = dialog.getByLabel('I reviewed', { exact: false })
        if (await ack.count()) await ack.check()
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
      for (const column of ['id', 'code']) await expectPrimary(column)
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
      await click('Add condition')
      await fill('Comparison value', '1')
      await apply()
      await expect(cells).toHaveCount(2)
      await click('Structure')
      await click('Alter view')
      const editor = dialog.getByLabel('Edit SELECT')
      await expect(editor).toHaveValue(/where/i)
      await editor.fill('SELECT id, code, title FROM parts')
      await click('Preview SQL')
      await expect(dialog.getByText('Confirm change')).toBeDisabled()
      await click('Cancel')
      await click('Alter view')
      await expect(editor).toHaveValue(/where/i)
      await editor.fill('SELECT id, code, title FROM parts WHERE id = 1')
      await apply()
      await expect(headers).toContainText(['id', 'code', 'title'])
      await expect(cells).toContainText(["O'Brien"])
      const pg = engine === 'postgresql'
      await query({ sql: 'CREATE TABLE teams (id INTEGER PRIMARY KEY, name VARCHAR(40))' })
      await query({ sql: "INSERT INTO teams VALUES (8,'Design'),(9,'Engineering')" })
      const options = "ENUM('Draft','In, review','Owner''s')"
      if (pg) await query({ sql: `CREATE TYPE task_status AS ${options}` })
      await query({
        sql: `CREATE TABLE tasks (
        id INTEGER ${pg ? 'GENERATED ALWAYS AS IDENTITY' : 'AUTO_INCREMENT'} PRIMARY KEY,
        team_id INTEGER, status ${pg ? 'task_status' : options}, active BOOLEAN,
        ${pg ? 'tags TEXT[], settings JSONB,' : ''}
        FOREIGN KEY(team_id) REFERENCES teams(id))`,
      })
      if (!pg)
        await query({
          sql: 'ALTER TABLE tasks ADD COLUMN doubled INT GENERATED ALWAYS AS (team_id * 2) STORED, ADD CONSTRAINT valid_team CHECK (team_id > 0), ADD UNIQUE KEY team_status (team_id,status)',
        })
      await click('Refresh schema')
      await page.locator('aside button').filter({ hasText: 'tasks' }).click()
      if (!pg) {
        await click('Structure')
        await expect(page.getByRole('table', { name: 'Columns' })).toContainText('AUTO_INCREMENT')
        await expect(page.getByRole('table', { name: 'Columns' })).toContainText(
          /GENERATED ALWAYS AS .*team_id.*STORED/,
        )
        await expect(section('Constraints')).toContainText('valid_team')
        await expect(section('Constraints')).toContainText(
          'FOREIGN KEY (`team_id`) REFERENCES `fixture`.`teams` (`id`)',
        )
        await expect(section('Indexes')).toContainText('UNIQUE')
        await expect(section('Indexes')).toContainText('(`team_id`, `status`)')
        await expect(page.locator('.structure pre')).toContainText('valid_team')
        await click('Data')
      }
      await click('Add record')
      await expect(dialog.getByLabel('id', { exact: true })).toBeDisabled()
      await dialog.getByText('Search teams').click()
      await dialog.getByPlaceholder('Search teams').fill('engi')
      await dialog.getByRole('button', { name: 'Engineering (#9)' }).click()
      await dialog.getByLabel('status', { exact: true }).selectOption({ label: 'In, review' })
      await dialog.getByRole('switch').click()
      if (pg) {
        await click('Add item to tags')
        await fill('tags', 'a,"quoted"')
        await fill('settings', '{"version": 2}')
      }
      await click('Save')
      await expect(cells).toContainText(['1', '9', 'In, review'])
      await select(1)
      await click('Edit')
      await expect(dialog.getByRole('switch')).toBeChecked()
      if (pg) {
        await expect(dialog.getByRole('textbox', { name: 'tags' })).toHaveValue('a,"quoted"')
        await expect(dialog.getByLabel('settings', { exact: true })).toHaveValue(/"version": 2/)
      }
      await dialog.getByLabel('status', { exact: true }).selectOption({ label: "Owner's" })
      await click('Save')
      await expect(cells).toContainText(['1', '9', "Owner's"])

      await page.locator('aside button').filter({ hasText: 'teams' }).click()
      await expect(cells).toHaveText(['8', 'Design', '9', 'Engineering'])
      await select(1)
      await click('Edit')
      // Saving identical text matches the row, so it must not look like a lost update.
      await fill('name', 'Design')
      await click('Save')
      await expect(dialog).toHaveCount(0)
      await select(1)
      await click('Edit')
      await fill('name', 'Typed before the delete')
      await query({ sql: 'DELETE FROM teams WHERE id = 8' })
      await click('Save')
      await expect(dialog.getByRole('alert')).toContainText('No row was changed')
      await expect(dialog.getByRole('textbox', { name: 'name', exact: true })).toHaveValue(
        'Typed before the delete',
      )
      await click('Cancel')
      await select(1)
      await remove()
      await expect(page.getByRole('alert')).toContainText('Records not found for deletion: 1')
      await expect(cells).toHaveText(['9', 'Engineering'])

      // Columns read ahead for several tables match the single-table read, row for row.
      for (const columns of [250, 2]) {
        const db = dialect({ dialect: engine, batchSizes: { columns } })
        const listed = (await query(db.tables(0, 25))).rows as string[][]
        const targets = listed.map(([schema, name]) => ({ schema, name }))
        for (const name of ['entries', 'links', 'summary', 'tasks', 'part_names'])
          expect(targets.map((t) => t.name)).toContain(name)
        const { rows } = await query(preloadStatement(db, targets))
        const found = preloadedColumns(rows as unknown[][], targets, columns)
        for (const target of targets) {
          const single = (await query(dialect({ dialect: engine }).columns(target))).rows
          // Tables that fill a page are left to the normal read.
          expect(found.get(target)).toEqual(single.length < columns ? single : undefined)
        }
      }
    })
  })
}
