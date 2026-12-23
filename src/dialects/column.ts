import { format, labels } from '../messages'
import { schemaLabels } from '../messages/schema'
import type { Config, Statement } from '../types'
import { schemaDialect } from './schema'
import { dialect, type Table } from './sql'

/** Something that goes or changes with the column, with the number of columns it covers. */
type Owner = { name: string; columns: number; primary?: boolean }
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
  // Set when the server may have printed characters of a restated part as "?".
  masked: boolean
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
  /** PostgreSQL: a collation that differs from the database's default, quoted. */
  collation?: string
  /** PostgreSQL: numbered by a sequence that keeps its own integer type. */
  serial?: boolean
  /** PostgreSQL: the only column of its table. */
  last?: boolean
  /** PostgreSQL: a partition or child table has another default. */
  childDefaults?: boolean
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
export function words(text: string) {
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
// SQL modes under which SHOW CREATE TABLE leaves attributes such as ON UPDATE out.
const hidingModes = /\b(NO_FIELD_OPTIONS|MYSQL323|MYSQL40)\b/i
// MySQL accepts no literal default for these types, not even NULL.
const noLiteralDefault =
  /^(tiny|medium|long)?(text|blob)\b|^(json|geometry|point|linestring|polygon|multi\w+|geom\w*collection)\b/i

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
    masked: false,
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
    // One word, with its parentheses; anything more has to be an attribute of its own.
    else if (upper === 'DEFAULT') definition.fallback = next()
    else if (upper === 'ON' && list[i]?.toUpperCase() === 'UPDATE')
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
    const relation = `FROM pg_catalog.pg_class r JOIN pg_catalog.pg_namespace n ON n.oid=r.relnamespace`
    const fields = [
      'dtype',
      'required',
      'fallback',
      'identity_kind',
      'generated_kind',
      'coll',
      'key_column',
      'total',
      'overrides',
    ]
    const [rows, owners] = await Promise.all([
      read(
        build(
          (
            b,
          ) => `SELECT pg_catalog.format_type(a.atttypid,a.atttypmod) AS dtype, a.attnotnull::int AS required,
      pg_catalog.pg_get_expr(d.adbin,d.adrelid) AS fallback, a.attidentity AS identity_kind, a.attgenerated AS generated_kind,
      CASE WHEN co.oid IS NOT NULL THEN pg_catalog.quote_ident(cn.nspname) || '.' || pg_catalog.quote_ident(co.collname) END AS coll,
      (SELECT count(*) FROM pg_catalog.pg_constraint k WHERE k.conrelid=r.oid AND k.contype='p' AND a.attnum=ANY(k.conkey))::int AS key_column,
      (SELECT count(*) FROM pg_catalog.pg_attribute o WHERE o.attrelid=r.oid AND o.attnum>0 AND NOT o.attisdropped)::int AS total,
      (WITH RECURSIVE family(rel) AS (SELECT h.inhrelid FROM pg_catalog.pg_inherits h WHERE h.inhparent=r.oid
          UNION SELECT h.inhrelid FROM pg_catalog.pg_inherits h JOIN family f ON h.inhparent=f.rel)
        SELECT count(*) FROM family f
        JOIN pg_catalog.pg_attribute o ON o.attrelid=f.rel AND o.attname=a.attname AND NOT o.attisdropped
        LEFT JOIN pg_catalog.pg_attrdef e ON e.adrelid=f.rel AND e.adnum=o.attnum
        WHERE pg_catalog.pg_get_expr(e.adbin,e.adrelid) IS DISTINCT FROM pg_catalog.pg_get_expr(d.adbin,d.adrelid))::int AS overrides
      ${relation}
      JOIN pg_catalog.pg_attribute a ON a.attrelid=r.oid AND NOT a.attisdropped
      LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=r.oid AND d.adnum=a.attnum
      LEFT JOIN pg_catalog.pg_collation co ON co.oid=a.attcollation AND a.attcollation<>'pg_catalog."default"'::pg_catalog.regcollation
      LEFT JOIN pg_catalog.pg_namespace cn ON cn.oid=co.collnamespace
      WHERE n.nspname=${b(t.schema)} AND r.relname=${b(t.name)} AND a.attname=${b(name)}`,
        ),
        fields,
      ),
      // Of a foreign key, only its own columns count: into its own table, it depends on both ends.
      // Covers the table with its partitions and child tables, where the column goes too. Whatever
      // they inherit from the table is named there. A constraint's index can cover more columns than
      // the constraint itself: INCLUDE columns, expressions and predicates.
      read(
        build(
          (b) => `WITH RECURSIVE family(rel, child) AS (
        SELECT r.oid, false ${relation} WHERE n.nspname=${b(t.schema)} AND r.relname=${b(t.name)}
        UNION SELECT h.inhrelid, true FROM pg_catalog.pg_inherits h JOIN family f ON h.inhparent=f.rel),
      target AS (SELECT f.rel, f.child, a.attnum FROM family f
        JOIN pg_catalog.pg_attribute a ON a.attrelid=f.rel AND a.attname=${b(name)} AND NOT a.attisdropped),
      uses AS (
        SELECT t.rel, t.child, t.attnum, c.oid AS id, c.conname::text AS name, c.contype::text AS kind, u.col
        FROM target t JOIN pg_catalog.pg_constraint c ON c.conrelid=t.rel AND c.contype IN ('p','u','f','c','x')
          AND (NOT t.child OR (c.conparentid=0 AND NOT (c.contype='c' AND c.coninhcount>0)))
        CROSS JOIN LATERAL (
          SELECT pg_catalog.unnest(c.conkey)::int AS col
          UNION SELECT d.refobjsubid FROM pg_catalog.pg_depend d WHERE c.contype<>'f' AND d.classid='pg_catalog.pg_constraint'::pg_catalog.regclass
            AND d.objid=c.oid AND d.refclassid='pg_catalog.pg_class'::pg_catalog.regclass AND d.refobjid=c.conrelid
          UNION SELECT k.col::int FROM pg_catalog.pg_index x CROSS JOIN LATERAL pg_catalog.unnest(x.indkey) AS k(col)
            WHERE c.contype IN ('p','u','x') AND x.indexrelid=c.conindid
          UNION SELECT d.refobjsubid FROM pg_catalog.pg_depend d WHERE c.contype IN ('p','u','x')
            AND d.classid='pg_catalog.pg_class'::pg_catalog.regclass AND d.objid=c.conindid
            AND d.refclassid='pg_catalog.pg_class'::pg_catalog.regclass AND d.refobjid=c.conrelid) u
        UNION ALL SELECT t.rel, t.child, t.attnum, i.oid, i.relname::text, 'i', u.col
        FROM target t JOIN pg_catalog.pg_index x ON x.indrelid=t.rel JOIN pg_catalog.pg_class i ON i.oid=x.indexrelid
        CROSS JOIN LATERAL (
          SELECT k.col::int AS col FROM pg_catalog.unnest(x.indkey) AS k(col)
          UNION SELECT d.refobjsubid FROM pg_catalog.pg_depend d WHERE d.classid='pg_catalog.pg_class'::pg_catalog.regclass
            AND d.objid=x.indexrelid AND d.refclassid='pg_catalog.pg_class'::pg_catalog.regclass AND d.refobjid=x.indrelid) u
        WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint c WHERE c.contype IN ('p','u','x') AND c.conrelid=x.indrelid AND c.conindid=x.indexrelid)
          AND NOT (t.child AND EXISTS (SELECT 1 FROM pg_catalog.pg_inherits h WHERE h.inhrelid=x.indexrelid))
        UNION ALL SELECT t.rel, t.child, t.attnum, s.oid, s.stxname::text, 's', t.attnum
        FROM target t JOIN pg_catalog.pg_depend d ON d.refclassid='pg_catalog.pg_class'::pg_catalog.regclass
          AND d.refobjid=t.rel AND d.refobjsubid=t.attnum AND d.classid='pg_catalog.pg_statistic_ext'::pg_catalog.regclass
        JOIN pg_catalog.pg_statistic_ext s ON s.oid=d.objid
        UNION ALL SELECT t.rel, t.child, t.attnum, q.oid, q.relname::text, 'q', t.attnum
        FROM target t JOIN pg_catalog.pg_depend d ON d.refclassid='pg_catalog.pg_class'::pg_catalog.regclass
          AND d.refobjid=t.rel AND d.refobjsubid=t.attnum AND d.classid='pg_catalog.pg_class'::pg_catalog.regclass AND d.deptype='a'
        JOIN pg_catalog.pg_class q ON q.oid=d.objid AND q.relkind='S')
      SELECT CASE WHEN child THEN name || ' (' || rel::pg_catalog.regclass::text || ')' ELSE name END AS name,
        kind, count(DISTINCT col)::int AS size
      FROM uses WHERE col>0 GROUP BY rel, child, attnum, id, uses.name, kind HAVING bool_or(col=attnum)
      ORDER BY 1,2`,
        ),
        ['name', 'kind', 'size'],
      ),
    ])
    if (!rows.length) throw Error(l.columnUnreadable)
    const [type, required, fallback, identity, generated, collation, key, total, overrides] =
      rows[0]
    const serial = !identity && /^nextval\(/i.test(String(fallback))
    return {
      name,
      type: String(type),
      nullable: !Number(required),
      fallback: generated || fallback == null ? null : String(fallback),
      generated: !!generated,
      identity: !!identity || serial,
      serial,
      primary: Number(key) > 0,
      owners: owners.map((row) => ({
        name: String(row[0]),
        columns: Number(row[2]),
        primary: row[1] === 'p',
      })),
      collation: collation ? String(collation) : undefined,
      last: Number(total) === 1,
      childDefaults: Number(overrides) > 0,
      revision: JSON.stringify([rows, owners]),
    }
  }

  async function readMysql(t: Table, name: string, read: Read): Promise<ColumnState> {
    const fields = [
      'ns',
      'entity',
      'field',
      'table_ns',
      'table_entity',
      'charset',
      'coll',
      'table_coll',
      'sql_mode',
      'explicit_ts',
      'results',
      'quoted',
    ]
    const [created, rows] = await Promise.all([
      read({ sql: `SHOW CREATE TABLE ${table(t)}` }, ['Table', 'Create Table']),
      read(
        build(
          // MariaDB opens every table unless each metadata source names the table with constants.
          (
            b,
          ) => `SELECT c.table_schema AS ns, c.table_name AS entity, c.column_name AS field, t.ns AS table_ns,
      t.entity AS table_entity, c.character_set_name AS charset, c.collation_name AS coll, t.table_collation AS table_coll,
      @@SESSION.sql_mode AS sql_mode, @@SESSION.explicit_defaults_for_timestamp AS explicit_ts,
      @@SESSION.character_set_results AS results, @@SESSION.sql_quote_show_create AS quoted
      FROM information_schema.columns c
      JOIN (SELECT table_schema AS ns, table_name AS entity, table_collation FROM information_schema.tables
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
    // The catalog can compare names without accents or case, so only the exact ones count.
    const exact = [t.schema, t.name, name, t.schema, t.name]
    const settings = rows.filter((row) => exact.every((value, i) => String(row[i]) === value))
    // Without quoted names, the keys below would not be recognized.
    const unquoted = String(settings[0]?.[11]) === '0'
    if (end < 0 || own.length !== 1 || settings.length !== 1 || unquoted)
      throw Error(l.columnUnreadable)
    const source = own[0].slice(prefix.length)
    const { definition, generated } = parseColumn(source)
    const [charset, collation, tableCollation, mode, explicit, results] = settings[0]
      .slice(5)
      .map((v) => String(v ?? ''))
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
    // Hidden attributes, or text that would not survive the round trip through this connection.
    if (
      hidingModes.test(mode) ||
      (/NO_BACKSLASH_ESCAPES/i.test(mode) && source.includes('\\')) ||
      (results !== 'utf8mb4' && source.includes('?')) ||
      /[\p{Cc}\ufffd]/u.test(source) ||
      (/^(var)?binary/i.test(definition.type) && /[^\x20-\x7e]/.test(definition.fallback))
    )
      definition.inexact = true
    if (charset && !(/^\w+$/.test(charset) && /^\w+$/.test(collation))) definition.inexact = true
    // SHOW CREATE TABLE prints 4-byte characters as "?". The type and a literal default of a column
    // whose character set has none are exact; expressions can hold them in any column.
    const narrow = charset && !/^(utf8mb4|utf16|utf16le|utf32|gb18030)$/.test(charset)
    const fallback = definition.fallback
    definition.masked = [
      narrow ? '' : definition.type,
      narrow && fallback.startsWith("'") ? '' : fallback,
      ...definition.rest.filter((part) => /^CHECK /i.test(part)),
    ].some((part) => part.includes('?'))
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
    // Choosing to set a value makes an empty one an empty string.
    const empty = !text && (kind === 'VARCHAR(255)' || (pg && kind === 'TEXT'))
    const result = empty ? "''" : literal({ type: kind, defaultValue: text }, size, type)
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
    // PostgreSQL passes a new or dropped default on to partitions and child tables.
    if (state.childDefaults && (set || drop)) throw Error(l.childDefault)
    let fallback = set ? value(retype || state.type, change.value) : ''
    // MySQL requires the column's own precision.
    if (!pg && !retype && fallback === 'CURRENT_TIMESTAMP')
      fallback += /^(?:timestamp|datetime)(\(\d\))/i.exec(state.type)?.[1] ?? ''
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
    const d = state.definition
    // Unknown or hidden attributes could be lost by either statement.
    if (!d || d.inexact) throw Error(l.inexactDefinition)
    const type = retype ? spelled(retype) : d.type
    // Such a server gives a NOT NULL timestamp without a default one of its own, with ON UPDATE.
    const lacking = !set && (drop || state.fallback === null)
    if (state.implicitDefaults && !change.nullable && lacking && /^timestamp/i.test(type))
      throw Error(l.implicitDefault)
    const whole =
      retype ||
      renull ||
      // MariaDB's ALTER COLUMN loses ON UPDATE over CURRENT_TIMESTAMP, and 10.6 ignores it there.
      (config.dialect === 'mariadb' && /^(current_timestamp|now|localtime)/i.test(d.fallback)) ||
      // MySQL takes CURRENT_TIMESTAMP only as part of a whole definition.
      (config.dialect === 'mysql' &&
        (fallback.startsWith('CURRENT_TIMESTAMP') ||
          (drop && change.nullable && noLiteralDefault.test(d.type))))
    if (!whole) {
      // Without any default, MySQL and MariaDB 10.6 would make a nullable column required.
      const next = set ? `SET DEFAULT ${fallback}` : change.nullable ? 'SET DEFAULT NULL' : ''
      return `${prefix} ALTER COLUMN ${column} ${next || 'DROP DEFAULT'}`
    }
    // MODIFY replaces the whole definition, so everything that stays is restated.
    if (d.masked) throw Error(l.maskedDefinition)
    const text = !retype || /^(VARCHAR|TEXT)/.test(retype)
    let next = set ? fallback : drop ? 'NULL' : d.fallback
    if (!change.nullable && next.toUpperCase() === 'NULL') next = ''
    const updated = d.rest.some((part) => /^ON UPDATE /i.test(part))
    if (
      config.dialect === 'mariadb' &&
      updated &&
      !change.nullable &&
      !next &&
      /^(timestamp|datetime)/i.test(type)
    )
      throw Error(l.zeroDefault)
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
      if (state.primary || state.owners.some((owner) => owner.primary)) throw Error(l.dropPrimary)
      if (state.last) throw Error(l.dropLast)
      const shared = state.owners.find((owner) => owner.columns > 1)
      if (shared) throw Error(format(l.dropShared, { name: shared.name }))
      return `ALTER TABLE ${target(t)} DROP COLUMN ${id(state.name)}`
    },
  }
}
