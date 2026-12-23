import { labels } from '../messages'
import type { CatalogColumn, CatalogSnapshot, CatalogTable, Config } from '../types'
import type { Relation } from './catalog'

/** A longer list is not stored. */
const tableLimit = 20000
const recentLimit = 25
const rowLimit = 4096
const textLimit = 65536

const list = (value: unknown, max: number): value is unknown[] =>
  Array.isArray(value) && value.length <= max
// A NUL would pass for a parameter marker in generated SQL.
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= textLimit && !value.includes('\0')

function cell(value: unknown): CatalogColumn[number] | undefined {
  if (value === undefined || value === null) return null
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'boolean' || text(value) || Number.isFinite(value))
    return value as boolean | string | number
  if (list(value, rowLimit) && value.every(text)) return [...value]
}

/** A copy of column rows as plain JSON data, or nothing for anything Parker does not read. */
export function plainColumns(rows: unknown) {
  if (!list(rows, rowLimit) || !rows.length) return
  const copy: CatalogColumn[] = []
  for (const row of rows) {
    // Older hosts return the first five fields only.
    if (!list(row, 9) || row.length < 5) return
    // Hosts and reads differ in how they return the two flags.
    const cells = Array.from(row, (value, i) =>
      cell(i === 4 || i === 6 ? Number(value ?? 0) : value),
    )
    if (!text(cells[0]) || !cells[0] || cells.includes(undefined)) return
    copy.push(cells as CatalogColumn)
  }
  return copy
}

function table(value: unknown): CatalogTable {
  const copy = list(value, 3) ? Array.from(value) : []
  if (copy.length !== 3 || !copy.every(text) || !copy[1]) throw Error()
  return copy as CatalogTable
}

/** Stored data is untrusted input, so anything unexpected discards all of it. */
export function parseSnapshot(data: unknown): CatalogSnapshot | undefined {
  try {
    const { version, tables, last, columns } = data as CatalogSnapshot
    if (version !== 1 || !list(tables, tableLimit) || !list(columns, recentLimit)) return
    return {
      version,
      tables: Array.from(tables, table),
      last: last === undefined ? undefined : table(last),
      columns: Array.from(columns, (entry) => {
        const { schema, name } = entry
        const rows = plainColumns(entry.rows)
        if (!text(schema) || !text(name) || !name || !rows) throw Error()
        return { schema, name, rows }
      }),
    }
  } catch {
    return
  }
}

/** Takes a complete list. The next visit checks all of it again, so older columns may stay. */
export function takeSnapshot(
  tables: Relation[],
  recent: Relation[],
  columns: Map<Relation, unknown[][]>,
): CatalogSnapshot {
  const row = (t: Relation): CatalogTable => [
    t.schema,
    t.name,
    t.view ? 'VIEW' : t.base ? 'BASE TABLE' : '',
  ]
  const listed = new Set(tables)
  const opened = recent.filter((t) => listed.has(t)).slice(0, recentLimit)
  return {
    version: 1,
    tables: tables.length > tableLimit ? [] : tables.map(row),
    last: opened[0] && row(opened[0]),
    columns: opened.flatMap((t) => {
      const rows = plainColumns(columns.get(t))
      return rows ? [{ schema: t.schema, name: t.name, rows }] : []
    }),
  }
}

/** The host's store for this connection. Its failures are reported once and never thrown. */
export function snapshotStore(
  config: Config,
  state: Map<string, string>,
  fail: (reason: unknown) => void,
) {
  const store = config.catalogStore
  const { databaseId, dialect } = config
  // Without an ID, different databases would share one scope.
  if (!store || !databaseId) return
  const scope = () => ({ databaseId, dialect })
  function report() {
    if (state.has('catalogStorage')) return
    state.set('catalogStorage', 'failed')
    fail(Error(labels(config, {}).catalogStoreError))
  }
  function save(snapshot: CatalogSnapshot) {
    try {
      Promise.resolve(store?.save(scope(), snapshot)).catch(report)
    } catch {
      report()
    }
  }
  return {
    save,
    /** Replaces what is stored with nothing, before the schema changes. */
    clear: () => save({ version: 1, tables: [], columns: [] }),
    /** Answers at once for a synchronous store. Nothing waits for a slow one. */
    load(use: (snapshot: CatalogSnapshot) => void) {
      const read = (data: unknown) => {
        const snapshot = parseSnapshot(data)
        if (snapshot) use(snapshot)
      }
      try {
        const data = store.load(scope())
        const later = data as Promise<unknown> | undefined
        if (typeof later?.then === 'function') later.then(read).catch(report)
        else read(data)
      } catch {
        report()
      }
    },
  }
}
