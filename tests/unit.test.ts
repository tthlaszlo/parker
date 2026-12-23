import { strFromU8, unzipSync } from 'fflate'
import { describe, expect, it, vi } from 'vitest'
import { arrayItems, prettyJson } from '../src/components/field-editor'
import { cached, earlyColumns, openCatalog, Session } from '../src/core/catalog'
import { parseSnapshot, plainColumns, takeSnapshot } from '../src/core/snapshot'
import { keepsSchema } from '../src/core/sql-text'
import { reselect } from '../src/core/table-view'
import type { Context } from '../src/core/ui'
import { type ColumnState, columnDialect } from '../src/dialects/column'
import { constraintDialect, parseObjects, type TableObject } from '../src/dialects/constraint'
import { diskProjection } from '../src/dialects/disk'
import { arrayParameter, fieldFromColumn } from '../src/dialects/fields'
import { mysqlDetails, mysqlQuery, showCreate } from '../src/dialects/mysql-structure'
import { schemaDialect } from '../src/dialects/schema'
import { dialect } from '../src/dialects/sql'
import { inspectQuery, preview } from '../src/dialects/structure'
import { commands } from '../src/features/keys'
import { keepPreloaded, preloadedColumns, preloadStatement } from '../src/features/preload'
import { streamExport } from '../src/features/stream'
import { xlsx } from '../src/features/xlsx'
import { format, localize } from '../src/messages'
import { normalize, transport } from '../src/transport'
import type { Statement } from '../src/types'

const t = { schema: 'public', name: 'items' }
describe('SQL', () => {
  for (const engine of ['mysql', 'mariadb'] as const)
    it(`quotes ${engine} structure names and binds catalog filters`, () => {
      const db = dialect({ dialect: engine })
      const target = { schema: 'work', name: 'odd`name' }
      expect(showCreate(db, target).sql).toBe('SHOW CREATE TABLE `work`.`odd``name`')
      const query = mysqlQuery(db, target, 'referencedBy', 1, 3, engine === 'mariadb')
      // MariaDB also names the referencing schema, after the table both engines bind first.
      expect(query.params).toEqual(
        engine === 'mariadb' ? ['work', 'odd`name', 'work', 'work'] : ['work', 'odd`name'],
      )
      expect(query.sql).not.toContain(target.name)
      expect(query.sql).toContain('LIMIT 1 OFFSET 3')
      expect(
        mysqlDetails(db, 'indexes', [
          ['ix', 'INDEX', 'BTREE', 'a`b', 10, 'D', null],
          ['ix', 'INDEX', 'BTREE', 'second', null, 'A', null],
        ]),
      ).toEqual([['ix', '(`a``b`(10) DESC, `second`) USING BTREE', 'INDEX']])
    })

  it('separates MariaDB references from other databases and numbers parameters in order', () => {
    const db = dialect({ dialect: 'mariadb', parameters: { style: 'numbered' } })
    const read = (others: boolean) => mysqlQuery(db, t, 'referencedBy', 2, 0, true, others)
    const target = 'WHERE k.referenced_table_schema=$1 AND k.referenced_table_name=$2'
    const own = read(false)
    expect(own.sql).toContain(target + ' AND k.table_schema=$3)')
    expect(own.sql).toContain('WHERE constraint_schema=$4)')
    expect(own.params).toEqual(['public', 'items', 'public', 'public'])
    const others = read(true)
    expect(others.sql).toContain(target + ' AND BINARY k.table_schema<>$3)')
    expect(others.sql).toContain('WHERE BINARY constraint_schema<>$4)')
    expect(others.params).toEqual(own.params)
    const named = dialect({ dialect: 'mariadb', parameters: { style: 'named' } })
    expect(mysqlQuery(named, t, 'referencedBy', 2, 0, true).params).toEqual({
      p1: 'public',
      p2: 'items',
      p3: 'public',
      p4: 'public',
    })
    const mysql = mysqlQuery(db, t, 'referencedBy', 2, 0, false)
    expect(mysql.sql).toContain('WHERE k.referenced_table_schema=$1')
  })

  it('binds catalog filters and preserves quoted definitions in the PostgreSQL preview', () => {
    const db = dialect({ dialect: 'postgresql', parameters: { style: 'named' } })
    const target = { schema: 'work', name: 'project"Cost' }
    const statement = inspectQuery(db, target, 'constraints', 2, 4)
    expect(statement.params).toEqual({ p1: 'work', p2: target.name })
    expect(statement.sql).not.toContain(target.name)
    expect(statement.sql).toContain('LIMIT 2 OFFSET 4')
    const ddl = preview(
      db,
      target,
      [
        ['cost', 'numeric(12,2)', 'NO', 0],
        ['item"Name', 'text', 'YES', null],
      ],
      [['positive', 'CHECK (cost >= 0)']],
      [
        ['idx', 'CREATE INDEX idx ON test ("itemName")', 'INDEX', 0],
        ['pk', 'duplicate', 'PRIMARY', 1],
      ],
    )
    expect(ddl).toContain('CREATE TABLE "work"."project""Cost"')
    expect(ddl).toContain('"cost" numeric(12,2) DEFAULT 0 NOT NULL')
    expect(ddl).toContain('"item""Name" text')
    expect(ddl).toContain('CONSTRAINT "positive" CHECK (cost >= 0)')
    expect(ddl).toContain('CREATE INDEX idx ON test ("itemName");')
    expect(ddl).not.toContain('duplicate')
  })
  for (const engine of ['mysql', 'mariadb', 'postgresql'] as const) {
    it('binds identifiers and values for ' + engine, () => {
      const db = dialect({ dialect: engine })
      const s = db.write(t, 'UPDATE', { name: "O'Reilly" }, { a: 1, b: 2 })
      expect(s.params).toEqual(["O'Reilly", 1, 2])
      expect(s.sql).not.toContain('Reilly')
      expect(s.sql).toContain(engine === 'postgresql' ? '"b" = $3' : '`b` = ?')
      expect(() => db.write(t, 'DELETE', {})).toThrow()
      expect(() => db.write(t, 'UPDATE', { a: 2 }, { id: null })).toThrow()
    })
  }
  it('quotes count targets and binds the same filters as the grid', () => {
    const db = dialect({ dialect: 'postgresql' })
    const filters = [
      { column: 'title', op: '=', value: "O'Reilly" },
      { column: 'note', op: 'IS NULL', value: '' },
    ]
    const total = db.countRows({ schema: 'public', name: 'a"b' }, filters)
    expect(total.sql).toBe(
      'SELECT COUNT(*) AS total FROM "public"."a""b" WHERE "title" = $1 AND "note" IS NULL',
    )
    expect(total.params).toEqual(["O'Reilly"])
    expect(total.params).toEqual(db.read(t, ['title'], filters, [], 0, 10).params)
  })
  it('supports driver-specific placeholders', () => {
    const db = dialect({ dialect: 'mariadb', parameters: { style: 'format', escapePercent: true } })
    expect(db.write(t, 'INSERT', { 'a%`': '40%' })).toEqual({
      sql: 'INSERT INTO `public`.`items` (`a%%```) VALUES (%s)',
      params: ['40%'],
    })
    expect(
      dialect({ dialect: 'mysql', parameters: { style: 'named' } }).write(t, 'INSERT', { id: 4 })
        .params,
    ).toEqual({ p1: 4 })
  })
})
it('preserves order, null and duplicate columns', () => {
  expect(
    normalize([
      { a: null, b: 1 },
      { b: 2, a: 3 },
    ]).rows,
  ).toEqual([
    [null, 1],
    [3, 2],
  ])
  expect(normalize([[1]], ['a']).columns).toEqual(['a'])
  expect(normalize({ columns: ['x', 'x'], rows: [[1, 2]] }).columns).toEqual(['x', 'x'])
})
it('uses callbacks first and drops late results', async () => {
  const ac = new AbortController()
  const send = transport(
    {
      dialect: 'mysql',
      endpoint: '/unused',
      queryFn: async () => {
        ac.abort()
        return []
      },
    },
    ac.signal,
  )
  await expect(send({ type: 'query', sql: 'SELECT 1' })).rejects.toMatchObject({
    name: 'AbortError',
  })
})
it('passes transaction and command arguments unchanged', async () => {
  const query = { sql: 'INSERT INTO t VALUES (?)', params: [2] }
  const send = transport(
    { dialect: 'mysql', transactionFn: async (q) => q },
    new AbortController().signal,
  )
  expect(await send({ type: 'transaction', queries: [query] })).toEqual([query])
  expect(commands.hash).toContain('HSCAN')
  expect(commands.stream).toContain('XRANGE')
})
it('builds versioned HTTP requests and reports errors', async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(Response.json({ ok: false, error: { message: 'unavailable' } }))
  vi.stubGlobal('fetch', fetch)
  try {
    const send = transport(
      { dialect: 'redis', endpoint: '/db', databaseId: 'a' },
      new AbortController().signal,
    )
    await expect(send({ type: 'command', args: ['PING'] })).rejects.toThrow('unavailable')
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      version: 1,
      databaseId: 'a',
      type: 'command',
      args: ['PING'],
    })
  } finally {
    vi.unstubAllGlobals()
  }
})
it('writes text cells into an XLSX archive', async () => {
  const blob = await xlsx(['name'], [[['a&b']]], new AbortController().signal)
  expect(
    strFromU8(unzipSync(new Uint8Array(await blob.arrayBuffer()))['xl/worksheets/sheet1.xml']),
  ).toContain('a&amp;b')
})

