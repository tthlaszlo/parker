import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, test } from '@playwright/test'
import mysql from 'mysql2/promise'
import pg from 'pg'
import { columnDialect } from '../src/dialects/column'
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

      // An existing column changes and goes through the form, with the reads sent like any other.
      await query({ sql: "ALTER TABLE teams ADD COLUMN extra VARCHAR(20) DEFAULT 'x'" })
      await click('Refresh schema')
      await page.locator('aside button').filter({ hasText: 'teams' }).click()
      await expect(headers).toContainText(['extra'])
      await click('Structure')
      await click('Alter table')
      await dialog.getByLabel('Change').selectOption('Change column')
      await dialog.getByLabel('Column name').selectOption('name')
      await dialog.getByLabel('Data type').selectOption('VARCHAR(255)')
      await dialog.getByLabel('Nullable').uncheck()
      await click('Preview SQL')
      await dialog.getByLabel('I understand', { exact: false }).check()
      await click('Confirm change')
      await expect(dialog).toHaveCount(0)
      const changed = await query({
        sql: "SELECT character_maximum_length, is_nullable FROM information_schema.columns WHERE table_name = 'teams' AND column_name = 'name'",
      })
      expect((changed.rows as unknown[][])[0]?.map(String)).toEqual(['255', 'NO'])
      await click('Structure')
      await click('Alter table')
      await dialog.getByLabel('Change').selectOption('Drop column')
      await dialog.getByLabel('Column name').selectOption('extra')
      await expect(dialog.locator('p.mono')).toBeVisible()
      await click('Preview SQL')
      await dialog.getByLabel('I understand', { exact: false }).check()
      await click('Confirm change')
      await expect(dialog).toHaveCount(0)
      await expect(headers).toContainText(['id', 'name'])
      await expect(headers.filter({ hasText: 'extra' })).toHaveCount(0)
    })
  })
}

const columnDefinitions = {
  mysql: [
    'place POINT SRID 4326',
    "expression VARCHAR(40) DEFAULT (concat('a', 'b'))",
    'ratio DOUBLE DEFAULT (1 + 2)',
    'identifier VARCHAR(36) DEFAULT (uuid())',
  ],
  mariadb: [
    'blurb TEXT COMPRESSED',
    "expression VARCHAR(40) DEFAULT (concat('a', 'b'))",
    'ratio DOUBLE DEFAULT (1 + 2)',
    'identifier VARCHAR(36) DEFAULT uuid()',
    'positive INT CHECK (positive > 0)',
  ],
}

