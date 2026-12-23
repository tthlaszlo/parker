import { format, labels } from '../messages'
import { schemaLabels } from '../messages/schema'
import type { Config, Statement } from '../types'
import { words } from './column'
import { type ColumnFact, schemaDialect } from './schema'
import { dialect, type Table } from './sql'

export type DropKind = 'index' | 'constraint'
/** One index or constraint of a table, as the server holds it. */
export type TableObject = {
  kind: 'PRIMARY KEY' | 'UNIQUE' | 'FOREIGN KEY' | 'CHECK' | 'EXCLUDE' | 'INDEX'
  name: string
  definition: string
  /** PostgreSQL: the constraint that owns this index. */
  owner?: string
  /** PostgreSQL: the tables or index this is inherited from. */
  parent?: string
  /** PostgreSQL: the partitions and child tables, or partition indexes, that lose it too. */
  also?: string
  clustered?: boolean
  replica?: boolean
  /** MySQL-family: InnoDB keys the rows on this index, since there is no primary key. */
  standIn?: boolean
  /** MySQL-family: foreign keys that may be using this index. */
  references?: string
  /** Set where the name could also match something else. */
  ambiguous?: boolean
  /** MySQL-family: the connection may have printed characters of the name as "?". */
  unreadable?: boolean
}
type Read = (statement: Statement, names: string[]) => Promise<unknown[][]>

const family = (start: string) => `family(rel) AS (SELECT ${start}
      UNION SELECT h.inhrelid FROM pg_catalog.pg_inherits h JOIN family f ON h.inhparent=f.rel)`

/** The name a line of SHOW CREATE TABLE quotes first. */
const quoted = (parts: string[]) =>
  parts
    .find((part) => part[0] === '`')
    ?.slice(1, -1)
    .replaceAll('``', '`')

