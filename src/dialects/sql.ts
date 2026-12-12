import { labels } from '../messages'
import { sqlLabels } from '../messages/sql'
import type { Config, Params, Statement } from '../types'
export type Table = { schema: string; name: string }
export type Filter = { column: string; op: string; value: string }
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
  const table = (t: Table) => id(t.schema) + '.' + id(t.name)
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
  const tables = (offset: number) => ({
    sql:
      'SELECT table_schema AS ns, table_name AS entity, table_type AS kind FROM information_schema.tables WHERE ' +
      (pg
        ? "table_schema NOT IN ('pg_catalog','information_schema') AND table_schema NOT LIKE 'pg_toast%'"
        : 'table_schema = DATABASE()') +
      ' ORDER BY table_schema, table_name LIMIT ' +
      limit(c.batchSizes?.tables, 250) +
      ' OFFSET ' +
      offset,
  })
  const columns = (t: Table, offset = 0) =>
    build(
      (b) =>
        `SELECT c.column_name AS field, c.data_type AS dtype, c.is_nullable AS nullable, c.column_default AS default_value, CASE WHEN EXISTS (SELECT 1 FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage k ON tc.constraint_schema=k.constraint_schema AND tc.constraint_name=k.constraint_name AND tc.table_name=k.table_name AND tc.table_schema=k.table_schema WHERE tc.constraint_type='PRIMARY KEY' AND tc.table_schema=c.table_schema AND tc.table_name=c.table_name AND k.column_name=c.column_name) THEN 1 ELSE 0 END AS pk FROM information_schema.columns c WHERE c.table_schema=${b(t.schema)} AND c.table_name=${b(t.name)} ORDER BY c.ordinal_position LIMIT ${limit(c.batchSizes?.columns, 250)} OFFSET ${offset}`,
    )
  function read(
    t: Table,
    fields: string[],
    filters: Filter[],
    sort: Sort[],
    offset: number,
    size: number,
  ) {
    return build((b) => {
      const conditions = filters.map((f) => {
        if (!['=', '<>', '>', '<', '>=', '<=', 'LIKE', 'IS NULL', 'IS NOT NULL'].includes(f.op))
          throw Error(l.invalidOperator)
        return id(f.column) + ' ' + f.op + (f.op.startsWith('IS ') ? '' : ' ' + b(f.value))
      })
      return (
        'SELECT ' +
        fields.map(id).join(', ') +
        ' FROM ' +
        table(t) +
        (conditions.length ? ' WHERE ' + conditions.join(' AND ') : '') +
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
  return { id, table, tables, columns, read, write, details }
}
