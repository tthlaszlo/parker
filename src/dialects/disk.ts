import type { Dialect } from '../types'
export function diskProjection(engine: Dialect) {
  const disk =
    engine === 'postgresql'
      ? "(SELECT pg_catalog.pg_total_relation_size(r.oid) FROM pg_catalog.pg_class r JOIN pg_catalog.pg_namespace n ON n.oid=r.relnamespace WHERE n.nspname=table_schema AND r.relname=table_name AND r.relkind='r')"
      : 'data_length + index_length'
  return `, CASE WHEN table_type = 'BASE TABLE' THEN ${disk} END AS disk_bytes` as const
}