describe('schema changes', () => {
  const pg = schemaDialect({ dialect: 'postgresql' })
  const mysql = schemaDialect({ dialect: 'mysql' })
  const id = { name: 'id', primary: true, nullable: false, type: 'INTEGER', defaultValue: '' }
  it('quotes identifiers and literal defaults and builds a single composite key', () => {
    expect(
      pg.columns({ schema: 'my"space', name: 'order' }, [
        id,
        { ...id, name: 'item"', type: 'BIGINT', defaultValue: '9007199254740993' },
        {
          ...id,
          name: 'title',
          primary: false,
          nullable: true,
          type: 'TEXT',
          defaultValue: "O'Brien",
        },
      ]),
    ).toBe(`CREATE TABLE "my""space"."order" (
  "id" INTEGER NOT NULL,
  "item""" BIGINT NOT NULL DEFAULT 9007199254740993,
  "title" TEXT NULL DEFAULT 'O''Brien',
  PRIMARY KEY ("id", "item""")
)`)
    expect(mysql.columns({ schema: '', name: 'a`b' }, [id])).toContain('CREATE TABLE `a``b`')
    expect(mysql.columns(t, [id], { names: [], hasKey: false })).toContain('ADD PRIMARY KEY (`id`)')
  })
  it('rejects invalid names, duplicate columns, unsupported types and unsafe defaults', () => {
    for (const change of [
      { name: ' ' },
      { name: 'a\0b' },
      { name: 'é'.repeat(32) },
      { type: 'DATETIME' },
      { type: 'INTEGER, other INTEGER' },
      { defaultValue: '2147483648' },
      { defaultValue: '0, other INTEGER' },
      { nullable: true },
      { type: 'BOOLEAN', defaultValue: '1' },
      { type: 'DATE', defaultValue: '2025-02-29' },
      { type: 'TEXT', defaultValue: "a\\'b" },
    ])
      expect(() => pg.columns(t, [{ ...id, ...change }])).toThrow()
    expect(() => pg.columns(t, [])).toThrow()
    expect(() => mysql.columns(t, [id, { ...id, name: 'ID' }])).toThrow()
    expect(() => mysql.columns(t, [{ ...id, type: 'TEXT' }])).toThrow()
    expect(() => mysql.columns(t, [{ ...id, type: 'UUID' }])).toThrow()
    expect(() => mysql.columns(t, [id], { names: ['n'], hasKey: true })).toThrow()
    expect(() => pg.rename(t, ['x', 'y'], 'x', 'y')).toThrow()
  })
  it('validates view projections and chooses the replacement syntax', () => {
    const source = { ...t, name: 'source' }
    expect(() => pg.view(t, source, [])).toThrow()
    expect(() => pg.view(t, t, ['id'])).toThrow()
    const filters = [
      { column: 'id', operator: '=', value: "O'Brien" },
      { column: 'x', operator: 'IS NULL', value: '' },
    ]
    expect(pg.view(t, source, ['id'], filters)).toContain(`WHERE "id" = 'O''Brien' AND "x" IS NULL`)
    expect(mysql.view(t, source, ['id'], filters)).toContain('SQL SECURITY INVOKER')
    expect(() =>
      mysql.view(t, source, ['id'], [{ column: 'x', operator: 'OR', value: '1' }]),
    ).toThrow()
    expect(pg.replaceView(t, 'SELECT 1', 'OWNER')).toContain('CREATE OR REPLACE VIEW')
    for (const dialect of ['mysql', 'mariadb'] as const) {
      const db = schemaDialect({ dialect })
      expect(db.definition(t).params).toEqual([t.schema, t.name])
      for (const mode of ['INVOKER', 'DEFINER']) {
        const sql = db.replaceView(t, 'SELECT 1', mode)
        const verb = dialect === 'mysql' ? 'CREATE OR REPLACE' : 'ALTER'
        expect(sql).toContain(`${verb} SQL SECURITY ${mode} VIEW`)
        expect(sql).not.toContain('DROP')
      }
    }
    expect(() => pg.replaceView(t, 'SELECT 1; DROP VIEW x', 'OWNER')).toThrow()
    expect(() => pg.replaceView(t, 'SELECT 1', 'security_invoker=true')).toThrow()
  })
})

describe('localization', () => {
  it('uses locale categories and numbers, then other or English grammar', () => {
    const { count } = localize({
      locale: 'ru',
      labels: {
        selected: { one: 'one {count}', few: 'few {count}', other: 'other {count}' },
        exportRows: { few: 'few {count}' },
        keys: 'total {count}',
      },
    })
    expect(count('selected', 21)).toBe('one 21')
    expect(count('selected', 22)).toBe('few 22')
    expect(count('selected', 25)).toBe('other 25')
    expect(count('keys', 12345)).toBe('total 12\u00a0345')
    expect(count('exportRows', 1)).toBe('Export 1 row')
    expect(count('exportRows', 21)).toBe('Export 21 rows')
    expect(localize({ locale: 'fr' }).count('exportRows', 0)).toBe('Export 0 rows')
  })
  it('falls back for malformed and unsupported locales and missing labels', () => {
    for (const locale of ['bad_tag', 'xx-XX', undefined]) {
      const { l, number, locale: lang } = localize({ locale, labels: { browse: 'Explore' } })
      expect(lang).toBe('en')
      expect(number(1234)).toBe('1,234')
      expect(l.browse).toBe('Explore')
      expect(l.refresh).toBe('Refresh')
    }
  })
  it('interpolates values once as literal text', () => {
    expect(format('{field} {field} {unknown}', { field: '$&{field}' })).toBe(
      '$&{field} $&{field} {unknown}',
    )
  })
  it('uses overrides for SQL and transport errors', async () => {
    const config = {
      dialect: 'mysql',
      labels: { noValues: 'Empty edit', missingQuery: 'No adapter' },
    } as const
    expect(() => dialect(config).write(t, 'INSERT', {})).toThrow('Empty edit')
    const send = transport(config, new AbortController().signal)
    await expect(send({ type: 'query', sql: 'SELECT 1' })).rejects.toThrow('No adapter')
  })
})