/** Reads the keys and checks of SHOW CREATE TABLE. Checks written on a column are not among them. */
export function parseObjects(source: string, drop: DropKind) {
  // Each definition is one line, because the server escapes line breaks inside quotes.
  const lines = source.split('\n')
  const end = lines.findIndex((line, i) => i > 0 && line.startsWith(')'))
  // Without quoted names, the lines below would not be recognized.
  if (end < 0 || !lines[0].includes('`')) return
  const required = new Set<string>()
  const list: (TableObject & { columns: string })[] = []
  for (const line of lines.slice(1, end)) {
    const definition = line.trim().replace(/,$/, '')
    const parts = words(definition)
    if (definition[0] === '`') {
      if (parts.some((part, i) => /^not$/i.test(part) && /^null$/i.test(parts[i + 1] ?? '')))
        required.add(quoted(parts) ?? '')
      continue
    }
    const head = parts[0]
    let kind: TableObject['kind']
    let name = quoted(parts)
    if (head === 'PRIMARY') {
      kind = 'PRIMARY KEY'
      name = 'PRIMARY'
    } else if (head === 'UNIQUE') kind = 'UNIQUE'
    else if (head === 'CONSTRAINT')
      kind = parts[2] === 'FOREIGN' ? 'FOREIGN KEY' : parts[2] === 'CHECK' ? 'CHECK' : 'INDEX'
    else if (/^(KEY|FULLTEXT|SPATIAL|VECTOR)$/.test(head)) kind = 'INDEX'
    else continue
    // A constraint of a kind Parker does not know.
    if (name === undefined || (head === 'CONSTRAINT' && kind === 'INDEX')) continue
    const columns = parts.find((part) => part.startsWith('(')) ?? ''
    list.push({ kind, name, definition, columns })
  }
  const primary = list.some((item) => item.kind === 'PRIMARY KEY')
  // The first unique key over whole NOT NULL columns stands in for a missing primary key.
  const standIn =
    !primary &&
    list.find(
      (item) =>
        item.kind === 'UNIQUE' &&
        /^\((`(?:[^`]|``)*`( DESC)?(,|\)$))+/.test(item.columns) &&
        [...item.columns.matchAll(/`((?:[^`]|``)*)`/g)].every(([, column]) =>
          required.has(column.replaceAll('``', '`')),
        ),
    )
  return list
    .filter((item) =>
      drop === 'index'
        ? item.kind !== 'FOREIGN KEY' && item.kind !== 'CHECK'
        : item.kind !== 'INDEX',
    )
    .map(({ columns, ...item }): TableObject => {
      // MariaDB's DROP CONSTRAINT names no kind. A plain index is not a constraint to it.
      const shared =
        item.kind === 'CHECK' &&
        list.some(
          (other) =>
            other.kind !== 'INDEX' &&
            other.definition !== item.definition &&
            other.name.toLowerCase() === item.name.toLowerCase(),
        )
      return {
        ...item,
        standIn: !!standIn && standIn.name === item.name && item.kind === 'UNIQUE',
        ambiguous: shared,
      }
    })
}

export function constraintDialect(config: Config) {
  const { id, table, build } = dialect(config)
  const { target, requireSupported } = schemaDialect(config)
  const l = labels(config, schemaLabels)
  const pg = config.dialect === 'postgresql'
  const relation =
    'FROM pg_catalog.pg_class r JOIN pg_catalog.pg_namespace n ON n.oid=r.relnamespace'

  async function listPostgres(t: Table, drop: DropKind, read: Read): Promise<TableObject[]> {
    const fields = ['name', 'kind', 'definition', 'owner', 'parent', 'also', 'clustered', 'replica']
    const rows = await read(
      build((b) => {
        const where = `WHERE n.nspname=${b(t.schema)} AND r.relname=${b(t.name)}`
        if (drop === 'index')
          return `SELECT i.relname AS name,
      CASE WHEN x.indisprimary THEN 'PRIMARY KEY' WHEN x.indisunique THEN 'UNIQUE' ELSE 'INDEX' END AS kind,
      pg_catalog.pg_get_indexdef(i.oid) AS definition,
      (SELECT c.conname::text FROM pg_catalog.pg_constraint c WHERE c.conindid=i.oid AND c.conrelid=r.oid
        AND c.contype IN ('p','u','x')) AS owner,
      (SELECT h.inhparent::pg_catalog.regclass::text FROM pg_catalog.pg_inherits h WHERE h.inhrelid=i.oid) AS parent,
      (WITH RECURSIVE ${family('i.oid')}
        SELECT pg_catalog.string_agg(rel::pg_catalog.regclass::text, ', ' ORDER BY rel::pg_catalog.regclass::text)
        FROM family WHERE rel<>i.oid) AS also,
      (WITH RECURSIVE ${family('i.oid')}
        SELECT pg_catalog.bool_or(k.indisclustered)::int FROM family f
        JOIN pg_catalog.pg_index k ON k.indexrelid=f.rel) AS clustered,
      (WITH RECURSIVE ${family('i.oid')}
        SELECT pg_catalog.bool_or(k.indisreplident)::int FROM family f
        JOIN pg_catalog.pg_index k ON k.indexrelid=f.rel) AS replica
      ${relation} JOIN pg_catalog.pg_index x ON x.indrelid=r.oid
      JOIN pg_catalog.pg_class i ON i.oid=x.indexrelid ${where} ORDER BY i.relname`
        // Partitions clone keys through conparentid, and checks are inherited by name.
        const clone = `clone(id) AS (SELECT c.oid
          UNION SELECT k.oid FROM pg_catalog.pg_constraint k JOIN clone p ON k.conparentid=p.id)`
        // What goes with a key counts too: publications list partitions, unless told to list the root.
        return `SELECT c.conname::text AS name,
      CASE c.contype WHEN 'p' THEN 'PRIMARY KEY' WHEN 'u' THEN 'UNIQUE' WHEN 'f' THEN 'FOREIGN KEY'
        WHEN 'c' THEN 'CHECK' ELSE 'EXCLUDE' END AS kind,
      pg_catalog.pg_get_constraintdef(c.oid) AS definition, NULL::text AS owner,
      CASE WHEN c.coninhcount>0 OR c.conparentid<>0 THEN (SELECT pg_catalog.string_agg(h.inhparent::pg_catalog.regclass::text, ', ')
        FROM pg_catalog.pg_inherits h WHERE h.inhrelid=r.oid) END AS parent,
      (WITH RECURSIVE ${clone},
        ${family('c.conrelid')}
        SELECT pg_catalog.string_agg(rel::pg_catalog.regclass::text, ', ' ORDER BY rel::pg_catalog.regclass::text) FROM (
          SELECT k.conrelid AS rel FROM clone JOIN pg_catalog.pg_constraint k ON k.oid=clone.id
          WHERE k.conrelid<>c.conrelid
          UNION SELECT k.conrelid FROM family f JOIN pg_catalog.pg_constraint k ON k.conrelid=f.rel
          WHERE c.contype='c' AND k.contype='c' AND k.conname=c.conname AND f.rel<>c.conrelid
            AND NOT k.conislocal AND k.coninhcount=1) losing) AS also,
      COALESCE(lost.clustered,false)::int AS clustered, COALESCE(lost.replica,false)::int AS replica
      ${relation} JOIN pg_catalog.pg_constraint c ON c.conrelid=r.oid AND c.contype IN ('p','u','f','c','x')
      LEFT JOIN LATERAL (WITH RECURSIVE ${clone}
        SELECT pg_catalog.bool_or(x.indisclustered) AS clustered,
          pg_catalog.bool_or(x.indisreplident OR (c.contype='p' AND t.relreplident='d' AND EXISTS (
            SELECT 1 FROM pg_catalog.pg_publication_tables pt
            JOIN pg_catalog.pg_publication p ON p.pubname=pt.pubname
            JOIN pg_catalog.pg_namespace pn ON pn.nspname=pt.schemaname
            JOIN pg_catalog.pg_class pr ON pr.relnamespace=pn.oid AND pr.relname=pt.tablename
            WHERE (p.pubupdate OR p.pubdelete) AND (pr.oid=t.oid
              OR pr.oid IN (SELECT a.relid FROM pg_catalog.pg_partition_ancestors(t.oid) a))))) AS replica
        FROM clone JOIN pg_catalog.pg_constraint k ON k.oid=clone.id
        JOIN pg_catalog.pg_index x ON x.indexrelid=k.conindid
        JOIN pg_catalog.pg_class t ON t.oid=k.conrelid) lost ON c.contype IN ('p','u','x')
      ${where} AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint o WHERE o.oid=c.conparentid AND o.conrelid=c.conrelid)
      ORDER BY c.conname`
      }),
      fields,
    )
    return rows.map(([name, kind, definition, owner, parent, also, clustered, replica]) => ({
      name: String(name),
      kind: kind as TableObject['kind'],
      definition: String(definition),
      owner: owner == null ? undefined : String(owner),
      parent: parent == null ? undefined : String(parent),
      also: also == null ? undefined : String(also),
      clustered: Number(clustered) === 1,
      replica: Number(replica) === 1,
    }))
  }

  async function listMysql(t: Table, drop: DropKind, read: Read) {
    const [created, references] = await Promise.all([
      read({ sql: `SHOW CREATE TABLE ${table(t)}` }, ['Table', 'Create Table']),
      // Only the table's own database, which MariaDB can search without opening every table.
      read(
        build(
          (
            b,
          ) => `SELECT constraint_name AS cname, table_name AS entity, unique_constraint_name AS used,
      referenced_table_name AS target FROM information_schema.referential_constraints
      WHERE constraint_schema=${b(t.schema)} AND referenced_table_name=${b(t.name)}
      ORDER BY table_name, constraint_name`,
        ),
        ['cname', 'entity', 'used', 'target'],
      ),
    ])
    const list = parseObjects(String(created[0]?.[1] ?? ''), drop)
    if (!list) throw Error(l.objectsUnquoted)
    // A real "?" looks the same as a character the results character set cannot carry.
    const doubtful = (name: string) => /[?\ufffd]/.test(name)
    if (list.some((item) => doubtful(item.name))) {
      const [[results]] = await read({ sql: 'SELECT @@SESSION.character_set_results AS results' }, [
        'results',
      ])
      if (!/^utf8/.test(String(results)))
        for (const item of list) item.unreadable = doubtful(item.name)
    }
    return list.map((item) => {
      if (item.kind === 'FOREIGN KEY' || item.kind === 'CHECK') return item
      // The catalog can ignore case. The server names no index for one that is not unique.
      const using = references.filter(
        ([, , used, target]) =>
          String(target) === t.name && (used == null || String(used) === item.name),
      )
      return using.length
        ? { ...item, references: using.map(([name, entity]) => `${name} (${entity})`).join(', ') }
        : item
    })
  }

  /** The columns of a table, as far as referential actions depend on them. */
  async function facts(t: Table, read: Read): Promise<ColumnFact[]> {
    requireSupported()
    const rows = await read(
      build((b) =>
        pg
          ? `SELECT a.attname AS field, (a.attnotnull OR y.typnotnull)::int AS required,
      (a.attgenerated<>'')::int AS computed,
      COALESCE(pg_catalog.pg_get_expr(d.adbin,d.adrelid), y.typdefault) AS fallback
      ${relation} JOIN pg_catalog.pg_attribute a ON a.attrelid=r.oid AND a.attnum>0 AND NOT a.attisdropped
      JOIN pg_catalog.pg_type y ON y.oid=a.atttypid
      LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=r.oid AND d.adnum=a.attnum
      WHERE n.nspname=${b(t.schema)} AND r.relname=${b(t.name)} ORDER BY a.attnum`
          : `SELECT column_name AS field, CASE WHEN is_nullable='NO' THEN 1 ELSE 0 END AS required,
      CASE WHEN COALESCE(generation_expression,'')<>'' THEN 1 ELSE 0 END AS computed, column_default AS fallback,
      table_schema AS ns, table_name AS entity FROM information_schema.columns
      WHERE table_schema=${b(t.schema)} AND table_name=${b(t.name)} ORDER BY ordinal_position`,
      ),
      ['field', 'required', 'computed', 'fallback', ...(pg ? [] : ['ns', 'entity'])],
    )
    return rows
      .filter((row) => pg || (String(row[4]) === t.schema && String(row[5]) === t.name))
      .map(([name, required, generated, fallback]) => ({
        name: String(name),
        nullable: !Number(required),
        generated: Number(generated) === 1,
        defaulted: fallback != null && !/^null(::|$)/i.test(String(fallback)),
      }))
  }

  function drop(t: Table, kind: DropKind, item: TableObject) {
    requireSupported()
    if (item.unreadable) throw Error(l.objectsUnreadable)
    if (item.owner) throw Error(format(l.ownedIndex, { name: item.owner }))
    if (item.parent) throw Error(format(l.inheritedObject, { name: item.parent }))
    if (pg) {
      if (kind === 'constraint') return `ALTER TABLE ${target(t)} DROP CONSTRAINT ${id(item.name)}`
      return `DROP INDEX ${t.schema ? table({ schema: t.schema, name: item.name }) : id(item.name)}`
    }
    const prefix = `ALTER TABLE ${target(t)} DROP`
    if (item.kind === 'PRIMARY KEY') return `${prefix} PRIMARY KEY`
    if (item.kind === 'FOREIGN KEY') return `${prefix} FOREIGN KEY ${id(item.name)}`
    if (item.kind !== 'CHECK') return `${prefix} INDEX ${id(item.name)}`
    if (config.dialect === 'mysql') return `${prefix} CHECK ${id(item.name)}`
    if (item.ambiguous) throw Error(format(l.ambiguousName, { name: item.name }))
    return `${prefix} CONSTRAINT ${id(item.name)}`
  }

  /** What the review names before the object is removed. */
  function warnings(item: TableObject) {
    const { kind, name, definition } = item
    return [
      format(l.removes, { kind, name, definition }),
      item.also && format(l.alsoDropped, { names: item.also }),
      kind === 'PRIMARY KEY' && l.noPrimaryWarning,
      kind === 'FOREIGN KEY' && !pg && l.keptIndexWarning,
      item.clustered && l.clusterWarning,
      item.replica && l.replicaWarning,
      item.standIn && l.standInWarning,
      item.references && format(l.referencesWarning, { names: item.references }),
      // MariaDB moves their foreign keys without saying so.
      config.dialect === 'mariadb' &&
        (kind === 'PRIMARY KEY' || kind === 'UNIQUE') &&
        l.otherDatabasesWarning,
    ].filter((text): text is string => !!text)
  }

  return {
    list(t: Table, kind: DropKind, read: Read) {
      requireSupported()
      return pg ? listPostgres(t, kind, read) : listMysql(t, kind, read)
    },
    facts,
    drop,
    warnings,
  }
}