for (const engine of ['mysql', 'mariadb'] as const) {
  test(`${engine} restates columns faithfully`, async () => {
    test.setTimeout(180000)
    await database(engine, async (query) => {
      const db = columnDialect({ dialect: engine })
      const t = { schema: 'fixture', name: 'target' }
      const read = async (statement: Statement) => (await query(statement)).rows as unknown[][]
      const definition = async () => String((await read({ sql: 'SHOW CREATE TABLE target' }))[0])
      await query({
        sql: `CREATE TABLE target (${[
          'id INT AUTO_INCREMENT PRIMARY KEY',
          "name VARCHAR(80) CHARACTER SET latin1 COLLATE latin1_bin NOT NULL DEFAULT 'O''Brien' COMMENT 'It''s a \\\\ name, (NOT NULL) DEFAULT 1'",
          'note VARCHAR(40)',
          'code VARCHAR(20) NOT NULL',
          "city VARCHAR(20) COLLATE utf8mb4_bin DEFAULT 'Győr'",
          'stamp TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)',
          'seen TIMESTAMP NULL DEFAULT NULL',
          'secret INT INVISIBLE DEFAULT 5',
          "total INT UNSIGNED NOT NULL DEFAULT 1 COMMENT 'sum'",
          "flags BIT(3) DEFAULT b'101'",
          "kind ENUM('a','b,c','d''e') NOT NULL DEFAULT 'b,c'",
          'doc JSON',
          'amount DECIMAL(30,4) DEFAULT -1.5',
          'base INT',
          'twice INT GENERATED ALWAYS AS (base * 2) STORED',
          ...columnDefinitions[engine],
          'KEY by_name (name)',
          'UNIQUE KEY pair (code, total)',
          'CONSTRAINT total_positive CHECK (total >= 0)',
        ].join(', ')}) DEFAULT CHARACTER SET utf8mb4`,
      })
      // MariaDB 10.6 has it off, which refuses NOT NULL timestamps without a default.
      await query({ sql: 'SET SESSION explicit_defaults_for_timestamp=1' })
      const original = await definition()
      // SHOW CREATE TABLE is not byte-exact, so the stored default is what counts.
      const city = async () => {
        await query({ sql: "INSERT INTO target (code) VALUES ('probe')" })
        const [row] = await read({ sql: "SELECT HEX(city) FROM target WHERE code='probe'" })
        await query({ sql: "DELETE FROM target WHERE code='probe'" })
        return String((row as unknown[])[0])
      }
      const hex = (text: string) => Buffer.from(text).toString('hex').toUpperCase()
      expect(await city()).toBe(hex('Győr'))
      const names = (
        await read({
          sql: "SELECT column_name FROM information_schema.columns WHERE table_schema='fixture' AND table_name='target' ORDER BY ordinal_position",
        })
      ).map((row) => String((row as unknown[])[0]))
      const keep = { type: '', default: 'keep' as const, value: '' }
      for (const name of names) {
        const before = await db.read(t, name, read)
        expect(before.definition?.inexact, name).toBe(false)
        if (before.generated || before.identity || before.primary) continue
        // Every column goes to the other nullability and back, which must leave no trace.
        for (const nullable of [!before.nullable, before.nullable]) {
          const state = await db.read(t, name, read)
          const sql = db.alter(t, state, { ...keep, nullable })
          expect(sql).toContain('MODIFY COLUMN')
          await query({ sql })
          expect((await db.read(t, name, read)).nullable, sql).toBe(nullable)
        }
        const after = await db.read(t, name, read)
        expect([after.type, after.charset], name).toEqual([before.type, before.charset])
        // A nullable column without a default gains DEFAULT NULL, and a NOT NULL one loses it.
        if (before.fallback !== null) expect(after.fallback, name).toBe(before.fallback)
        expect(after.definition?.rest, name).toEqual(before.definition?.rest)
        expect(after.definition?.compressed, name).toBe(before.definition?.compressed)
      }
      const implicit = (text: string) => text.replace(/ DEFAULT NULL| AUTO_INCREMENT=\d+/g, '')
      expect(implicit(await definition())).toBe(implicit(original))
      expect(await city()).toBe(hex('Győr'))

      // A type change keeps everything that still applies to the new type.
      const change = async (name: string, next: Partial<Parameters<typeof db.alter>[2]>) => {
        const state = await db.read(t, name, read)
        const sql = db.alter(t, state, { ...keep, nullable: state.nullable, ...next })
        await query({ sql })
        return { sql, state: await db.read(t, name, read) }
      }
      const name = await change('name', { type: 'VARCHAR(255)' })
      expect(name.state.type).toBe('varchar(255)')
      expect(name.state.charset).toBe('CHARACTER SET latin1 COLLATE latin1_bin')
      expect(name.state.nullable).toBe(false)
      expect(name.state.fallback).toContain('Brien')
      expect(await definition()).toContain('(NOT NULL) DEFAULT 1')
      const total = await change('total', { type: 'BIGINT' })
      expect(total.state.type).toMatch(/^bigint/)
      expect(total.state.definition?.rest).toEqual(["COMMENT 'sum'"])
      expect(total.state.fallback).toMatch(/1/)
      const id = await change('id', { type: 'BIGINT' })
      expect(id.state.identity).toBe(true)
      expect(id.state.primary).toBe(true)

      // Defaults alone use the narrow statement, which leaves the definition alone.
      const dropped = await change('total', { default: 'drop' })
      expect(dropped.sql).toBe('ALTER TABLE `fixture`.`target` ALTER COLUMN `total` DROP DEFAULT')
      expect(dropped.state.fallback).toBeNull()
      expect(dropped.state.definition?.rest).toEqual(["COMMENT 'sum'"])
      const set = await change('total', { default: 'set', value: '7' })
      expect(set.sql).toContain('ALTER COLUMN `total` SET DEFAULT 7')
      expect(set.state.fallback).toMatch(/7/)
      await change('note', { default: 'set', value: "it's" })
      const now = await change('seen', { default: 'set', value: 'current_timestamp' })
      expect(now.state.fallback).toMatch(/current_timestamp/i)
      expect(now.state.definition?.rest.join()).not.toMatch(/on update/i)

      // Dropping: keys that span columns are protected, and a column's own go with it.
      const code = await db.read(t, 'code', read)
      expect(() => db.drop(t, code)).toThrow('pair')
      const key = await db.read(t, 'id', read)
      expect(() => db.drop(t, key)).toThrow('Primary key')
      const own = await db.read(t, 'name', read)
      expect(own.owners.map((owner) => owner.name)).toEqual(['by_name'])
      await query({ sql: db.drop(t, own) })
      expect(await definition()).not.toContain('by_name')
    })
  })
}

