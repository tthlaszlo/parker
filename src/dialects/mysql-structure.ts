import type { dialect, Table } from './sql'

type Database = ReturnType<typeof dialect>

const keys = [
  'source_schema',
  'source_table',
  'cname',
  'kind',
  'part',
  'target_schema',
  'target_table',
  'target_column',
  'on_update',
  'on_delete',
  'clause',
]
export const mysqlNames = {
  columns: ['field', 'dtype', 'generation'],
  constraints: keys,
  referencedBy: keys,
  indexes: ['iname', 'kind', 'method', 'part', 'prefix_length', 'direction', 'expr'],
}
type Section = keyof typeof mysqlNames

export function mysqlQuery(
  db: Database,
  t: Table,
  key: Section,
  size: number,
  offset: number,
  maria: boolean,
  others = false,
) {
  return db.build((bind) => {
    const page = `LIMIT ${size} OFFSET ${offset}`
    // MariaDB opens every table for a joined view. DISTINCT keeps each filtered view separate.
    const view = (columns: string, name: string, filter: string) =>
      `LEFT JOIN (SELECT DISTINCT constraint_name,${columns} FROM information_schema.${name} WHERE ${filter})`
    if (key === 'columns')
      return `SELECT column_name AS field, column_type AS dtype,
      CASE WHEN extra LIKE '%auto_increment%' THEN 'AUTO_INCREMENT'
      WHEN NULLIF(generation_expression,'') IS NOT NULL THEN CONCAT('GENERATED ALWAYS AS (',generation_expression,') ',
        CASE WHEN extra LIKE '%VIRTUAL%' THEN 'VIRTUAL' ELSE 'STORED' END) END AS generation
      FROM information_schema.columns WHERE table_schema=${bind(t.schema)} AND table_name=${bind(t.name)}
      ORDER BY ordinal_position ${page}`
    if (key === 'indexes')
      return `SELECT index_name AS iname,
      CASE WHEN index_name='PRIMARY' THEN 'PRIMARY' WHEN non_unique=0 THEN 'UNIQUE' ELSE 'INDEX' END AS kind,
      index_type AS method,column_name AS part,sub_part AS prefix_length,collation AS direction,
      ${maria ? 'NULL' : 's.expression'} AS expr FROM information_schema.statistics s
      WHERE table_schema=${bind(t.schema)} AND table_name=${bind(t.name)} ORDER BY index_name,seq_in_index ${page}`
    if (key === 'referencedBy') {
      const fields = `SELECT k.table_schema AS source_schema,k.table_name AS source_table,k.constraint_name AS cname,
      'FOREIGN KEY' AS kind,k.column_name AS part,k.referenced_table_schema AS target_schema,
      k.referenced_table_name AS target_table,k.referenced_column_name AS target_column,
      r.update_rule AS on_update,r.delete_rule AS on_delete,NULL AS clause`
      const target = `WHERE k.referenced_table_schema=${bind(t.schema)} AND k.referenced_table_name=${bind(t.name)}`
      const match = `r ON r.constraint_schema=k.constraint_schema
        AND r.table_name=k.table_name AND r.constraint_name=k.constraint_name`
      const order = `ORDER BY k.table_schema,k.table_name,k.constraint_name,k.ordinal_position ${page}`
      if (!maria)
        return `${fields} FROM information_schema.key_column_usage k
      LEFT JOIN information_schema.referential_constraints ${match} ${target} ${order}`
      // MariaDB opens every table of every database unless a constant names the referencing one.
      // Its catalog ignores case, but servers can hold databases that differ only by case.
      const source = (column: string) =>
        others ? `BINARY ${column}<>${bind(t.schema)}` : `${column}=${bind(t.schema)}`
      return `${fields} FROM (SELECT * FROM information_schema.key_column_usage k
        ${target} AND ${source('k.table_schema')}) k
      ${view('constraint_schema,table_name,update_rule,delete_rule', 'referential_constraints', source('constraint_schema'))}
        ${match} ${order}`
    }
    const owned = (owner = 'constraint') =>
      `${owner}_schema=${bind(t.schema)} AND table_name=${bind(t.name)}`
    return `SELECT tc.table_schema AS source_schema,tc.table_name AS source_table,tc.constraint_name AS cname,
      tc.constraint_type AS kind,k.column_name AS part,k.referenced_table_schema AS target_schema,
      k.referenced_table_name AS target_table,k.referenced_column_name AS target_column,
      r.update_rule AS on_update,r.delete_rule AS on_delete,cc.check_clause AS clause
      FROM information_schema.table_constraints tc
      ${view('column_name,ordinal_position,referenced_table_schema,referenced_table_name,referenced_column_name', 'key_column_usage', owned('table'))} k
        ON k.constraint_name=tc.constraint_name AND tc.constraint_type<>'CHECK'
      ${view('update_rule,delete_rule', 'referential_constraints', owned())} r
        ON r.constraint_name=tc.constraint_name AND tc.constraint_type='FOREIGN KEY'
      ${view('check_clause', 'check_constraints', maria ? owned() : `constraint_schema=${bind(t.schema)}`)} cc
        ON cc.constraint_name=tc.constraint_name AND tc.constraint_type='CHECK'
      WHERE tc.table_schema=${bind(t.schema)} AND tc.table_name=${bind(t.name)}
      ORDER BY tc.constraint_type,tc.constraint_name,k.ordinal_position ${page}`
  })
}

// Group after pagination so a multi-column key can span batches without truncation.
export function mysqlDetails(db: Database, key: Section, rows: unknown[][]) {
  if (key === 'columns') return rows
  const groups = new Map<string, unknown[][]>()
  for (const row of rows) {
    const id = JSON.stringify(row.slice(0, key === 'indexes' ? 1 : 4))
    const group = groups.get(id)
    if (group) group.push(row)
    else groups.set(id, [row])
  }
  const quote = (value: unknown) => db.id(String(value))
  return Array.from(groups.values(), (group) => {
    if (key === 'indexes') {
      const [name, kind, method] = group[0]
      const parts = group.map(([, , , column, length, direction, expr]) => {
        const term = expr != null ? `(${expr})` : quote(column)
        return term + (length == null ? '' : `(${length})`) + (direction === 'D' ? ' DESC' : '')
      })
      return [name, `(${parts.join(', ')}) USING ${method}`, kind]
    }
    const [schema, table, name, kind, , ns, target, , update, remove, check] = group[0]
    const columns = (index: number) => group.map((row) => quote(row[index])).join(', ')
    let definition = kind === 'CHECK' ? `CHECK (${check})` : `${kind} (${columns(4)})`
    if (kind === 'FOREIGN KEY') {
      definition += ` REFERENCES ${quote(ns)}.${quote(target)} (${columns(7)})`
      if (update) definition += ` ON UPDATE ${update}`
      if (remove) definition += ` ON DELETE ${remove}`
    }
    return key === 'referencedBy' ? [schema, table, definition] : [name, definition]
  })
}

export function showCreate(db: Database, t: Table) {
  return { sql: `SHOW CREATE TABLE ${db.table(t)}` }
}
