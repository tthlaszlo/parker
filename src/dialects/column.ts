import { format, labels } from '../messages'
import { schemaLabels } from '../messages/schema'
import type { Config, Statement } from '../types'
import { schemaDialect } from './schema'
import { dialect, type Table } from './sql'

/** An index or constraint that uses the column, with the number of columns it covers. */
type Owner = { name: string; columns: number }
/** A MySQL-family column definition, cut into its type and attributes as the server wrote them. */
type Definition = {
  type: string
  notNull: string
  fallback: string
  // Attributes that belong to the type, and the ones that follow the default.
  compressed: string
  rest: string[]
  // Whether the server wrote out a character set or collation.
  collated: boolean
  // Set when some part cannot be restated.
  inexact: boolean
}
export type ColumnState = {
  name: string
  /** The exact type, as the server spells it. */
  type: string
  nullable: boolean
  /** The default as the server wrote it, or null without one. */
  fallback: string | null
  generated: boolean
  /** Identity, serial or AUTO_INCREMENT. */
  identity: boolean
  primary: boolean
  owners: Owner[]
  /** Differs whenever any of the above, or anything else that would be restated, does. */
  revision: string
  /** PostgreSQL: a collation that differs from the type's own, quoted. */
  collation?: string
  definition?: Definition
  charset?: string
  /** The server adds a default of its own to a NOT NULL timestamp without one. */
  implicitDefaults?: boolean
}
export type ColumnChange = {
  /** One of the editor's types, or empty to keep the current one. */
  type: string
  nullable: boolean
  default: 'keep' | 'set' | 'drop'
  value: string
}
type Read = (statement: Statement, names: string[]) => Promise<unknown[][]>

// Quoted text and comments are single tokens, so that nothing inside them is read as SQL.
const tokens = /'(?:[^'\\]|\\[\s\S]|'')*'|`(?:[^`]|``)*`|\/\*[\s\S]*?\*\/|\s+|[\s\S]/g

/** Splits at spaces, except inside quotes, comments and parentheses. */
function words(text: string) {
  const list: string[] = []
  let word = ''
  let depth = 0
  for (const [token] of text.matchAll(tokens)) {
    if (token === '(') depth++
    else if (token === ')') depth--
    if (depth || !/^\s/.test(token)) word += token
    else if (word) {
      list.push(word)
      word = ''
    }
  }
  if (word) list.push(word)
  return list
}

/** The distinct column names quoted in a part of a definition. */
function quotedNames(text: string) {
  const names = new Set<string>()
  for (const [token] of text.matchAll(tokens))
    if (token[0] === '`') names.add(token.slice(1, -1).replaceAll('``', '`').toLowerCase())
  return names
}

const comment =
  /^\/\*(?:M?!\d+)?\s*(?:INVISIBLE|SRID \d+|STORAGE \w+|COLUMN_FORMAT \w+|5\.5 binary format|mariadb-5\.3)\s*\*\/$/i
const boundary =
  /^(?:ON|AUTO_INCREMENT|COMMENT|CHECK|INVISIBLE|COLUMN_FORMAT|STORAGE|\/\*[\s\S]*)$/i

/** Reads one column of SHOW CREATE TABLE. Character set and collation names come from the catalog. */
export function parseColumn(source: string) {
  const list = words(source)
  const definition: Definition = {
    type: list[0] ?? '',
    notNull: '',
    fallback: '',
    compressed: '',
    rest: [],
    collated: false,
    inexact: !list.length,
  }
  let generated = false
  let i = 1
  while (/^(unsigned|zerofill)$/i.test(list[i] ?? '')) definition.type += ' ' + list[i++]
  while (i < list.length && !definition.inexact) {
    const word = list[i++]
    const upper = word.toUpperCase()
    const next = () => {
      const value = list[i++]
      if (value === undefined) definition.inexact = true
      return value ?? ''
    }
    if (upper === 'CHARACTER' && list[i]?.toUpperCase() === 'SET') {
      definition.collated = true
      i += 2
    } else if (upper === 'COLLATE') {
      definition.collated = true
      i++
    } else if (upper === 'NULL') definition.notNull = word
    else if (upper === 'NOT' && list[i]?.toUpperCase() === 'NULL')
      definition.notNull = `${word} ${next()}`
    else if (upper === 'DEFAULT') {
      const value = [next()]
      while (i < list.length && !boundary.test(list[i])) value.push(list[i++])
      definition.fallback = value.join(' ')
    } else if (upper === 'ON' && list[i]?.toUpperCase() === 'UPDATE')
      definition.rest.push(`${word} ${next()} ${next()}`)
    else if (/^\/\*M!\d+ COMPRESSED\*\/$/i.test(word)) definition.compressed = word
    else if (upper === 'AUTO_INCREMENT' || upper === 'INVISIBLE' || comment.test(word))
      definition.rest.push(word)
    else if (/^(COMMENT|CHECK|COLUMN_FORMAT|STORAGE)$/.test(upper))
      definition.rest.push(`${word} ${next()}`)
    else if (upper === 'GENERATED' || upper === 'AS') {
      generated = true
      break
    } else definition.inexact = true
  }
  return { definition, generated }
}