for (const engine of ['mysql', 'mariadb'] as const) {
  test(`${engine} leaves 4-byte characters that it cannot print alone`, async () => {
    test.setTimeout(180000)
    await database(engine, async (query) => {
      const db = columnDialect({ dialect: engine })
      const t = { schema: 'fixture', name: 'emoji' }
      const read = async (statement: Statement) => (await query(statement)).rows as unknown[][]
      await query({
        sql: `CREATE TABLE emoji (${[
          'id INT AUTO_INCREMENT PRIMARY KEY',
          "face VARCHAR(16) DEFAULT '👍'",
          "mood ENUM('👍','ok') DEFAULT 'ok'",
          "greeting VARCHAR(16) CHARACTER SET latin1 DEFAULT (concat('a', 'b'))",
          "expression VARCHAR(16) DEFAULT (concat('👍','a'))",
          "size INT DEFAULT (length('👍'))",
          "checked VARCHAR(16) CHECK (checked <> '👍')",
        ].join(', ')}) DEFAULT CHARACTER SET utf8mb4`,
      })
      const stored = async (name: string, value = 'DEFAULT') => {
        await query({ sql: `INSERT INTO emoji (${name}) VALUES (${value})` })
        const [row] = await read({ sql: `SELECT HEX(${name}) FROM emoji ORDER BY id DESC LIMIT 1` })
        await query({ sql: 'DELETE FROM emoji' })
        return String((row as unknown[])[0])
      }
      const hex = (text: string) => Buffer.from(text).toString('hex').toUpperCase()
      const keep = { type: '', default: 'keep' as const, value: '' }
      const before = [await stored('face'), await stored('expression'), await stored('size')]
      expect(before[0]).toBe(hex('👍'))

      // What the server prints as "?" differs: MariaDB does it to literal defaults, MySQL to
      // expressions, and both to enum labels. MODIFY would store the "?".
      const masked = engine === 'mariadb' ? ['face', 'mood'] : ['mood', 'expression', 'size']
      for (const name of masked) {
        const state = await db.read(t, name, read)
        expect(state.definition?.masked, name).toBe(true)
        expect(() => db.alter(t, state, { ...keep, nullable: false }), name).toThrow('as "?"')
      }
      expect([await stored('face'), await stored('expression'), await stored('size')]).toEqual(
        before,
      )
      expect(await stored('mood', "'👍'")).toBe(hex('👍'))

      // A change of the default alone leaves the type as it is.
      const narrow = { ...keep, nullable: true }
      const mood = await db.read(t, 'mood', read)
      await query({ sql: db.alter(t, mood, { ...narrow, default: 'drop' }) })
      expect(await stored('mood', "'👍'")).toBe(hex('👍'))
      const face = await db.read(t, 'face', read)
      await query({ sql: db.alter(t, face, { ...narrow, default: 'set', value: '🎉' }) })
      expect(await stored('face')).toBe(hex('🎉'))

      // Whatever else is restated keeps what it stores, or is refused.
      const rest = { greeting: hex('ab'), face: hex('🎉'), expression: before[1], size: before[2] }
      for (const [name, value] of Object.entries(rest)) {
        const state = await db.read(t, name, read)
        if (state.definition?.masked) continue
        await query({ sql: db.alter(t, state, { ...keep, nullable: false }) })
        expect(await stored(name), name).toBe(value)
      }
      const checked = await db.read(t, 'checked', read)
      if (checked.definition?.masked)
        expect(() => db.alter(t, checked, { ...keep, nullable: false })).toThrow('as "?"')
      else await query({ sql: db.alter(t, checked, { ...keep, nullable: false }) })
      await expect(query({ sql: "INSERT INTO emoji (checked) VALUES ('👍')" })).rejects.toThrow()
    })
  })
}