describe('export limits and failures', () => {
  it('counts escaped worksheet bytes and stops before requesting another batch', async () => {
    let extra = false
    function* batches() {
      yield Array.from({ length: 60 }, () => ['&'.repeat(30000)])
      extra = true
    }
    await expect(xlsx(['note'], batches(), new AbortController().signal)).rejects.toThrow('8 MiB')
    expect(extra).toBe(false)
  })

  it('stops a failed write without reading ahead or closing a partial file', async () => {
    let extra = false
    async function* batches() {
      yield [['first']]
      extra = true
    }
    const close = vi.fn()
    let writes = 0
    const sink = new WritableStream<Uint8Array>({
      write() {
        if (++writes === 2) throw Error('Destination full')
      },
      close,
    })
    await expect(
      streamExport(
        'JSON',
        ['note'],
        batches(),
        new AbortController().signal,
        'Limit',
        async () => sink,
      ),
    ).rejects.toThrow('Destination full')
    expect(writes).toBe(2)
    expect(close).not.toHaveBeenCalled()
    expect(extra).toBe(false)
    expect(sink.locked).toBe(false)
  })

  it('caps the fallback by UTF-8 bytes before publishing a download', async () => {
    vi.stubGlobal('window', {})
    let requests = 0
    async function* batches() {
      for (let i = 0; i < 10; i++) {
        requests++
        yield [['é'.repeat(1024 * 1024)]]
      }
    }
    try {
      await expect(
        streamExport('JSON', ['note'], batches(), new AbortController().signal, 'Limit'),
      ).rejects.toThrow('Limit')
      expect(requests).toBe(8)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('field editor data', () => {
  it('keeps catalog choices and references separate from identifiers and search terms', () => {
    const field = fieldFromColumn([
      'owner',
      'enum',
      'YES',
      null,
      0,
      "enum('Owner''s','A,B','')",
      0,
      null,
      '["s","t\\"x","i\\"d"]',
    ])
    expect(field.choices).toEqual(["Owner's", 'A,B', ''])
    if (!field.reference) throw Error()
    const related = dialect({ dialect: 'postgresql' }).related(field.reference, "O'Brien")
    expect(related.sql).toBe('SELECT * FROM "s"."t""x" WHERE "i""d" = $1 LIMIT 1')
    expect(related.params).toEqual(["O'Brien"])
    for (const dialectName of ['mysql', 'mariadb'] as const) {
      const query = dialect({ dialect: dialectName }).related(
        { ...field.reference, key: 'team`id' },
        0,
      )
      expect(query.sql).toContain('WHERE `team``id` = ? LIMIT 1')
      expect(query.params).toEqual([0])
    }
    const lookup = dialect({ dialect: 'postgresql' }).lookup(
      field.reference,
      'na"me',
      "O'Brien",
      20,
    )
    expect(lookup.sql).toContain('"s"."t""x"')
    expect(lookup.sql).toContain('"na""me"')
    expect(lookup.sql).not.toContain("O'Brien")
    expect(lookup.params).toEqual(["O'Brien", "O'Brien"])
  })
  it('escapes array values and keeps null distinct from the string NULL', () => {
    expect(arrayParameter(['NULL', null, 'a,b', 'a"b', ''])).toBe('{"NULL",NULL,"a,b","a\\"b",""}')
    for (const items of [[], ['NULL', null, 'a,b', 'a"b', '', 'c\\', 'line\nbreak']])
      expect(arrayItems(arrayParameter(items))).toEqual(items)
    for (const literal of ['{a,b}', '["a"]', '{{"a"},{"b"}}', 'text'])
      expect(arrayItems(literal)).toBeUndefined()
  })
  it('preserves JSON tokens through formatting', () => {
    const text = '{"big":9007199254740993,"key":["{,}",1.00001,true],"key":null}'
    expect(prettyJson(text).replace(/\s/g, '')).toBe(text)
    expect(() => prettyJson('{')).toThrow()
  })
})

for (const engine of ['postgresql', 'mysql', 'mariadb'] as const) {
  it('binds filter values and validates operators for ' + engine, () => {
    const db = dialect({ dialect: engine })
    const filters = [
      { column: 'a', op: 'IN', value: "x, O'Brien" },
      { column: 'b', op: 'IS NULL', value: 'ignored' },
      { column: 'c', op: 'ILIKE', value: '%text%' },
      { column: 'd', op: 'IS NOT EMPTY', value: '' },
    ]
    const query = db.countRows(t, filters)
    expect(query.params).toEqual(['x', "O'Brien", '%text%', ''])
    expect(query.sql).toContain(
      engine === 'postgresql'
        ? '"a" IN ($1, $2) AND "b" IS NULL AND "c" ILIKE $3 AND "d" <> $4'
        : '`a` IN (?, ?) AND `b` IS NULL AND LOWER(`c`) LIKE LOWER(?) AND `d` <> ?',
    )
    expect(() => db.countRows(t, [{ column: 'a', op: 'toString', value: '' }])).toThrow()
  })
}

it('joins the same bound conditions for counts and pages with SQL precedence', () => {
  const db = dialect({ dialect: 'postgresql' })
  const filters = [
    { column: 'a', op: '=', value: '1', join: 'OR' as const },
    { column: 'b', op: 'IN', value: '2,3', join: 'OR' as const },
    { column: 'c', op: 'IS NULL', value: '' },
  ]
  for (const statement of [db.countRows(t, filters), db.read(t, ['a'], filters, [], 0, 10)]) {
    expect(statement.sql).toContain(' WHERE "a" = $1 OR "b" IN ($2, $3) AND "c" IS NULL')
    expect(statement.params).toEqual(['1', '2', '3'])
  }
})

it('binds enum labels intact in IN filters', () => {
  const values = ['one, two', "O'Brien", '', ' padded ']
  const db = dialect({ dialect: 'postgresql' })
  const query = db.countRows(t, [{ column: 'status', op: 'IN', value: values }])
  expect(query.sql).toContain('"status" IN ($1, $2, $3, $4)')
  expect(query.params).toEqual(values)
})

it('stages multiple cells and drops only reverted fields', async () => {
  const { Drafts } = await import('../src/features/drafts')
  const drafts = new Drafts()
  drafts.stage(1, 'label', null, '')
  drafts.stage(1, 'quantity', 3, null)
  expect(Object.fromEntries(drafts.rows.get(1) ?? [])).toEqual({ label: '', quantity: null })
  drafts.stage(1, 'quantity', 3, '3')
  expect(Object.fromEntries(drafts.rows.get(1) ?? [])).toEqual({ label: '' })
  drafts.stage(1, 'label', null, null)
  expect(drafts.rows.size).toBe(0)
})

it('quotes ordered index identifiers and rejects stale or duplicate columns', () => {
  const t = { schema: 'public', name: 'order' }
  const names = ['a"b', 'c`d']
  const pg = schemaDialect({ dialect: 'postgresql' })
  expect(pg.createIndex(t, 'x"', names, names)).toBe(
    'CREATE INDEX "x""" ON "public"."order" ("a""b", "c`d")',
  )
  for (const dialect of ['mysql', 'mariadb'] as const) {
    expect(schemaDialect({ dialect }).createIndex(t, 'x`', names, names)).toBe(
      'CREATE INDEX `x``` ON `public`.`order` (`a"b`, `c``d`)',
    )
  }
  for (const columns of [[], ['missing'], [...names, ...names]])
    expect(() => pg.createIndex(t, 'idx', names, columns)).toThrow()
})

it('builds ordered constraints across SQL dialects and rejects unsupported drafts', () => {
  const t = { schema: 'public', name: 'order' }
  const columns = ['b', 'a']
  const existing = { names: columns, hasKey: false }
  const primary = { kind: 'PRIMARY KEY', columns } as const
  const fk = {
    kind: 'FOREIGN KEY' as const,
    columns,
    reference: { schema: 'other', name: 'parent' },
    available: ['x', 'y'],
    remote: ['y', 'x'],
  }
  const check = { kind: 'CHECK', column: 'a', operator: '>=', value: '-2.5' } as const
  for (const dialect of ['postgresql', 'mysql', 'mariadb'] as const) {
    const db = schemaDialect({ dialect })
    const quote = (s: string) => (dialect === 'postgresql' ? s : s.replaceAll('"', '`'))
    const prefix = 'ALTER TABLE "public"."order" ADD '
    expect(db.constraint(t, existing, primary)).toBe(quote(prefix + 'PRIMARY KEY ("b", "a")'))
    expect(db.constraint(t, existing, fk)).toBe(
      quote(prefix + 'FOREIGN KEY ("b", "a") REFERENCES "other"."parent" ("y", "x")'),
    )
    expect(db.constraint(t, existing, check)).toBe(quote(prefix + 'CHECK ("a" >= -2.5)'))
    expect(() => db.constraint(t, { ...existing, hasKey: true }, primary)).toThrow()
    expect(() => db.constraint(t, existing, { ...fk, remote: ['x'] })).toThrow()
    expect(() => db.constraint(t, existing, { ...fk, remote: ['x', 'z'] })).toThrow()
    expect(() => db.constraint(t, existing, { ...check, value: '1); DROP TABLE t' })).toThrow()
    expect(() => db.constraint(t, existing, { ...check, operator: 'OR' })).toThrow()
  }
  for (const dialect of ['redis', 'valkey'] as const)
    expect(() => schemaDialect({ dialect }).constraint(t, existing, primary)).toThrow(/Unsupported/)
})

it('quotes table renames and restricts generated expressions', () => {
  const t = { schema: 'shop', name: 'order' }
  const existing = { names: ['qty'], hasKey: false }
  const field = {
    name: 'total',
    type: 'INTEGER',
    nullable: true,
    primary: false,
    defaultValue: '',
    generated: 'qty*2',
  }
  for (const dialect of ['mysql', 'mariadb'] as const) {
    const db = schemaDialect({ dialect })
    expect(db.renameTable(t, 'a`b')).toBe('RENAME TABLE `shop`.`order` TO `shop`.`a``b`')
    expect(db.columns(t, [field], existing)).toContain('GENERATED ALWAYS AS (`qty` * 2) VIRTUAL')
  }
  const pg = schemaDialect({ dialect: 'postgresql' })
  expect(pg.renameTable(t, 'a"b')).toBe('ALTER TABLE "shop"."order" RENAME TO "a""b"')
  for (const generated of [
    'qty--2',
    'qty/*1*/2',
    'qty; DROP TABLE t',
    'qty + unknown',
    'total',
    'random()',
    'qty *',
    'qty + 2 OR true',
  ])
    expect(() => pg.columns(t, [{ ...field, generated }], existing)).toThrow()
  for (const patch of [{ primary: true }, { defaultValue: '1' }, { nullable: false }])
    expect(() => pg.columns(t, [{ ...field, ...patch }], existing)).toThrow()
  for (const dialect of ['redis', 'valkey'] as const) {
    const db = schemaDialect({ dialect })
    expect(() => db.renameTable(t, 'new')).toThrow(/Unsupported/)
    expect(() => db.columns(t, [field], existing)).toThrow(/Unsupported/)
  }
})

it('limits destructive SQL to one quoted base table', () => {
  for (const dialect of ['postgresql', 'mysql', 'mariadb'] as const) {
    const db = schemaDialect({ dialect })
    const pg = dialect === 'postgresql'
    const t = { schema: 'a"b', name: 'c`d' }
    const target = pg ? '"a""b"."c`d"' : '`a"b`.`c``d`'
    expect(db.destructive('dropTable', t)).toBe('DROP TABLE ' + target)
    expect(db.destructive('truncateTable', t)).toBe(
      (pg ? 'TRUNCATE TABLE ONLY ' : 'TRUNCATE TABLE ') + target,
    )
  }
})

it('names the table in every MySQL-family metadata source', () => {
  const target = { schema: 'work', name: 'items' }
  for (const engine of ['mysql', 'mariadb'] as const) {
    const db = dialect({ dialect: engine })
    const columns = db.columns(target)
    expect(columns.sql).not.toMatch(/table_name=\w+\.table_name/)
    expect(columns.params).toEqual(Array(4).fill(['work', 'items']).flat())
    const constraints = mysqlQuery(db, target, 'constraints', 5, 0, engine === 'mariadb')
    expect(constraints.sql.match(/\?/g)).toHaveLength((constraints.params as unknown[]).length)
    expect(constraints.sql).not.toMatch(/table_name=\w+\.table_name/)
  }
})

it('includes index storage only in requested catalog pages', () => {
  for (const engine of ['mysql', 'mariadb', 'postgresql'] as const) {
    const db = dialect({ dialect: engine })
    expect(db.tables(0).sql).not.toContain('disk_bytes')
    expect(db.tables(0, 250, diskProjection(engine)).sql).toContain(
      engine === 'postgresql' ? 'pg_total_relation_size' : 'data_length + index_length',
    )
  }
})

it('loads rows once and keeps the most recently used entries within the limit', async () => {
  const cache = new Map<string, unknown[][]>()
  const load = vi.fn(async (key: string) => (key === 'empty' ? [] : [[key]]))
  for (const key of ['a', 'b', 'a', 'c', 'empty', 'empty'])
    expect(await cached(cache, key, load, 2)).toEqual(key === 'empty' ? [] : [[key]])
  expect(load.mock.calls.flat()).toEqual(['a', 'b', 'c', 'empty', 'empty'])
  expect([...cache.keys()]).toEqual(['a', 'c'])
})

describe('catalog', () => {
  const row = (name: string) => ['main', name, 'BASE TABLE']
  /** Opens a MariaDB catalog in pages of two, answered by the given function. */
  function open(answer: (offset: number, sql: string) => unknown, state = new Session()) {
    const controller = new AbortController()
    const config = {
      dialect: 'mariadb' as const,
      batchSizes: { tables: 2 },
      queryFn: async (sql: string) =>
        answer(Number(/OFFSET (\d+)/.exec(sql)?.[1]), sql) as unknown[][],
    }
    const fail = vi.fn()
    const { signal } = controller
    const context = { state, signal, config, fail, send: transport(config, signal) }
    const catalog = openCatalog(context as unknown as Context, dialect(config), 2)
    return { catalog, fail, state, controller }
  }

  it('lists a table once when pages shift and keeps its object', async () => {
    const pages: Record<number, unknown[][]> = { 0: [row('a'), row('b')], 2: [row('b'), row('c')] }
    const { catalog } = open((offset) => pages[offset] ?? [])
    await catalog.ready
    const [, b] = catalog.tables
    expect(await catalog.whole()).toBe(true)
    expect(catalog.tables.map((table) => table.name)).toEqual(['a', 'b', 'c'])
    expect(catalog.tables[1]).toBe(b)
  })

  it('expects missing tables only from the listed database', async () => {
    let release = (_: unknown[][]) => {}
    const rest = new Promise<unknown[][]>((resolve) => {
      release = resolve
    })
    const { catalog } = open((offset) => (offset ? rest : [row('a'), row('b')]))
    await catalog.ready
    expect(catalog.has({ schema: 'main', name: 'z' })).toBe(true)
    // Opening by name would show the table of the same name in the current database.
    expect(catalog.has({ schema: 'other', name: 'a' })).toBe(false)
    release([])
    await catalog.whole()
    expect(catalog.has({ schema: 'main', name: 'z' })).toBe(false)
  })

  it('reports a late failure once, keeps the tables and starts again on demand', async () => {
    let broken = true
    const { catalog, fail, state } = open((offset) => {
      if (offset && broken) throw Error('Fixture failed')
      return offset ? [] : [row('a'), row('b')]
    })
    await catalog.ready
    expect(await catalog.whole()).toBe(false)
    expect(catalog.status).toBe('failed')
    expect(catalog.tables).toHaveLength(2)
    expect(fail).toHaveBeenCalledTimes(1)
    broken = false
    expect(await catalog.whole()).toBe(true)
    expect(catalog.status).toBe('complete')
    expect(state.listing?.status).toBe('complete')
  })

  it('rejects the first page without a second report', async () => {
    const { catalog, fail } = open(() => {
      throw Error('Fixture failed')
    })
    await expect(catalog.ready).rejects.toThrow('Fixture failed')
    expect(fail).not.toHaveBeenCalled()
  })

  it('stays silent and uncached once forgotten', async () => {
    const { catalog, fail, state, controller } = open((offset) =>
      offset ? new Promise((resolve) => setTimeout(resolve, 5, [])) : [row('a'), row('b')],
    )
    await catalog.ready
    state.forget()
    controller.abort()
    expect(await catalog.whole()).toBe(false)
    expect(fail).not.toHaveBeenCalled()
    expect(state.listing).toBeUndefined()
  })

  for (const [leave, requests] of [
    ['keeps listing', [0, 2]],
    ['stops listing once forgotten', [0, 2]],
  ] as const)
    it(`${leave} after the view is left`, async () => {
      const offsets: number[] = []
      let release = (_: unknown[][]) => {}
      const rest = new Promise<unknown[][]>((resolve) => {
        release = resolve
      })
      const answer = (offset: number) => {
        offsets.push(offset)
        return offset ? rest : [row('a'), row('b')]
      }
      const first = open(answer)
      await first.catalog.ready
      // A view that was left no longer waits for the list.
      const waited = first.catalog.whole()
      first.controller.abort()
      if (leave !== 'keeps listing') first.state.forget()
      const second = open(answer, first.state)
      expect(second.catalog.fresh).toBe(leave !== 'keeps listing')
      await second.catalog.ready
      // A short page ends the list.
      release([row('c')])
      expect(await waited).toBe(false)
      if (leave === 'keeps listing') {
        expect(await second.catalog.whole()).toBe(true)
        expect(second.catalog.tables).toBe(first.catalog.tables)
        expect(offsets.slice(0, 2)).toEqual(requests)
      } else {
        expect(first.catalog.tables).toHaveLength(2)
        expect(second.catalog.tables).not.toBe(first.catalog.tables)
      }
      expect(first.fail).not.toHaveBeenCalled()
    })

  it('starts again after a list that failed with no view to report it', async () => {
    let broken = true
    const answer = (offset: number) => {
      if (broken) throw Error('Fixture failed')
      return offset ? [] : [row('a')]
    }
    const first = open(answer)
    first.controller.abort()
    await expect(first.catalog.ready).rejects.toThrow()
    broken = false
    const second = open(answer, first.state)
    await second.catalog.ready
    expect(second.catalog.tables.map((table) => table.name)).toEqual(['a'])
  })

  it('releases the list and the columns when the session is cleared', async () => {
    const { catalog, state } = open(() => [row('a')])
    await catalog.ready
    catalog.columns.set(catalog.tables[0], [['id']])
    state.clear()
    expect(state.listing).toBeUndefined()
    const next = open(() => [row('a')], state)
    expect(next.catalog.columns.size).toBe(0)
  })

  const names = 'field dtype nullable default_value pk native_type automatic enum_values'.split(' ')
  const fields = [...names, 'reference_info', 'owner_schema', 'owner_name']
  const column = ['id', 'int', 'NO', null, 1, 'int', 0, null, null]
  const object = (row: unknown[], keys = fields) =>
    Object.fromEntries(
      fields.map((key, i) => [key, row[i]]).filter(([key]) => keys.includes(key as string)),
    )
  const owned = [...column, 'main', 'a']
  const five = [...fields.slice(0, 5), 'owner_schema', 'owner_name']
  for (const [shape, answer, used] of [
    ['positional rows', [owned], true],
    ['object rows', [object(owned)], true],
    ['only the original fields and the owner', [object(owned, five)], true],
    ['structured rows', { columns: fields, rows: [owned] }, true],
    ['another table', [[...column, 'main', 'b']], false],
    ['the same name in another schema', [[...column, 'other', 'a']], false],
    ['mixed owners', [owned, [...column, 'main', 'b']], false],
    ['no owner', [column], false],
    ['object rows without an owner', [object(column)], false],
    ['catalog rows', [{ ns: 'main', entity: 'a', kind: 'BASE TABLE' }], false],
    ['no rows', [], false],
    ['nothing', undefined, false],
    ['null rows', [null], false],
  ] as const)
    it(`${used ? 'uses' : 'ignores'} early columns answered with ${shape}`, async () => {
      const db = dialect({ dialect: 'mariadb' })
      const first = { schema: 'main', name: 'a' }
      const read = earlyColumns(async () => answer as never, db, 250)
      const load = vi.fn(async () => [['read again']])
      const rows = await read(first, first, load)
      expect(load).toHaveBeenCalledTimes(used ? 0 : 1)
      if (used) expect(rows[0].slice(0, 5)).toEqual(column.slice(0, 5))
      else expect(rows).toEqual([['read again']])
    })

  it('continues a full early page and ignores an early statement that cannot be built', async () => {
    const first = { schema: 'main', name: 'a' }
    const load = vi.fn(async (_table: unknown, rows: unknown[][] = []) => [...rows, ['next']])
    const db = dialect({ dialect: 'mariadb' })
    const read = earlyColumns(async () => [column], db, 1, first)
    expect(await read(first, first, load)).toEqual([column, ['next']])
    const custom = dialect({ dialect: 'mariadb', parameters: { style: 'custom' } })
    const broken = earlyColumns(async () => [column], custom, 1, first)
    expect(await broken(first, first, load)).toEqual([['next']])
  })

  for (const [style, expected] of [
    ['qmark', '?'],
    ['format', '%s'],
    ['numbered', '$1'],
    ['named', ':p1'],
  ] as const)
    it(`binds the table lookup with ${style} parameters`, () => {
      const db = dialect({
        dialect: 'postgresql',
        parameters: { style, escapePercent: style === 'format' },
      })
      const table = { schema: 'Sales "x"', name: "o'%" }
      const { sql, params } = db.tables(0, 1, '', table)
      expect(sql).toContain(`table_schema=${expected}`)
      expect(sql).toContain(style === 'format' ? "'pg_toast%%'" : "'pg_toast%'")
      expect(sql).not.toContain("o'")
      expect(Object.values(params ?? {})).toEqual([table.schema, table.name])
      // Statements without values are sent as they are.
      expect(db.columns().sql).toContain("'pg_toast%'")
      expect(Object.values(db.columns().params ?? {})).toEqual([])
    })
})

describe('console text', () => {
  for (const sql of [
    'SELECT 1',
    '  select * from users where id = 1 for update;',
    '-- note\nSELECT 1',
    '# note\n/* and\n another */ (SELECT 1) UNION (SELECT 2)',
    'SHOW TABLES; DESCRIBE users; DESC users; EXPLAIN SELECT 1',
    'VALUES (1); TABLE users;;',
    'INSERT INTO users (name) VALUES (1)',
    'update users set a = 1; DELETE FROM users',
    'EXPLAIN DELETE FROM users',
    'SELECT 1; -- done',
    '-- note\r\nSELECT 1',
    '',
  ])
    it(`keeps the schema for ${JSON.stringify(sql)}`, () => {
      expect(keepsSchema(sql)).toBe(true)
    })

  for (const sql of [
    'CREATE TABLE t (id int)',
    'alter table t add c int',
    'DROP VIEW v',
    'TRUNCATE t',
    'RENAME TABLE a TO b',
    'SELECT 1; DROP TABLE t',
    "SELECT '--'; DROP TABLE t",
    "SELECT ';'",
    'SELECT $$;$$',
    '-- a\nDROP TABLE t',
    '/* SELECT */ DROP TABLE t',
    '/* /* */ SELECT 1 */ DROP TABLE t',
    '/* open',
    '/*! CREATE TABLE t (id int) */',
    'SELECT 1 /*M!100100 INTO t */',
    'SELECT * INTO copy FROM t',
    // PostgreSQL before 15 reads a number and a keyword here.
    'SELECT 1INTO copy',
    "SELECT ';insert', 1 INTO copy",
    "SELECT ';-- ', 1 INTO copy",
    '-- first; update later\nDROP TABLE t',
    '# first; show later\nDROP TABLE t',
    // Only PostgreSQL ends the comment at a lone carriage return.
    '-- a\rSELECT 1\nDROP TABLE t',
    '-- a\rDROP TABLE t\nSELECT 1',
    'EXPLAIN ANALYZE CREATE TABLE t AS SELECT 1',
    'EXPLAIN (ANALYSE) SELECT 1',
    'INSERT INTO t VALUES (1); CREATE TABLE u (id int)',
    'WITH a AS (SELECT 1) SELECT * FROM a',
    'CALL migrate()',
    'DO $$ BEGIN END $$',
    'SET search_path = other',
    'USE other',
    'updated',
    'selection',
  ])
    it(`may change the schema with ${JSON.stringify(sql)}`, () => {
      expect(keepsSchema(sql)).toBe(false)
    })
})

describe('column preload', () => {
  const targets = Array.from({ length: 25 }, (_, i) => ({ schema: 's', name: `t${i}` }))
  const row = (name: string, position: number, total: number, flag: unknown = 0) => [
    ...[`c${position}`, 'int', 'NO', null, flag, 'int', flag, null, null],
    ...['s', name, position, total],
  ]

  it('numbers the parameters of every table for each placeholder style', () => {
    for (const [engine, each] of [
      ['mariadb', 8],
      ['mysql', 8],
      ['postgresql', 2],
    ] as const)
      for (const style of ['qmark', 'numbered', 'named', 'format', 'custom'] as const) {
        const { sql, params } = preloadStatement(
          dialect({
            dialect: engine,
            parameters: { style, escapePercent: true, placeholder: (i) => `{${i}}` },
          }),
          targets,
        )
        const values = Object.values(params ?? [])
        expect(values).toHaveLength(25 * each)
        const found = sql.match(/\?|\$\d+|:p\d+|(?<!%)%s|\{\d+\}/g) ?? []
        expect(found).toHaveLength(values.length)
        if (style !== 'qmark' && style !== 'format')
          expect(found.map((mark) => Number(mark.replace(/\D/g, '')))).toEqual(
            values.map((_, i) => i + 1),
          )
        expect(sql).toMatch(/^SELECT /)
        expect(sql.split(' UNION ALL ')).toHaveLength(25)
        expect(sql.match(/ LIMIT 250 OFFSET 0\)/g)).toHaveLength(25)
        if (engine !== 'postgresql') expect(sql).toContain("'%%auto_increment%%'")
      }
  })

  it('splits the answer by table, in column order, and leaves out incomplete tables', () => {
    const group = targets.slice(0, 4)
    const rows = [
      row('t0', 2, 2),
      // Cut short by the host, and a full page.
      row('t1', 1, 2),
      row('t2', 1, 3),
      row('t2', 2, 3),
      row('t2', 3, 3),
      row('t0', 1, 2, '1'),
    ]
    const found = preloadedColumns(rows, group, 3)
    expect([...found.keys()]).toEqual([group[0]])
    expect(found.get(group[0])).toEqual([
      ['c1', 'int', 'NO', null, 1, 'int', 1, null, null],
      ['c2', 'int', 'NO', null, 0, 'int', 0, null, null],
    ])
    expect(preloadedColumns([], group, 3).size).toBe(0)
    for (const odd of [[row('other', 1, 1)], [row('t0', 1, 1).slice(0, 9)]])
      expect(() => preloadedColumns(odd, group, 3)).toThrow()
  })

  it('keeps preloaded columns without pushing out opened ones', async () => {
    const rows = [[1]]
    const cache = new Map(Array.from({ length: 199 }, (_, i) => [`opened ${i}`, rows]))
    keepPreloaded(
      cache,
      new Map([
        ['opened 0', [[2]]],
        ['first', rows],
        ['second', rows],
      ]),
    )
    expect(cache.size).toBe(200)
    expect(cache.get('opened 0')).toBe(rows)
    expect(cache.has('second')).toBe(false)
    // The preloaded entry is the first to go.
    await cached(cache, 'next', async () => rows)
    expect(cache.has('first')).toBe(false)
    expect(cache.has('opened 0')).toBe(true)
  })
})

describe('stored catalog', () => {
  const rows = [['id', 'int', 'NO', null, 1]]
  const stored = {
    version: 1,
    tables: [['public', 'items', 'BASE TABLE']],
    columns: [{ schema: 'public', name: 'items', rows }],
  }
  it('copies only what it knows', () => {
    const parsed = parseSnapshot({ ...stored, extra: 'rows' })
    expect(parsed).toEqual({ ...stored, last: undefined })
    expect(parsed?.columns[0].rows[0]).not.toBe(rows[0])
  })
  it('keeps column metadata plain', () => {
    expect(plainColumns([['id', 'int', 'NO', undefined, 1n, 'int', false, ['a'], null]])).toEqual([
      ['id', 'int', 'NO', null, 1, 'int', 0, ['a'], null],
    ])
    // Text protocols return the flags as strings.
    expect(plainColumns([['id', 'int', 'NO', null, '1']])).toEqual([['id', 'int', 'NO', null, 1]])
  })
  for (const value of [{}, Number.NaN, () => {}, 'x'.repeat(65537), [1]])
    it(`rejects a column value of type ${typeof value}`, () => {
      expect(plainColumns([['id', value, 'NO', null, 1]])).toBeUndefined()
    })
  it('finds selected rows again unless several could be meant', () => {
    const picked = { columns: ['id', 'name'], rows: [[2n, 'b']] }
    const rows = [
      [1n, 'b', 'x'],
      [2n, 'b', 'y'],
    ]
    expect([...reselect(['id', 'name', 'more'], rows, picked)]).toEqual([1])
    expect([...reselect(['key', 'name', 'more'], rows, picked)]).toEqual([])
  })
  it('never stores more tables than it accepts', () => {
    const tables = Array.from({ length: 26 }, (_, i) => ({
      schema: 'public',
      name: `t${i}`,
      view: false,
      base: true,
    }))
    const snapshot = takeSnapshot(tables, tables, new Map(tables.map((t) => [t, rows])))
    expect(snapshot.columns).toHaveLength(25)
    expect(parseSnapshot(JSON.parse(JSON.stringify(snapshot)))).toEqual(snapshot)
  })
  it('rejects a snapshot whose properties throw', () => {
    const hostile = {
      get version(): number {
        throw Error('no')
      },
    }
    expect(parseSnapshot(hostile)).toBeUndefined()
  })
})

describe('column changes', () => {
  const t = { schema: 'public', name: 'items' }
  const keep = { type: '', nullable: true, default: 'keep' as const, value: '' }
  const state = (extra: Partial<ColumnState> = {}): ColumnState => ({
    name: 'code',
    type: 'character varying(80)',
    nullable: true,
    fallback: null,
    generated: false,
    identity: false,
    primary: false,
    owners: [],
    revision: '',
    ...extra,
  })
  const pg = columnDialect({ dialect: 'postgresql' })
  const prefix = 'ALTER TABLE "public"."items"\n  ALTER COLUMN "code" '
  const next = ',\n  ALTER COLUMN "code" '

  it('generates only what changed, in one PostgreSQL statement', () => {
    expect(pg.alter(t, state(), keep)).toBe('')
    // Choosing the current type, or dropping a missing default, changes nothing either.
    expect(pg.alter(t, state({ type: 'integer' }), { ...keep, type: 'INTEGER' })).toBe('')
    expect(pg.alter(t, state(), { ...keep, default: 'drop' })).toBe('')
    expect(pg.alter(t, state(), { ...keep, nullable: false })).toBe(prefix + 'SET NOT NULL')
    expect(pg.alter(t, state({ nullable: false }), keep)).toBe(prefix + 'DROP NOT NULL')
    expect(pg.alter(t, state(), { ...keep, default: 'set', value: "O'Brien" })).toBe(
      prefix + "SET DEFAULT 'O''Brien'",
    )
    const old = state({ fallback: "'a'::character varying", collation: 'pg_catalog."C"' })
    expect(pg.alter(t, old, { ...keep, type: 'TEXT' })).toBe(
      prefix + 'TYPE TEXT COLLATE pg_catalog."C"',
    )
    expect(pg.alter(t, old, { type: 'INTEGER', nullable: false, default: 'set', value: '1' })).toBe(
      `${prefix}DROP DEFAULT${next}TYPE INTEGER${next}SET NOT NULL${next}SET DEFAULT 1`,
    )
    expect(pg.alter(t, old, { ...keep, type: 'BOOLEAN', default: 'drop' })).toBe(
      `${prefix}DROP DEFAULT${next}TYPE BOOLEAN`,
    )
  })

  it('validates defaults against the current type', () => {
    const set = (type: string, value: string) =>
      pg.alter(t, state({ type }), { ...keep, default: 'set', value })
    expect(set('numeric(30,4)', '12345678901234.1234')).toContain('12345678901234.1234')
    expect(set('numeric', '-1.000001')).toContain('-1.000001')
    expect(() => set('numeric(4,2)', '100')).toThrow('Invalid default for numeric(4,2).')
    expect(() => set('integer', '1; DROP TABLE items')).toThrow(/Invalid default/)
    expect(() => set('boolean', '')).toThrow(/Invalid default/)
    expect(() => set('text', 'a\\b')).toThrow(/backslashes/)
    for (const type of ['text[]', 'jsonb', 'task_status'])
      expect(() => set(type, 'a')).toThrow(/not supported/)
  })

  it('limits generated, identity and primary key columns', () => {
    expect(() => pg.alter(t, state({ generated: true }), { ...keep, type: 'TEXT' })).toThrow(
      /Generated/,
    )
    const identity = state({ type: 'integer', identity: true, nullable: false, primary: true })
    const locked = { ...keep, nullable: false }
    expect(pg.alter(t, identity, { ...locked, type: 'BIGINT' })).toContain('TYPE BIGINT')
    expect(() => pg.alter(t, identity, { ...locked, type: 'TEXT' })).toThrow(/Identity/)
    expect(() => pg.alter(t, identity, keep)).toThrow(/Identity/)
    expect(() => pg.alter(t, state({ primary: true, nullable: false }), keep)).toThrow(/NOT NULL/)
  })

  it('drops columns without CASCADE and protects shared keys', () => {
    expect(pg.drop(t, state())).toBe('ALTER TABLE "public"."items" DROP COLUMN "code"')
    for (const dialect of ['mysql', 'mariadb'] as const)
      expect(columnDialect({ dialect }).drop(t, state({ name: 'a`b' }))).toBe(
        'ALTER TABLE `public`.`items` DROP COLUMN `a``b`',
      )
    expect(() => pg.drop(t, state({ primary: true }))).toThrow(/Primary key/)
    expect(() => pg.drop(t, state({ owners: [{ name: 'pair', columns: 2 }] }))).toThrow('pair')
    expect(() => columnDialect({ dialect: 'sqlite' as 'mysql' }).drop(t, state())).toThrow(
      /Unsupported/,
    )
  })

  const line =
    "`code` varchar(80) CHARACTER SET latin1 COLLATE latin1_bin NOT NULL DEFAULT 'a, (NULL)' COMMENT 'It''s \\\\ DEFAULT'"
  // The catalog names the row it describes, and says whether SHOW CREATE TABLE quotes names.
  const row = (settings: unknown[], column = 'code', quoted = 1) => [
    ...[t.schema, t.name, column, t.schema, t.name],
    ...settings,
    quoted,
  ]
  async function mysqlColumn(
    dialect: 'mysql' | 'mariadb',
    column: string,
    settings: unknown[] = ['latin1', 'latin1_bin', 'utf8mb4_bin', '', 1, 'utf8mb4'],
  ) {
    const db = columnDialect({ dialect })
    const created = `CREATE TABLE \`items\` (\n  ${column},\n  KEY \`by_code\` (\`code\`(10))\n) ENGINE=InnoDB`
    const state = await db.read(t, 'code', async ({ sql }) =>
      sql.startsWith('SHOW') ? [['items', created]] : [row(settings)],
    )
    return { db, state }
  }

  it.each(['mysql', 'mariadb'] as const)('restates %s columns for MODIFY', async (dialect) => {
    const { db, state } = await mysqlColumn(dialect, line)
    expect(state).toMatchObject({
      type: 'varchar(80)',
      nullable: false,
      fallback: "'a, (NULL)'",
      owners: [{ name: 'by_code', columns: 1 }],
    })
    const unchanged = { ...keep, nullable: false }
    const modify = 'ALTER TABLE `public`.`items` MODIFY COLUMN `code` '
    const collated = 'CHARACTER SET latin1 COLLATE latin1_bin'
    const rest = "COMMENT 'It''s \\\\ DEFAULT'"
    expect(db.alter(t, state, unchanged)).toBe('')
    expect(db.alter(t, state, keep)).toBe(
      `${modify}varchar(80) ${collated} NULL DEFAULT 'a, (NULL)' ${rest}`,
    )
    // Without any default, the server would require a value for a nullable column.
    const optional = { ...state, nullable: true }
    const column = 'ALTER TABLE `public`.`items` ALTER COLUMN `code` '
    expect(db.alter(t, optional, { ...keep, default: 'drop' })).toBe(column + 'SET DEFAULT NULL')
    expect(db.alter(t, state, { ...unchanged, type: 'TEXT', default: 'drop' })).toBe(
      `${modify}text ${collated} NOT NULL ${rest}`,
    )
    expect(db.alter(t, state, { ...unchanged, type: 'BIGINT', default: 'set', value: '5' })).toBe(
      `${modify}bigint NOT NULL DEFAULT 5 ${rest}`,
    )
    expect(db.alter(t, state, { ...unchanged, default: 'drop' })).toBe(column + 'DROP DEFAULT')
    expect(db.alter(t, state, { ...unchanged, default: 'set', value: 'x' })).toBe(
      column + "SET DEFAULT 'x'",
    )
  })

  it('writes CURRENT_TIMESTAMP where each server accepts it', async () => {
    const stamp = '`code` timestamp NULL DEFAULT NULL'
    const settings = [null, null, 'utf8mb4_bin', '', 1, 'utf8mb4']
    const set = { ...keep, default: 'set' as const, value: 'CURRENT_TIMESTAMP' }
    const mysql = await mysqlColumn('mysql', stamp, settings)
    expect(mysql.db.alter(t, mysql.state, set)).toContain(
      'MODIFY COLUMN `code` timestamp NULL DEFAULT CURRENT_TIMESTAMP',
    )
    const maria = await mysqlColumn('mariadb', stamp, settings)
    expect(maria.db.alter(t, maria.state, set)).toContain('SET DEFAULT CURRENT_TIMESTAMP')
  })

  it('refuses a MODIFY that could not restate the column', async () => {
    const settings = ['utf8mb4', 'utf8mb4_bin', 'utf8mb4_bin', '', 1, 'utf8mb4']
    for (const [column, override] of [
      ['`code` int NOT NULL MYSTERY 1', settings],
      [
        "`code` int COMMENT 'a\\\\b'",
        [...settings.slice(0, 3), 'NO_BACKSLASH_ESCAPES', 1, 'utf8mb4'],
      ],
      ["`code` int COMMENT '?'", [...settings.slice(0, 5), 'latin1']],
    ] as [string, unknown[]][]) {
      const { db, state } = await mysqlColumn('mariadb', column, override)
      expect(() => db.alter(t, state, { ...keep, nullable: !state.nullable })).toThrow(/restate/)
    }
    // Such a server would add a default of its own.
    const old = await mysqlColumn('mariadb', '`code` datetime NOT NULL', [
      null,
      null,
      'utf8mb4_bin',
      '',
      0,
      'utf8mb4',
    ])
    expect(() =>
      old.db.alter(t, old.state, { ...keep, nullable: false, type: 'TIMESTAMP' }),
    ).toThrow(/explicit_defaults_for_timestamp/)
    await expect(mysqlColumn('mysql', '"code" int')).rejects.toThrow(/Cannot read/)
  })

  it.each([
    ['utf8mb4', "`code` varchar(8) DEFAULT '?'"],
    ['utf16', "`code` varchar(8) DEFAULT '?'"],
    ['utf16le', "`code` varchar(8) DEFAULT '?'"],
    ['utf32', "`code` varchar(8) DEFAULT '?'"],
    ['gb18030', "`code` varchar(8) DEFAULT '?'"],
    ['utf8mb4', "`code` enum('?','ok') DEFAULT 'ok'"],
    ['utf8mb4', "`code` varchar(8) DEFAULT 'a' CHECK (`code` <> '?')"],
    ['latin1', "`code` varchar(8) DEFAULT concat('?','a')"],
    ['latin1', "`code` varchar(8) DEFAULT 'a' CHECK (`code` <> '?')"],
    [null, "`code` int(11) DEFAULT (length('?'))"],
    [null, "`code` json DEFAULT (json_array(_utf8mb4'?'))"],
  ])('only changes the default where %s may hide characters: %s', async (charset, column) => {
    const collation = charset && `${charset}_bin`
    const settings = [charset, collation, collation, '', 1, 'utf8mb4']
    const { db, state } = await mysqlColumn('mariadb', column, settings)
    for (const change of [
      { ...keep, nullable: false },
      { ...keep, type: 'TEXT' },
    ])
      expect(() => db.alter(t, state, change)).toThrow(/as "\?"/)
    expect(db.alter(t, state, { ...keep, default: 'drop' })).toContain('ALTER COLUMN `code` ')
  })

  it('restates a "?" that cannot stand for another character', async () => {
    for (const [charset, column] of [
      ['latin1', "`code` varchar(8) DEFAULT '?'"],
      ['utf8mb3', "`code` enum('?','ok') DEFAULT '?'"],
      ['utf8mb4', "`code` varchar(8) DEFAULT 'a' COMMENT 'why?'"],
    ]) {
      const settings = [charset, `${charset}_bin`, `${charset}_bin`, '', 1, 'utf8mb4']
      const { db, state } = await mysqlColumn('mariadb', column, settings)
      expect(db.alter(t, state, { ...keep, nullable: false })).toContain('MODIFY COLUMN')
    }
  })

  it('refuses what PostgreSQL would lose without naming it', () => {
    const drop = { ...keep, default: 'drop' as const }
    expect(() => pg.drop(t, state({ last: true }))).toThrow(/only column/)
    const included = [{ name: 'items_pkey', columns: 2, primary: true }]
    expect(() => pg.drop(t, state({ owners: included }))).toThrow(/Primary key/)
    // A default on the table replaces the ones that partitions and child tables have.
    const overridden = state({ fallback: '1', type: 'integer', childDefaults: true })
    expect(() => pg.alter(t, overridden, drop)).toThrow(/child table/)
    expect(() => pg.alter(t, overridden, { ...keep, default: 'set', value: '2' })).toThrow(
      /child table/,
    )
    expect(pg.alter(t, overridden, { ...keep, nullable: false })).toContain('SET NOT NULL')
  })

  it('takes an empty value as an empty string for text', () => {
    const set = { ...keep, default: 'set' as const }
    for (const type of ['text', 'character varying(5)'])
      expect(pg.alter(t, state({ type }), set)).toContain("SET DEFAULT ''")
    expect(() => pg.alter(t, state({ type: 'integer' }), set)).toThrow(/Invalid default/)
  })

  it('reads only the catalog row that names the column exactly', async () => {
    const db = columnDialect({ dialect: 'mariadb' })
    const created = 'CREATE TABLE `items` (\n  `code` varchar(8) DEFAULT NULL\n) ENGINE=InnoDB'
    const read = (rows: unknown[][]) =>
      db.read(t, 'code', async ({ sql }) => (sql.startsWith('SHOW') ? [['items', created]] : rows))
    const own = ['utf8mb4', 'utf8mb4_bin', 'utf8mb4_bin', '', 1, 'utf8mb4']
    const other = ['latin1', 'latin1_bin', 'utf8mb4_bin', '', 1, 'utf8mb4']
    const state = await read([row(other, 'códe'), row(own)])
    expect(state.charset).toBe('')
    for (const rows of [[row(other, 'códe')], [row(own), row(own)], [row(own, 'code', 0)]])
      await expect(read(rows)).rejects.toThrow(/Cannot read/)
  })

  it('takes one word as a default and refuses whatever else follows', async () => {
    const settings = [null, null, 'utf8mb4_bin', '', 1, 'utf8mb4']
    for (const column of [
      '`code` int DEFAULT 1 WITHOUT SYSTEM VERSIONING',
      "`code` int DEFAULT 1 /* `foo`='bar' */",
      "`code` int DEFAULT 1 `foo`='bar'",
    ]) {
      const { db, state } = await mysqlColumn('mariadb', column, settings)
      expect(state.fallback).toBe('1')
      for (const change of [
        { ...keep, nullable: false },
        { ...keep, default: 'drop' as const },
        { ...keep, default: 'set' as const, value: '2' },
      ])
        expect(() => db.alter(t, state, change)).toThrow(/restate/)
    }
    // These SQL modes leave attributes out of SHOW CREATE TABLE.
    for (const mode of ['NO_FIELD_OPTIONS', 'MYSQL323,HIGH_NOT_PRECEDENCE', 'MYSQL40']) {
      const hidden = [null, null, 'utf8mb4_bin', mode, 1, 'utf8mb4']
      const { db, state } = await mysqlColumn('mariadb', '`code` int DEFAULT 1', hidden)
      expect(() => db.alter(t, state, { ...keep, default: 'drop' })).toThrow(/restate/)
    }
  })

  it('keeps ON UPDATE and precision when only the default changes', async () => {
    const settings = [null, null, 'utf8mb4_bin', '', 1, 'utf8mb4']
    const stamp =
      '`code` timestamp(3) NULL DEFAULT current_timestamp(3) ON UPDATE current_timestamp(3)'
    const set = { ...keep, default: 'set' as const, value: 'CURRENT_TIMESTAMP' }
    const maria = await mysqlColumn('mariadb', stamp, settings)
    const modify = 'MODIFY COLUMN `code` timestamp(3) NULL DEFAULT '
    expect(maria.db.alter(t, maria.state, { ...keep, default: 'drop' })).toContain(
      `${modify}NULL ON UPDATE current_timestamp(3)`,
    )
    expect(maria.db.alter(t, maria.state, set)).toContain(`${modify}CURRENT_TIMESTAMP(3) ON`)
    // There, MODIFY would turn a missing default into a zero date, and ALTER COLUMN loses ON UPDATE.
    const required = await mysqlColumn('mariadb', stamp.replace(' NULL', ' NOT NULL'), settings)
    expect(() =>
      required.db.alter(t, required.state, { ...keep, nullable: false, default: 'drop' }),
    ).toThrow(/zero date/)
    const mysql = await mysqlColumn('mysql', stamp, settings)
    expect(mysql.db.alter(t, mysql.state, set)).toContain(`${modify}CURRENT_TIMESTAMP(3) ON`)
    // MySQL accepts no DEFAULT NULL for these types on their own.
    const text = await mysqlColumn('mysql', "`code` text DEFAULT (_utf8mb4'a')", settings)
    expect(text.db.alter(t, text.state, { ...keep, default: 'drop' })).toContain(
      'MODIFY COLUMN `code` text NULL DEFAULT NULL',
    )
  })

  it('refuses to drop a default that such a server would replace', async () => {
    const settings = [null, null, 'utf8mb4_bin', '', 0, 'utf8mb4']
    for (const dialect of ['mysql', 'mariadb'] as const) {
      const column = "`code` timestamp NOT NULL DEFAULT '2000-01-01 00:00:00'"
      const { db, state } = await mysqlColumn(dialect, column, settings)
      expect(() => db.alter(t, state, { ...keep, nullable: false, default: 'drop' })).toThrow(
        /explicit_defaults_for_timestamp/,
      )
    }
  })

  it('reads PostgreSQL columns with bound names', async () => {
    const seen: Statement[] = []
    const state = await pg.read(t, 'co"de', async (statement) => {
      seen.push(statement)
      return statement.sql.includes('AS identity_kind')
        ? [['integer', 1, "nextval('s'::regclass)", '', '', null, 1, 2, 0]]
        : [['items_pkey', 'p', 1]]
    })
    expect(state).toMatchObject({ nullable: false, identity: true, serial: true, primary: true })
    for (const { sql, params } of seen) {
      expect(sql).not.toContain('co"de')
      expect(params).toContain('co"de')
    }
    await expect(pg.read(t, 'gone', async () => [])).rejects.toThrow(/Cannot read/)
  })
})

describe('index and constraint changes', () => {
  const t = { schema: 'public', name: 'order' }
  const dialects = ['postgresql', 'mysql', 'mariadb'] as const
  const quote = (dialect: string, sql: string) =>
    dialect === 'postgresql' ? sql : sql.replaceAll('"', '`')
  const existing = { names: ['a', 'b'], hasKey: false }
  const facts = [
    { name: 'a', nullable: true, generated: false, defaulted: false },
    { name: 'b', nullable: false, generated: false, defaulted: false },
  ]
  const key = {
    kind: 'FOREIGN KEY' as const,
    columns: ['a'],
    reference: { schema: 'other', name: 'parent' },
    available: ['x'],
    remote: ['x'],
    facts,
  }

  it.each(dialects)('writes unique indexes and referential actions for %s', (dialect) => {
    const db = schemaDialect({ dialect })
    expect(db.createIndex(t, 'u', ['a'], ['a'], true)).toBe(
      quote(dialect, 'CREATE UNIQUE INDEX "u" ON "public"."order" ("a")'),
    )
    const added = quote(
      dialect,
      'ALTER TABLE "public"."order" ADD FOREIGN KEY ("a") REFERENCES "other"."parent" ("x")',
    )
    expect(db.constraint(t, existing, { ...key, onDelete: 'NO ACTION' })).toBe(added)
    for (const action of ['RESTRICT', 'CASCADE', 'SET NULL']) {
      expect(db.constraint(t, existing, { ...key, onDelete: action })).toBe(
        `${added} ON DELETE ${action}`,
      )
      expect(db.constraint(t, existing, { ...key, onDelete: action, onUpdate: action })).toBe(
        `${added} ON DELETE ${action} ON UPDATE ${action}`,
      )
    }
    const fallback = () => db.constraint(t, existing, { ...key, onDelete: 'SET DEFAULT' })
    if (dialect === 'postgresql') expect(fallback()).toBe(`${added} ON DELETE SET DEFAULT`)
    else expect(fallback).toThrow(/Unsupported/)
    expect(() => db.constraint(t, existing, { ...key, onDelete: 'DROP' })).toThrow()
  })

  it.each(dialects)('refuses actions the columns cannot take on %s', (dialect) => {
    const db = schemaDialect({ dialect })
    const required = { ...key, columns: ['b'] }
    for (const change of [{ onDelete: 'SET NULL' }, { onUpdate: 'SET NULL' }])
      expect(() => db.constraint(t, existing, { ...required, ...change })).toThrow('NOT NULL')
    if (dialect === 'postgresql')
      expect(() => db.constraint(t, existing, { ...required, onDelete: 'SET DEFAULT' })).toThrow(
        'without a default',
      )
    const generated = { ...key, facts: [{ ...facts[0], generated: true }] }
    for (const change of [
      { onDelete: 'SET NULL' },
      { onUpdate: 'CASCADE' },
      { onUpdate: 'SET NULL' },
    ])
      expect(() => db.constraint(t, existing, { ...generated, ...change })).toThrow('generated')
    expect(db.constraint(t, existing, { ...generated, onDelete: 'CASCADE' })).toContain('CASCADE')
    expect(() =>
      db.constraint(t, existing, { ...key, facts: undefined, onDelete: 'SET NULL' }),
    ).toThrow('Cannot read')
  })

  it.each(dialects)('combines CHECK comparisons for %s', (dialect) => {
    const db = schemaDialect({ dialect })
    const check = {
      kind: 'CHECK' as const,
      column: 'a',
      operator: '>',
      value: '1',
      more: [
        { column: 'b', operator: '=', operand: 'text' as const, value: "x'y" },
        { column: 'a', operator: '<', operand: 'column' as const, value: 'b' },
        { column: 'b', operator: 'IS NULL', value: 'ignored' },
        { column: 'b', operator: '<>', operand: 'text' as const, value: '' },
      ],
      join: 'OR',
    }
    expect(db.constraint(t, existing, check)).toBe(
      quote(
        dialect,
        `ALTER TABLE "public"."order" ADD CHECK ("a" > 1 OR "b" = 'x''y' OR "a" < "b" OR "b" IS NULL OR "b" <> '')`,
      ),
    )
    const bad = [
      { column: 'missing', operator: '=', value: '1' },
      { column: 'a', operator: 'LIKE', value: '1' },
      { column: 'a', operator: '=', value: '1 OR 1=1' },
      { column: 'a', operator: '=', operand: 'column' as const, value: 'now()' },
      { column: 'a', operator: '=', operand: 'text' as const, value: 'a\\' },
      { column: 'a', operator: '=', operand: 'text' as const, value: 'a\n' },
    ]
    for (const part of bad)
      expect(() => db.constraint(t, existing, { ...check, more: [part] })).toThrow()
    expect(() => db.constraint(t, existing, { ...check, join: 'XOR' })).toThrow()
    const emoji = () =>
      db.constraint(t, existing, {
        kind: 'CHECK',
        column: 'a',
        operator: '=',
        operand: 'text',
        value: '👍',
      })
    if (dialect === 'postgresql') expect(emoji()).toContain('👍')
    else expect(emoji).toThrow('multilingual')
  })

  it.each(dialects)('drops each kind by its own clause on %s', (dialect) => {
    const db = constraintDialect({ dialect })
    const object = (kind: TableObject['kind'], name = 'a"`b'): TableObject => ({
      kind,
      name,
      definition: 'd',
    })
    const id = dialect === 'postgresql' ? '"a""`b"' : '`a"``b`'
    const table = quote(dialect, 'ALTER TABLE "public"."order" DROP ')
    const sql = (kind: 'index' | 'constraint', item: TableObject) => db.drop(t, kind, item)
    if (dialect === 'postgresql') {
      expect(sql('index', object('INDEX'))).toBe(`DROP INDEX "public".${id}`)
      for (const kind of ['PRIMARY KEY', 'UNIQUE', 'FOREIGN KEY', 'CHECK', 'EXCLUDE'] as const)
        expect(sql('constraint', object(kind))).toBe(`${table}CONSTRAINT ${id}`)
    } else {
      expect(sql('index', object('INDEX'))).toBe(`${table}INDEX ${id}`)
      expect(sql('constraint', object('UNIQUE'))).toBe(`${table}INDEX ${id}`)
      expect(sql('constraint', object('PRIMARY KEY'))).toBe(`${table}PRIMARY KEY`)
      expect(sql('constraint', object('FOREIGN KEY'))).toBe(`${table}FOREIGN KEY ${id}`)
      expect(sql('constraint', object('CHECK'))).toBe(
        `${table}${dialect === 'mysql' ? 'CHECK' : 'CONSTRAINT'} ${id}`,
      )
    }
    expect(() => sql('index', { ...object('UNIQUE'), owner: 'own' })).toThrow('Drop constraint')
    expect(() => sql('constraint', { ...object('CHECK'), parent: 'up' })).toThrow('up')
    const shared = () => sql('constraint', { ...object('CHECK'), ambiguous: true })
    if (dialect === 'mariadb') expect(shared).toThrow('also named')
    else expect(shared()).toBeTruthy()
    for (const text of [sql('constraint', object('CHECK')), sql('index', object('INDEX'))])
      expect(text).not.toContain('CASCADE')
    expect(db.warnings({ ...object('PRIMARY KEY', 'pk'), also: 'child' })).toEqual([
      'Removes PRIMARY KEY pk: d',
      'Also removes or changes: child.',
      'Without a primary key, Parker cannot edit or delete rows of this table.',
      ...(dialect === 'mariadb' ? [expect.stringContaining('other databases')] : []),
    ])
    const other = expect.arrayContaining([expect.stringContaining('other databases')])
    if (dialect === 'mariadb') expect(db.warnings(object('UNIQUE'))).toEqual(other)
    else expect(db.warnings(object('UNIQUE'))).not.toEqual(other)
    expect(db.warnings(object('INDEX'))).toHaveLength(1)
  })

  it.each(dialects)('refuses text the client character set would alter on %s', async (dialect) => {
    const db = schemaDialect({ dialect })
    let charset = 'latin1'
    const reads: string[] = []
    const read = async ({ sql }: { sql: string }) => {
      reads.push(sql)
      return [[charset]]
    }
    // Names are not literals, and ASCII is carried by every set.
    await db.checkText(["ALTER TABLE `Gy'őr` ADD CHECK (`é` = 'O''Brien')"], read)
    expect(reads).toEqual([])
    const check = (text: string) =>
      db.checkText([`ALTER TABLE \`t\` ADD CHECK (a = '${text}')`], read)
    if (dialect === 'postgresql') {
      await check('Győr')
      expect(reads).toEqual([])
      return
    }
    await expect(check('Győr')).rejects.toThrow('latin1')
    expect(reads).toEqual(['SELECT @@SESSION.character_set_client AS client'])
    charset = 'utf8mb3'
    await check('Győr')
    await expect(check('👍')).rejects.toThrow('utf8mb3')
    charset = 'utf8mb4'
    await check('👍')
  })

  it('reads keys and checks from SHOW CREATE TABLE, but no column checks', () => {
    const source = [
      'CREATE TABLE `t` (',
      "  `a` int(11) NOT NULL DEFAULT 1 COMMENT 'KEY `x` (`a`), NOT NULL',",
      '  `b` int(11) DEFAULT NULL CHECK (`b` > 0),',
      '  `c``d` int(11) NOT NULL,',
      '  UNIQUE KEY `opt` (`b`),',
      '  UNIQUE KEY `od``d` (`c``d`,`a`),',
      '  KEY `b` (`b`),',
      '  FULLTEXT KEY `words` (`a`),',
      '  CONSTRAINT `od``d` CHECK (`a` > 0),',
      '  CONSTRAINT `up` FOREIGN KEY (`b`) REFERENCES `t` (`a`)',
      ') ENGINE=InnoDB',
    ].join('\n')
    const names = (kind: 'index' | 'constraint') =>
      parseObjects(source, kind)?.map((o) => [o.kind, o.name])
    expect(names('index')).toEqual([
      ['UNIQUE', 'opt'],
      ['UNIQUE', 'od`d'],
      ['INDEX', 'b'],
      ['INDEX', 'words'],
    ])
    expect(names('constraint')).toEqual([
      ['UNIQUE', 'opt'],
      ['UNIQUE', 'od`d'],
      ['CHECK', 'od`d'],
      ['FOREIGN KEY', 'up'],
    ])
    const list = parseObjects(source, 'constraint') ?? []
    expect(list.filter((o) => o.standIn).map((o) => o.name)).toEqual(['od`d'])
    expect(list.filter((o) => o.ambiguous).map((o) => o.kind)).toEqual(['CHECK'])
    expect(parseObjects('CREATE TABLE "t" (\n  "a" int\n)', 'index')).toBeUndefined()
    expect(parseObjects('', 'index')).toBeUndefined()
    const descending = [
      'CREATE TABLE `t` (',
      '  `a` int NOT NULL,',
      '  `c` int NOT NULL,',
      '  UNIQUE KEY `k1` (`a` DESC),',
      '  UNIQUE KEY `k2` (`c`)',
      ') ENGINE=InnoDB',
    ].join('\n')
    expect(parseObjects(descending, 'index')?.map((o) => o.standIn)).toEqual([true, false])
  })
})
