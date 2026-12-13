import type { Table } from './sql'

export type Reference = Table & { key: string }
export type Field = {
  name: string
  type: string
  primary: boolean
  nullable: boolean
  fallback: unknown
  automatic: boolean
  choices?: string[]
  reference?: Reference
}

// Append to the five catalog fields understood by older host adapters.
export function editorColumns(pg: boolean) {
  return pg
    ? `
    c.udt_name AS native_type,
    (c.is_identity='YES' OR c.is_generated='ALWAYS')::int AS automatic,
    (SELECT json_agg(e.enumlabel ORDER BY e.enumsortorder)::text
      FROM pg_catalog.pg_type ty JOIN pg_catalog.pg_namespace ns ON ns.oid=ty.typnamespace
      JOIN pg_catalog.pg_enum e ON e.enumtypid=ty.oid
      WHERE ns.nspname=c.udt_schema AND ty.typname=c.udt_name) AS enum_values,
    (SELECT json_build_array(dstns.nspname,dst.relname,dstcol.attname)::text
      FROM pg_catalog.pg_constraint fk
      JOIN pg_catalog.pg_class src ON src.oid=fk.conrelid
      JOIN pg_catalog.pg_namespace srcns ON srcns.oid=src.relnamespace
      JOIN pg_catalog.pg_attribute srccol ON srccol.attrelid=src.oid AND srccol.attnum=fk.conkey[1]
      JOIN pg_catalog.pg_class dst ON dst.oid=fk.confrelid
      JOIN pg_catalog.pg_namespace dstns ON dstns.oid=dst.relnamespace
      JOIN pg_catalog.pg_attribute dstcol ON dstcol.attrelid=dst.oid AND dstcol.attnum=fk.confkey[1]
      WHERE fk.contype='f' AND cardinality(fk.conkey)=1 AND srcns.nspname=c.table_schema
        AND src.relname=c.table_name AND srccol.attname=c.column_name
      ORDER BY fk.oid LIMIT 1) AS reference_info`
    : `
    c.column_type AS native_type,
    (c.extra LIKE '%auto_increment%' OR c.extra LIKE '%STORED GENERATED%' OR c.extra LIKE '%VIRTUAL GENERATED%') AS automatic,
    NULL AS enum_values,
    (SELECT JSON_ARRAY(fk.referenced_table_schema,fk.referenced_table_name,fk.referenced_column_name)
      FROM information_schema.key_column_usage fk
      WHERE fk.table_schema=c.table_schema AND fk.table_name=c.table_name AND fk.column_name=c.column_name
        AND fk.referenced_table_name IS NOT NULL AND fk.ordinal_position=1 AND NOT EXISTS
        (SELECT 1 FROM information_schema.key_column_usage other_key
          WHERE other_key.table_schema=fk.table_schema AND other_key.table_name=fk.table_name
            AND other_key.constraint_name=fk.constraint_name AND other_key.ordinal_position>1)
      ORDER BY fk.constraint_name LIMIT 1) AS reference_info`
}

function list(value: unknown): string[] | undefined {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return
    }
  }
  if (Array.isArray(value) && value.length && value.every((item) => typeof item === 'string'))
    return value
}

export function fieldFromColumn([
  raw,
  dtype,
  nullable,
  fallback,
  pk,
  native,
  auto,
  enums,
  target,
]: unknown[]): Field {
  const name = String(raw)
  let type = String(dtype).toLowerCase()
  const ref = list(target)
  const choices =
    list(enums) ??
    (type === 'enum' && typeof native === 'string'
      ? Array.from(native.matchAll(/'((?:''|[^'])*)'/g), (match) => match[1].replaceAll("''", "'"))
      : undefined)
  if (choices?.length) type = 'enum'
  if (native === 'tinyint(1)') type = 'boolean'
  if (native === 'uuid') type = 'uuid'
  return {
    name,
    type,
    primary: Number(pk) === 1,
    nullable: nullable === 'YES',
    fallback,
    automatic: Number(auto) === 1 || /^nextval\(/i.test(String(fallback)),
    choices: choices?.length ? choices : undefined,
    reference:
      ref?.length === 3 && ref.every((s) => s && !s.includes('\0'))
        ? { schema: ref[0], name: ref[1], key: ref[2] }
        : undefined,
  }
}

// A PostgreSQL array parameter is a value, never part of the SQL text.
export function arrayParameter(items: (string | null)[]) {
  return (
    '{' +
    items
      .map((item) => (item === null ? 'NULL' : '"' + item.replace(/["\\]/g, '\\$&') + '"'))
      .join(',') +
    '}'
  )
}