test('postgresql changes columns atomically', async () => {
  test.setTimeout(180000)
  await database('postgresql', async (query) => {
    const db = columnDialect({ dialect: 'postgresql' })
    const t = { schema: 'public', name: 'target' }
    const read = async (statement: Statement) => (await query(statement)).rows as unknown[][]
    for (const sql of [
      'CREATE TABLE target (id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY, code VARCHAR(20) COLLATE "C" DEFAULT \'7\', other INTEGER, amount NUMERIC(30,4), tags TEXT[], base INTEGER, twice INTEGER GENERATED ALWAYS AS (base * 2) STORED, UNIQUE (other, amount), CHECK (amount > 0))',
      "COMMENT ON COLUMN target.code IS 'kept'",
      'CREATE INDEX by_code ON target (lower(code))',
      "INSERT INTO target (code, other) VALUES ('12', 1)",
    ])
      await query({ sql })
    const keep = { type: '', default: 'keep' as const, value: '' }
    const apply = async (name: string, change: Partial<Parameters<typeof db.alter>[2]>) => {
      const state = await db.read(t, name, read)
      const sql = db.alter(t, state, { ...keep, nullable: state.nullable, ...change })
      await query({ sql })
      return { sql, state: await db.read(t, name, read) }
    }
    // The server refuses a default it cannot cast, and nothing of the statement applies.
    const before = await db.read(t, 'code', read)
    await expect(
      query({ sql: db.alter(t, before, { ...keep, type: 'BOOLEAN', nullable: false }) }),
    ).rejects.toThrow()
    expect((await db.read(t, 'code', read)).revision).toBe(before.revision)
    const text = await apply('code', { type: 'TEXT', nullable: false })
    expect(text.state).toMatchObject({
      type: 'text',
      nullable: false,
      collation: 'pg_catalog."C"',
    })
    expect(text.state.fallback).toContain("'7'")
    // A new default replaces the old one before the type changes, which needs no cast then.
    await query({ sql: "ALTER TABLE target ALTER COLUMN code SET DEFAULT 'none'" })
    await expect(apply('code', { type: 'INTEGER' })).rejects.toThrow()
    const number = await db.read(t, 'code', read)
    await query({ sql: 'DROP INDEX by_code' })
    // Without a USING expression, text does not turn into numbers.
    await expect(
      query({
        sql: db.alter(t, number, {
          type: 'INTEGER',
          nullable: false,
          default: 'set',
          value: '3',
        }),
      }),
    ).rejects.toThrow('cannot be cast automatically')
    expect((await db.read(t, 'code', read)).fallback).toContain('none')
    const other = await apply('other', { type: 'BIGINT', default: 'set', value: '5' })
    expect(other.state).toMatchObject({ type: 'bigint', fallback: '5' })
    expect((await apply('other', { default: 'drop' })).state.fallback).toBeNull()
    const id = await apply('id', { type: 'BIGINT' })
    expect(id.state).toMatchObject({ type: 'bigint', identity: true, primary: true })
    expect((await read({ sql: "SELECT col_description('target'::regclass, 2)" }))[0]).toEqual([
      'kept',
    ])
    const shared = await db.read(t, 'other', read)
    expect(() => db.drop(t, shared)).toThrow('covers other columns')
    await query({ sql: 'CREATE INDEX by_tags ON target (tags)' })
    const tags = await db.read(t, 'tags', read)
    expect(tags.owners).toEqual([{ name: 'by_tags', columns: 1, primary: false }])
    await query({ sql: db.drop(t, tags) })
    await query({ sql: 'CREATE VIEW codes AS SELECT code FROM target' })
    const viewed = await db.read(t, 'code', read)
    await expect(query({ sql: db.drop(t, viewed) })).rejects.toThrow('depend')
  })
})