export function columnDialect(config: Config) {
  const { id, table, build } = dialect(config)
  const { literal, target, types, requireSupported } = schemaDialect(config)
  const l = labels(config, schemaLabels)
  const pg = config.dialect === 'postgresql'

  async function readPostgres(t: Table, name: string, read: Read): Promise<ColumnState> {
    const from = `FROM pg_catalog.pg_class r
      JOIN pg_catalog.pg_namespace n ON n.oid=r.relnamespace
      JOIN pg_catalog.pg_attribute a ON a.attrelid=r.oid AND NOT a.attisdropped`
    const where = (b: (value: unknown) => string) =>
      `n.nspname=${b(t.schema)} AND r.relname=${b(t.name)} AND a.attname=${b(name)}`
    const fields = ['dtype', 'required', 'fallback', 'identity_kind', 'generated_kind', 'coll']
    const [rows, owners] = await Promise.all([
      read(
        build(
          (
            b,
          ) => `SELECT pg_catalog.format_type(a.atttypid,a.atttypmod) AS dtype, a.attnotnull::int AS required,
      pg_catalog.pg_get_expr(d.adbin,d.adrelid) AS fallback, a.attidentity AS identity_kind, a.attgenerated AS generated_kind,
      CASE WHEN co.oid IS NOT NULL THEN pg_catalog.quote_ident(cn.nspname) || '.' || pg_catalog.quote_ident(co.collname) END AS coll
      ${from} JOIN pg_catalog.pg_type ty ON ty.oid=a.atttypid
      LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=r.oid AND d.adnum=a.attnum
      LEFT JOIN pg_catalog.pg_collation co ON co.oid=a.attcollation AND a.attcollation<>ty.typcollation
      LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid=co.collnamespace WHERE ${where(b)}`,
        ),
        fields,
      ),
      // Indexes that belong to a constraint depend on it, not on the column, so none appear twice.
      read(
        build(
          (
            b,
          ) => `SELECT c.conname::text AS name, c.contype::text AS kind, cardinality(c.conkey)::int AS size
      ${from} JOIN pg_catalog.pg_constraint c ON c.conrelid=r.oid AND a.attnum=ANY(c.conkey)
      WHERE c.contype IN ('p','u','f','c','x') AND ${where(b)}
      UNION SELECT i.relname::text, 'i', (SELECT count(DISTINCT o.refobjsubid)::int FROM pg_catalog.pg_depend o
        WHERE o.classid=dep.classid AND o.objid=dep.objid AND o.refclassid=dep.refclassid AND o.refobjid=r.oid AND o.refobjsubid>0)
      ${from} JOIN pg_catalog.pg_depend dep ON dep.refclassid='pg_catalog.pg_class'::regclass AND dep.refobjid=r.oid
        AND dep.refobjsubid=a.attnum AND dep.classid='pg_catalog.pg_class'::regclass
      JOIN pg_catalog.pg_class i ON i.oid=dep.objid AND i.relkind IN ('i','I') WHERE ${where(b)}
      ORDER BY 1,2`,
        ),
        ['name', 'kind', 'size'],
      ),
    ])
    if (!rows.length) throw Error(l.columnUnreadable)
    const [type, required, fallback, identity, generated, collation] = rows[0]
    return {
      name,
      type: String(type),
      nullable: !Number(required),
      fallback: generated || fallback == null ? null : String(fallback),
      generated: !!generated,
      identity: !!identity || /^nextval\(/i.test(String(fallback)),
      primary: owners.some((row) => row[1] === 'p'),
      owners: owners.map((row) => ({ name: String(row[0]), columns: Number(row[2]) })),
      collation: collation ? String(collation) : undefined,
      revision: JSON.stringify([rows, owners]),
    }
  }

  async function readMysql(t: Table, name: string, read: Read): Promise<ColumnState> {
    const fields = ['charset', 'coll', 'table_coll', 'sql_mode', 'explicit_ts', 'results']
    const [created, settings] = await Promise.all([
      read({ sql: `SHOW CREATE TABLE ${table(t)}` }, ['Table', 'Create Table']),
      read(
        build(
          // MariaDB opens every table unless each metadata source names the table with constants.
          (
            b,
          ) => `SELECT c.character_set_name AS charset, c.collation_name AS coll, t.table_collation AS table_coll,
      @@SESSION.sql_mode AS sql_mode, @@SESSION.explicit_defaults_for_timestamp AS explicit_ts,
      @@SESSION.character_set_results AS results FROM information_schema.columns c
      JOIN (SELECT table_collation FROM information_schema.tables
        WHERE table_schema=${b(t.schema)} AND table_name=${b(t.name)}) t
      WHERE c.table_schema=${b(t.schema)} AND c.table_name=${b(t.name)} AND c.column_name=${b(name)}`,
        ),
        fields,
      ),
    ])
    // Each definition is one line, because the server escapes line breaks inside quotes.
    const lines = String(created[0]?.[1] ?? '').split('\n')
    const end = lines.findIndex((line, i) => i > 0 && line.startsWith(')'))
    const body = lines.slice(1, end).map((line) => line.trim().replace(/,$/, ''))
    const prefix = id(name) + ' '
    const own = body.filter((line) => line.startsWith(prefix))
    if (end < 0 || own.length !== 1 || !settings.length) throw Error(l.columnUnreadable)
    const source = own[0].slice(prefix.length)
    const { definition, generated } = parseColumn(source)
    const [charset, collation, tableCollation, mode, explicit, results] = settings[0].map((v) =>
      String(v ?? ''),
    )
    const owners: (Owner & { primary: boolean; line: string })[] = []
    for (const line of body) {
      if (!/^(PRIMARY|UNIQUE|KEY|FULLTEXT|SPATIAL|VECTOR|CONSTRAINT)\b/.test(line)) continue
      const parts = words(line)
      // The first parenthesised group lists the columns, or holds the checked expression.
      const covered = quotedNames(parts.find((part) => part.startsWith('(')) ?? '')
      if (!covered.has(name.toLowerCase())) continue
      const primary = parts[0] === 'PRIMARY'
      owners.push({
        name: primary ? 'PRIMARY' : (parts.find((part) => part[0] === '`')?.slice(1, -1) ?? line),
        columns: covered.size,
        primary,
        line,
      })
    }
    // Text that would not survive the round trip through this connection.
    if (
      (/NO_BACKSLASH_ESCAPES/i.test(mode) && source.includes('\\')) ||
      (results !== 'utf8mb4' && source.includes('?')) ||
      /[\p{Cc}\ufffd]/u.test(source) ||
      (/^(var)?binary/i.test(definition.type) && /[^\x20-\x7e]/.test(definition.fallback))
    )
      definition.inexact = true
    if (charset && !(/^\w+$/.test(charset) && /^\w+$/.test(collation))) definition.inexact = true
    const fallback = definition.fallback
    return {
      name,
      type: definition.type,
      nullable: definition.notNull.toUpperCase() !== 'NOT NULL',
      fallback: !fallback || fallback.toUpperCase() === 'NULL' ? null : fallback,
      generated,
      identity: definition.rest.some((part) => part.toUpperCase() === 'AUTO_INCREMENT'),
      primary: owners.some((owner) => owner.primary),
      owners,
      definition,
      implicitDefaults: explicit === '0',
      // Left out where the server did, unless the table's default would give another collation.
      charset:
        charset && (definition.collated || collation !== tableCollation)
          ? `CHARACTER SET ${charset} COLLATE ${collation}`
          : '',
      revision: JSON.stringify([source, settings, owners]),
    }
  }

  /** The server's spelling of an editor type, to recognize a choice that changes nothing. */
  function spelled(type: string) {
    const names: Record<string, string> = pg
      ? {
          'DECIMAL(12,2)': 'numeric(12,2)',
          'VARCHAR(255)': 'character varying(255)',
          TIMESTAMP: 'timestamp without time zone',
        }
      : { INTEGER: 'int', BOOLEAN: 'tinyint(1)' }
    return names[type] ?? type.toLowerCase()
  }
  // MariaDB and older MySQL versions add a display width to integers.
  const plain = (type: string) => type.replace(/^(smallint|mediumint|int|bigint)\(\d+\)/i, '$1')
  const same = (current: string, type: string) => !type || plain(current) === spelled(type)

  /** The default as a literal, validated for the current or the chosen type. */
  function value(type: string, text: string) {
    let kind = types.includes(type) ? type : ''
    let size: number[] | undefined
    if (!kind) {
      const current = plain(type).toLowerCase()
      const decimal = /^(?:numeric|decimal)(?:\((\d+)(?:,(\d+))?\))?( unsigned)?$/.exec(current)
      if (decimal) {
        kind = 'DECIMAL(12,2)'
        // Without a precision, PostgreSQL accepts any number.
        size = decimal[1] ? [Number(decimal[1]), Number(decimal[2] ?? 0)] : [1000, 500]
      } else if (current === 'tinyint(1)' && /^(true|false)$/i.test(text)) kind = 'BOOLEAN'
      else if (/^(tinyint(\(\d+\))?|smallint|mediumint|int|integer)( unsigned)?$/.test(current))
        kind = 'INTEGER'
      else if (/^bigint( unsigned)?$/.test(current)) kind = 'BIGINT'
      else if (/^(character varying|varchar|character|char)(\(\d+\))?$/.test(current))
        kind = 'VARCHAR(255)'
      else if (current === 'text') kind = 'TEXT'
      else if (current === 'boolean' || current === 'date' || current === 'uuid')
        kind = current.toUpperCase()
      else if (/^(timestamp|datetime)(\(\d\))?( with(out)? time zone)?$/.test(current))
        kind = 'TIMESTAMP'
      else throw Error(format(l.unsupportedDefault, { type }))
    }
    const result = literal({ type: kind, defaultValue: text }, size)
    if (!result) throw Error(format(l.invalidDefault, { type }))
    return result
  }

  /** The statement for what differs from the current column, or an empty string. */
  function alter(t: Table, state: ColumnState, change: ColumnChange) {
    requireSupported()
    const retype = same(state.type, change.type) ? '' : change.type
    const renull = change.nullable !== state.nullable
    // MySQL-family DEFAULT NULL counts as no default, which dropping would not change.
    const drop = change.default === 'drop' && state.fallback !== null
    const set = change.default === 'set'
    if (state.generated && (retype || renull || drop || set)) throw Error(l.generatedColumn)
    if (retype && !types.includes(retype)) throw Error(l.unsupportedType)
    if (state.identity && ((retype && !/^(INTEGER|BIGINT)$/.test(retype)) || renull || drop || set))
      throw Error(l.identityColumn)
    if (state.primary && renull && change.nullable) throw Error(l.primaryColumn)
    const fallback = set ? value(retype || state.type, change.value) : ''
    if (!retype && !renull && !drop && !set) return ''
    const prefix = `ALTER TABLE ${target(t)}`
    const column = id(state.name)
    if (pg) {
      const parts: string[] = []
      const alterColumn = `ALTER COLUMN ${column}`
      // The old default goes first, so that it need not be cast to the new type.
      if (drop || (retype && set && state.fallback !== null)) parts.push('DROP DEFAULT')
      if (retype) {
        const collation = /^(VARCHAR|TEXT)/.test(retype) && state.collation
        parts.push(`TYPE ${retype}${collation ? ` COLLATE ${collation}` : ''}`)
      }
      if (renull) parts.push(`${change.nullable ? 'DROP' : 'SET'} NOT NULL`)
      if (set) parts.push(`SET DEFAULT ${fallback}`)
      return `${prefix}\n  ${parts.map((part) => `${alterColumn} ${part}`).join(',\n  ')}`
    }
    // MySQL takes CURRENT_TIMESTAMP only as part of a whole definition.
    const whole =
      retype || renull || (fallback === 'CURRENT_TIMESTAMP' && config.dialect === 'mysql')
    if (!whole)
      return `${prefix} ALTER COLUMN ${column} ${set ? `SET DEFAULT ${fallback}` : 'DROP DEFAULT'}`
    const d = state.definition
    if (!d || d.inexact) throw Error(l.inexactDefinition)
    // MODIFY replaces the whole definition, so everything that stays is restated.
    const type = retype ? spelled(retype) : d.type
    const text = !retype || /^(VARCHAR|TEXT)/.test(retype)
    let next = set ? fallback : drop ? '' : d.fallback
    if (!change.nullable && next.toUpperCase() === 'NULL') next = ''
    if (state.implicitDefaults && !change.nullable && !next && /^timestamp/i.test(type))
      throw Error(l.inexactDefinition)
    const parts = [
      type,
      // A type without text has no character set, and new text takes the table's.
      text ? state.charset : '',
      retype && !text ? '' : d.compressed,
      change.nullable ? 'NULL' : 'NOT NULL',
      next && `DEFAULT ${next}`,
      ...d.rest,
    ]
    return `${prefix} MODIFY COLUMN ${column} ${parts.filter(Boolean).join(' ')}`
  }

  return {
    read(t: Table, name: string, read: Read) {
      requireSupported()
      return pg ? readPostgres(t, name, read) : readMysql(t, name, read)
    },
    alter,
    same,
    drop(t: Table, state: ColumnState) {
      requireSupported()
      if (state.primary) throw Error(l.dropPrimary)
      const shared = state.owners.find((owner) => owner.columns > 1)
      if (shared) throw Error(format(l.dropShared, { name: shared.name }))
      return `ALTER TABLE ${target(t)} DROP COLUMN ${id(state.name)}`
    },
  }
}
