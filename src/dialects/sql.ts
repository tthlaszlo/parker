import { labels } from '../messages'
import { sqlLabels } from '../messages/sql'
import type { Config, Params, Statement } from '../types'
import type { diskProjection } from './disk'
import { editorColumns, type Reference } from './fields'
export type Table = { schema: string; name: string }
export type Filter = { column: string; op: string; value: string | string[]; join?: 'AND' | 'OR' }
export const operators = {
  '=': 'equals',
  '<>': 'notEquals',
  '>': 'greater',
  '>=': 'greaterEqual',
  '<': 'less',
  '<=': 'lessEqual',
  LIKE: 'like',
  ILIKE: 'ilike',
  'NOT LIKE': 'notLike',
  IN: 'inList',
  'IS NULL': 'isNull',
  'IS NOT NULL': 'notNull',
  'IS EMPTY': 'isEmpty',
  'IS NOT EMPTY': 'notEmpty',
} as const
export type Sort = { column: string; desc: boolean }
export function limit(n: number | undefined, fallback = 50) {
  return Number.isSafeInteger(n) && Number(n) > 0 ? Math.min(n as number, 100000) : fallback
}
export function dialect(c: Config) {
  const l = labels(c, sqlLabels)
  const pg = c.dialect === 'postgresql',
    q = pg ? '"' : '`',
    p = c.parameters ?? { style: pg ? 'numbered' : 'qmark' }
  const id = (s: string) => q + s.replaceAll(q, q + q) + q
  const table = (t: Table) => (t.schema ? id(t.schema) + '.' + id(t.name) : id(t.name))
  function build(fn: (bind: (v: unknown) => string) => string): Statement {
    const values: unknown[] = []
    const raw = fn((v) => {
      values.push(v)
      return '\0' + values.length + '\0'
    })
    const sql = (p.escapePercent && values.length ? raw.replaceAll('%', '%%') : raw).replace(
      /\0(\d+)\0/g,
      (_, n) => {
        switch (p.style) {
          case 'format':
            return '%s'
          case 'numbered':
            return '$' + n
          case 'named':
            return ':p' + n
          case 'custom':
            if (!p.placeholder) throw Error(l.missingPlaceholder)
            return p.placeholder(Number(n))
          default:
            return '?'
        }
      },
    )
    const params: Params =
      p.style === 'named' ? Object.fromEntries(values.map((v, i) => ['p' + (i + 1), v])) : values
    return { sql, params }
  }
  const listed = pg
    ? "table_schema NOT IN ('pg_catalog','information_schema') AND table_schema NOT LIKE 'pg_toast%'"
    : 'table_schema = DATABASE()'
  const order = ' ORDER BY table_schema, table_name LIMIT '
  const tables = (
    offset: number,
    size = 250,
    projection: ReturnType<typeof diskProjection> | '' = '',
    only?: Table,
  ) => {
    const sql =
      'SELECT table_schema AS ns, table_name AS entity, table_type AS kind' +
      projection +
      ' FROM information_schema.tables WHERE ' +
      listed
    const page = order + size + ' OFFSET ' + offset
    return only
      ? build(
          (b) =>
            sql + ' AND table_schema=' + b(only.schema) + ' AND table_name=' + b(only.name) + page,
        )
      : { sql: sql + page }
  }
  // Without a table, reads the columns of the first one the catalog lists and names it.
  const first = (field: string) =>
    `(SELECT ${field} FROM information_schema.tables WHERE ${listed}${order}1)`
  function columnSelect(
    b: (value: unknown) => string,
    t?: Table,
    offset = 0,
    // Extra fields that say which table a row belongs to.
    owner = t ? '' : ', c.table_schema AS owner_schema, c.table_name AS owner_name',
  ) {
    // MariaDB opens every table unless each metadata source names the table with constants.
    const owned = (alias: string) =>
      `${alias}.table_schema=${t ? b(t.schema) : first('table_schema')} AND ${alias}.table_name=${t ? b(t.name) : first('table_name')}`
    return `SELECT c.column_name AS field, c.data_type AS dtype, c.is_nullable AS nullable, c.column_default AS default_value, CASE WHEN EXISTS (SELECT 1 FROM information_schema.${pg ? `table_constraints tc JOIN information_schema.key_column_usage k ON tc.constraint_schema=k.constraint_schema AND tc.constraint_name=k.constraint_name AND tc.table_name=k.table_name AND tc.table_schema=k.table_schema WHERE tc.constraint_type='PRIMARY KEY' AND tc.table_schema=c.table_schema AND tc.table_name=c.table_name` : `key_column_usage k WHERE ${owned('k')} AND k.constraint_name='PRIMARY'`} AND k.column_name=c.column_name) THEN 1 ELSE 0 END AS pk, ${editorColumns(pg, owned)}${owner} FROM information_schema.columns c WHERE ${owned('c')} ORDER BY c.ordinal_position LIMIT ${limit(c.batchSizes?.columns, 250)} OFFSET ${offset}`
  }
  const columns = (t?: Table, offset = 0) => build((b) => columnSelect(b, t, offset))
  function referenceLabel(ref: Reference) {
    return build(
      (b) =>
        `SELECT column_name AS caption FROM information_schema.columns WHERE table_schema=${b(ref.schema)} AND table_name=${b(ref.name)} AND LOWER(column_name) IN ('name','title','label','display_name') ORDER BY ordinal_position LIMIT 1`,
    )
  }
  function lookup(ref: Reference, caption: string, search: string, offset: number) {
    const text = (column: string) => `CAST(${id(column)} AS ${pg ? 'TEXT' : 'CHAR'})`
    const key = text(ref.key)
    const display = text(caption)
    return build((b) => {
      const match = (expr: string) => `POSITION(LOWER(${b(search)}) IN LOWER(${expr})) > 0`
      const filter = search ? ` AND (${match(key)} OR ${match(display)})` : ''
      if (!Number.isSafeInteger(offset) || offset < 0) throw RangeError()
      return `SELECT ${key} AS ref_id, ${display} AS ref_label FROM ${table(ref)} WHERE ${id(ref.key)} IS NOT NULL${filter} ORDER BY ${id(ref.key)} LIMIT 21 OFFSET ${offset}`
    })
  }
  function where(filters: Filter[], bind: (value: unknown) => string) {
    const conditions = filters.map((f) => {
      if (!Object.hasOwn(operators, f.op)) throw Error(l.invalidOperator)
      const column = id(f.column)
      switch (f.op) {
        case 'IS NULL':
        case 'IS NOT NULL':
          return column + ' ' + f.op
        case 'IS EMPTY':
        case 'IS NOT EMPTY':
          return column + (f.op === 'IS EMPTY' ? ' = ' : ' <> ') + bind('')
        case 'IN': {
          const values = Array.isArray(f.value)
            ? f.value
            : f.value
                .split(',')
                .map((v) => v.trim())
                .filter(Boolean)
          if (!values.length) throw Error(l.noValues)
          return column + ' IN (' + values.map(bind).join(', ') + ')'
        }
        case 'ILIKE':
          if (!pg) return 'LOWER(' + column + ') LIKE LOWER(' + bind(f.value) + ')'
      }
      return column + ' ' + f.op + ' ' + bind(f.value)
    })
    return conditions
      .map((condition, i) => {
        const prefix = i === 0 ? ' WHERE ' : filters[i].join === 'OR' ? ' OR ' : ' AND '
        return prefix + condition
      })
      .join('')
  }
  function countRows(t: Table, filters: Filter[]) {
    return build((bind) => 'SELECT COUNT(*) AS total FROM ' + table(t) + where(filters, bind))
  }
  function read(
    t: Table,
    fields: string[],
    filters: Filter[],
    sort: Sort[],
    offset: number,
    size: number,
  ) {
    return build((b) => {
      return (
        'SELECT ' +
        fields.map(id).join(', ') +
        ' FROM ' +
        table(t) +
        where(filters, b) +
        (sort.length
          ? ' ORDER BY ' + sort.map((s) => id(s.column) + (s.desc ? ' DESC' : ' ASC')).join(', ')
          : '') +
        ' LIMIT ' +
        size +
        ' OFFSET ' +
        offset
      )
    })
  }
  function write(
    t: Table,
    kind: 'INSERT' | 'UPDATE' | 'DELETE',
    changes: Record<string, unknown>,
    keys: Record<string, unknown> = {},
  ) {
    const fields = Object.keys(changes)
    if (kind !== 'DELETE' && !fields.length) throw Error(l.noValues)
    if (
      kind !== 'INSERT' &&
      (!Object.keys(keys).length || Object.values(keys).some((v) => v == null))
    )
      throw Error(l.incompleteKey)
    return build((b) => {
      if (kind === 'INSERT')
        return (
          'INSERT INTO ' +
          table(t) +
          ' (' +
          fields.map(id).join(', ') +
          ') VALUES (' +
          fields.map((k) => b(changes[k])).join(', ') +
          ')'
        )
      const head =
        kind === 'DELETE'
          ? 'DELETE FROM ' + table(t)
          : 'UPDATE ' +
            table(t) +
            ' SET ' +
            fields.map((k) => id(k) + ' = ' + b(changes[k])).join(', ')
      return (
        head +
        ' WHERE ' +
        Object.keys(keys)
          .map((k) => id(k) + ' = ' + b(keys[k]))
          .join(' AND ')
      )
    })
  }
  function details(t: Table, kind: 'indexes' | 'fks', offset: number) {
    return build((b) => {
      const ns = b(t.schema),
        name = b(t.name)
      const sql =
        kind === 'indexes'
          ? pg
            ? 'SELECT indexname, indexdef FROM pg_indexes WHERE schemaname=' +
              ns +
              ' AND tablename=' +
              name +
              ' ORDER BY indexname'
            : 'SELECT index_name, column_name, non_unique FROM information_schema.statistics WHERE table_schema=' +
              ns +
              ' AND table_name=' +
              name +
              ' ORDER BY index_name, seq_in_index'
          : pg
            ? "SELECT con.conname, pg_get_constraintdef(con.oid) AS definition FROM pg_constraint con JOIN pg_class rel ON con.conrelid=rel.oid JOIN pg_namespace n ON rel.relnamespace=n.oid WHERE con.contype='f' AND n.nspname=" +
              ns +
              ' AND rel.relname=' +
              name +
              ' ORDER BY con.conname'
            : 'SELECT column_name, referenced_table_name, referenced_column_name FROM information_schema.key_column_usage WHERE table_schema=' +
              ns +
              ' AND table_name=' +
              name +
              ' AND referenced_table_name IS NOT NULL ORDER BY constraint_name, ordinal_position'
      return sql + ' LIMIT ' + limit(c.batchSizes?.[kind], 250) + ' OFFSET ' + offset
    })
  }
  return {
    build,
    id,
    table,
    tables,
    columns,
    columnSelect,
    related(ref: Reference, value: unknown) {
      return build(
        (bind) => `SELECT * FROM ${table(ref)} WHERE ${id(ref.key)} = ${bind(value)} LIMIT 1`,
      )
    },
    referenceLabel,
    lookup,
    read,
    countRows,
    write,
    details,
  }
}