for (const engine of ['mysql', 'mariadb'] as const) {
  test(`${engine} loses nothing when a default changes`, async () => {
    test.setTimeout(180000)
    await database(engine, async (query) => {
      const db = columnDialect({ dialect: engine })
      const t = { schema: 'fixture', name: 'target' }
      const read = async (statement: Statement) => (await query(statement)).rows as unknown[][]
      // Session settings need the text protocol of a statement without parameters.
      const run = async (...list: string[]) => {
        for (const sql of list) await query({ sql })
      }
      const definition = async () =>
        String((await read({ sql: 'SHOW CREATE TABLE target' }))[0]?.[1])
      const line = async (name: string) =>
        (await definition()).split('\n').find((text) => text.startsWith(`  \`${name}\` `)) ?? ''
      const keep = { type: '', default: 'keep' as const, value: '' }
      const change = async (name: string, next: Partial<Parameters<typeof db.alter>[2]>) => {
        const state = await db.read(t, name, read)
        const sql = db.alter(t, state, { ...keep, nullable: state.nullable, ...next })
        await query({ sql })
        return sql
      }
      const refuses = async (name: string, next: Partial<Parameters<typeof db.alter>[2]>) => {
        const state = await db.read(t, name, read)
        expect(() => db.alter(t, state, { ...keep, nullable: state.nullable, ...next })).toThrow(
          /restate/,
        )
      }
      const drop = { default: 'drop' as const }
      const set = (value: string) => ({ default: 'set' as const, value })

      // Off by default on MariaDB 10.6; the other setting is checked further down.
      await run('SET SESSION explicit_defaults_for_timestamp=1')
      await run(
        `CREATE TABLE target (i INT, n INT DEFAULT 2, words TEXT, label VARCHAR(8),
          loose TIMESTAMP(3) NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
          kept TIMESTAMP(3) NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
          fixed TIMESTAMP NOT NULL DEFAULT '2000-01-01 00:00:00' ON UPDATE CURRENT_TIMESTAMP,
          precise DATETIME(3) NOT NULL, plain DATETIME DEFAULT CURRENT_TIMESTAMP)`,
      )
      if (engine === 'mysql') await run("ALTER TABLE target MODIFY words TEXT DEFAULT ('a')")
      else await run("ALTER TABLE target MODIFY words TEXT DEFAULT 'a'")

      // A nullable column stays optional without its default.
      await change('n', drop)
      await change('words', drop)
      await run('INSERT INTO target (precise) VALUES (NOW())')
      expect((await read({ sql: 'SELECT n, words FROM target' }))[0]).toEqual([null, null])

      await change('loose', drop)
      expect(await line('loose')).toMatch(/ON UPDATE current_timestamp\(3\)/i)
      expect((await db.read(t, 'loose', read)).fallback).toBeNull()
      await change('kept', set('CURRENT_TIMESTAMP'))
      expect(await line('kept')).toMatch(
        /DEFAULT current_timestamp\(3\) ON UPDATE current_timestamp\(3\)/i,
      )
      // MariaDB 10.6 ignores ALTER COLUMN over a CURRENT_TIMESTAMP default.
      await change('plain', drop)
      expect((await db.read(t, 'plain', read)).fallback).toBeNull()
      await change('fixed', drop)
      expect(await line('fixed')).toMatch(/NOT NULL ON UPDATE current_timestamp/i)
      await change('fixed', set('CURRENT_TIMESTAMP'))
      expect(await line('fixed')).toMatch(/DEFAULT current_timestamp(\(\))? ON UPDATE/i)
      // MariaDB cannot drop this default without losing ON UPDATE or adding a zero date.
      if (engine === 'mariadb') await expect(change('fixed', drop)).rejects.toThrow('zero date')
      else {
        await change('fixed', drop)
        expect(await line('fixed')).toMatch(/NOT NULL ON UPDATE current_timestamp/i)
      }
      await change('precise', set('current_timestamp'))
      expect(await line('precise')).toMatch(/DEFAULT current_timestamp\(3\)/i)
      await change('label', set(''))
      expect((await db.read(t, 'label', read)).fallback).toBe("''")

      // Such a server would give a NOT NULL timestamp a default and ON UPDATE of its own.
      await run(
        "ALTER TABLE target MODIFY fixed TIMESTAMP NOT NULL DEFAULT '2000-01-01 00:00:00'",
        'SET SESSION explicit_defaults_for_timestamp=0',
      )
      const state = await db.read(t, 'fixed', read)
      expect(() =>
        db.alter(t, state, { ...keep, nullable: state.nullable, default: 'drop' }),
      ).toThrow('explicit_defaults_for_timestamp')
      await change('fixed', set('CURRENT_TIMESTAMP'))
      expect(await line('fixed')).not.toMatch(/ON UPDATE/i)
      await change('kept', drop)
      expect((await db.read(t, 'kept', read)).fallback).toBeNull()
      await run('SET SESSION explicit_defaults_for_timestamp=1')

      // Without quoted names, the keys would go unnoticed.
      await run('SET SESSION sql_quote_show_create=0')
      await expect(db.read(t, 'n', read)).rejects.toThrow('Cannot read')
      await run('SET SESSION sql_quote_show_create=1')

      if (engine !== 'mariadb') return
      // information_schema finds both names when asked for either.
      await run(
        'CREATE OR REPLACE TABLE target (`kor` VARCHAR(8) CHARACTER SET latin1, `kór` VARCHAR(8) CHARACTER SET utf8mb4) DEFAULT CHARSET=utf8mb4',
      )
      expect((await db.read(t, 'kor', read)).charset).toContain('latin1')
      await change('kor', { nullable: false })
      await change('kór', { nullable: false })
      expect(await line('kor')).toContain('latin1')
      expect(await line('kór')).not.toContain('latin1')

      // Attributes that follow the default, and engine options printed as a comment.
      await run(
        "SET SESSION sql_mode='IGNORE_BAD_TABLE_OPTIONS'",
        'CREATE OR REPLACE TABLE target (versioned INT DEFAULT 1 WITHOUT SYSTEM VERSIONING, optioned INT DEFAULT 1 foo=bar) WITH SYSTEM VERSIONING',
      )
      for (const mode of ['IGNORE_BAD_TABLE_OPTIONS', 'STRICT_TRANS_TABLES']) {
        await run(`SET SESSION sql_mode='${mode}'`)
        expect(await line('optioned')).toContain('bar')
        for (const name of ['versioned', 'optioned']) {
          expect((await db.read(t, name, read)).fallback).toBe('1')
          await refuses(name, drop)
          await refuses(name, set('2'))
          await refuses(name, { nullable: false })
        }
      }

      // These modes hide AUTO_INCREMENT or ON UPDATE from SHOW CREATE TABLE.
      await run(
        'CREATE OR REPLACE TABLE target (id INT AUTO_INCREMENT PRIMARY KEY, seen TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP)',
      )
      for (const mode of ['NO_FIELD_OPTIONS', 'MYSQL323', 'MYSQL40']) {
        await run(`SET SESSION sql_mode='${mode}'`)
        expect(await definition()).not.toMatch(/ON UPDATE/i)
        await refuses('seen', set('CURRENT_TIMESTAMP'))
        await refuses('id', { type: 'BIGINT' })
      }
    })
  })
}

