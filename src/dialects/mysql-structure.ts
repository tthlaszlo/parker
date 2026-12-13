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
) {
  return db.build((bind) => {
    const schema = bind(t.schema)
    const name = bind(t.name)
    const page = `LIMIT ${size} OFFSET ${offset}`
    if (key === 'columns')
      return `SELECT column_name AS field, column_type AS dtype,
      CASE WHEN extra LIKE '%auto_increment%' THEN 'AUTO_INCREMENT'
      WHEN NULLIF(generation_expression,'') IS NOT NULL THEN CONCAT('GENERATED ALWAYS AS (',generation_expression,') ',
        CASE WHEN extra LIKE '%VIRTUAL%' THEN 'VIRTUAL' ELSE 'STORED' END) END AS generation
      FROM information_schema.columns WHERE table_schema=${schema} AND table_name=${name}
      ORDER BY ordinal_position ${page}`
    if (key === 'indexes')
      return `SELECT index_name AS iname,
      CASE WHEN index_name='PRIMARY' THEN 'PRIMARY' WHEN non_unique=0 THEN 'UNIQUE' ELSE 'INDEX' END AS kind,
      index_type AS method,column_name AS part,sub_part AS prefix_length,collation AS direction,
      ${maria ? 'NULL' : 's.expression'} AS expr FROM information_schema.statistics s
      WHERE table_schema=${schema} AND table_name=${name} ORDER BY index_name,seq_in_index ${page}`
    const incoming = key === 'referencedBy'
    return `SELECT tc.table_schema AS source_schema,tc.table_name AS source_table,tc.constraint_name AS cname,
      tc.constraint_type AS kind,k.column_name AS part,k.referenced_table_schema AS target_schema,
      k.referenced_table_name AS target_table,k.referenced_column_name AS target_column,
      r.update_rule AS on_update,r.delete_rule AS on_delete,cc.check_clause AS clause
      FROM information_schema.table_constraints tc
      LEFT JOIN information_schema.key_column_usage k ON k.constraint_schema=tc.constraint_schema
        AND k.table_name=tc.table_name AND k.constraint_name=tc.constraint_name AND tc.constraint_type<>'CHECK'
      LEFT JOIN information_schema.referential_constraints r ON r.constraint_schema=tc.constraint_schema
        AND r.table_name=tc.table_name AND r.constraint_name=tc.constraint_name AND tc.constraint_type='FOREIGN KEY'
      LEFT JOIN information_schema.check_constraints cc ON cc.constraint_schema=tc.constraint_schema
        AND cc.constraint_name=tc.constraint_name AND tc.constraint_type='CHECK' ${maria ? 'AND cc.table_name=tc.table_name' : ''}
      WHERE ${incoming ? `k.referenced_table_schema=${schema} AND k.referenced_table_name=${name} AND tc.constraint_type='FOREIGN KEY'` : `tc.table_schema=${schema} AND tc.table_name=${name}`}
      ORDER BY tc.table_schema,tc.table_name,tc.constraint_type,tc.constraint_name,k.ordinal_position ${page}`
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