test('postgresql names or refuses everything a column change would lose', async () => {
  test.setTimeout(180000)
  await database('postgresql', async (query) => {
    const db = columnDialect({ dialect: 'postgresql' })
    const read = async (statement: Statement) => (await query(statement)).rows as unknown[][]
    const run = async (...list: string[]) => {
      for (const sql of list) await query({ sql })
    }
    const column = (table: string, name: string) =>
      db.read({ schema: 'public', name: table }, name, read)
    const names = async (table: string, name: string) =>
      (await column(table, name)).owners.map((owner) => owner.name)
    const keep = { type: '', default: 'keep' as const, value: '' }
    const change = async (
      table: string,
      name: string,
      next: Partial<Parameters<typeof db.alter>[2]>,
    ) => {
      const state = await column(table, name)
      const sql = db.alter({ schema: 'public', name: table }, state, {
        ...keep,
        nullable: state.nullable,
        ...next,
      })
      await query({ sql })
      return { sql, state: await column(table, name) }
    }
    const refusal = async (table: string, name: string) => {
      const state = await column(table, name)
      try {
        db.drop({ schema: 'public', name: table }, state)
      } catch (reason) {
        return (reason as Error).message
      }
      return ''
    }

    // Columns that a key's index only includes, or that only a predicate reads.
    await run(
      'CREATE TABLE keyed (id INTEGER, note TEXT, PRIMARY KEY (id) INCLUDE (note))',
      'CREATE TABLE included (a INTEGER, b INTEGER, c INTEGER, d INTEGER, UNIQUE (a) INCLUDE (b))',
      'CREATE INDEX included_index ON included (c) INCLUDE (d)',
      'CREATE TABLE excluded (a INTEGER, b INTEGER, CONSTRAINT positive EXCLUDE (a WITH =) WHERE (b > 0))',
      'CREATE TABLE same (id INTEGER PRIMARY KEY, up INTEGER REFERENCES same (id), other INTEGER)',
    )
    expect(await refusal('keyed', 'note')).toContain('Primary key')
    expect((await column('keyed', 'note')).primary).toBe(false)
    expect((await change('keyed', 'note', { type: 'VARCHAR(255)' })).state.type).toContain(
      'varying',
    )
    for (const [name, owner] of [
      ['a', 'included_a_b_key'],
      ['b', 'included_a_b_key'],
      ['c', 'included_index'],
      ['d', 'included_index'],
    ])
      expect(await refusal('included', name)).toContain(owner)
    for (const name of ['a', 'b']) expect(await refusal('excluded', name)).toContain('positive')
    // A key that references its own table covers one column of it.
    expect(await refusal('same', 'up')).toBe('')

    // What partitions and child tables define on their own.
    await run(
      'CREATE TABLE parted (region INTEGER, note TEXT, extra INTEGER, plain INTEGER) PARTITION BY LIST (region)',
      'CREATE TABLE parted_one PARTITION OF parted FOR VALUES IN (1) PARTITION BY LIST (region)',
      'CREATE TABLE parted_leaf PARTITION OF parted_one FOR VALUES IN (1)',
      'CREATE INDEX local_index ON parted_leaf (note, region)',
      'CREATE INDEX shared_index ON parted (plain)',
      'CREATE TABLE base (a INTEGER, b INTEGER, c INTEGER, CHECK (c > 0))',
      'CREATE TABLE derived (d INTEGER, CONSTRAINT derived_check CHECK (a > d)) INHERITS (base)',
      'CREATE UNIQUE INDEX derived_key ON derived (b, d)',
    )
    expect(await refusal('parted', 'note')).toContain('local_index (parted_leaf)')
    expect(await names('parted', 'plain')).toEqual(['shared_index'])
    expect(await refusal('base', 'a')).toContain('derived_check (derived)')
    expect(await refusal('base', 'b')).toContain('derived_key (derived)')
    expect(await names('base', 'c')).toEqual(['base_c_check'])
    // A default set on the table would replace the partition's own.
    await run('ALTER TABLE parted_leaf ALTER COLUMN extra SET DEFAULT 9')
    await expect(change('parted', 'extra', { default: 'set', value: '1' })).rejects.toThrow(
      'child table',
    )
    await change('parted', 'extra', { nullable: false })
    expect((await column('parted_leaf', 'extra')).fallback).toBe('9')
    await change('parted', 'plain', { default: 'set', value: '1' })
    await change('parted', 'plain', { default: 'drop' })

    await run(
      'CREATE TABLE counted (id SERIAL, a INTEGER, b INTEGER)',
      'CREATE STATISTICS counted_statistics ON a, b FROM counted',
    )
    expect(await names('counted', 'a')).toEqual(['counted_statistics'])
    expect(await refusal('counted', 'a')).toBe('')
    expect(await names('counted', 'id')).toEqual(['counted_id_seq'])
    const counted = await change('counted', 'id', { type: 'BIGINT' })
    expect(counted.state).toMatchObject({ type: 'bigint', identity: true, serial: true })
    // Which is why the review warns about it.
    expect(
      (
        await read({
          sql: "SELECT seqmax::text FROM pg_sequence WHERE seqrelid='counted_id_seq'::regclass",
        })
      )[0],
    ).toEqual(['2147483647'])

    await run('CREATE TABLE single (only_one INTEGER)')
    expect(await refusal('single', 'only_one')).toContain('only column')

    await run(
      'CREATE DOMAIN code AS TEXT COLLATE "C"',
      'CREATE TABLE spelled (a code, b name, c VARCHAR(8))',
    )
    for (const name of ['a', 'b']) {
      const next = await change('spelled', name, { type: 'TEXT' })
      expect(next.sql).toContain('TYPE TEXT COLLATE pg_catalog."C"')
      expect(next.state.collation).toBe('pg_catalog."C"')
    }
    expect((await column('spelled', 'c')).collation).toBeUndefined()
    const empty = await change('spelled', 'c', { default: 'set', value: '' })
    expect(empty.state.fallback).toBe("''::character varying")
  })
})
