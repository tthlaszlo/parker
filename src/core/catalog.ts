import type { dialect, Table } from '../dialects/sql'
import { normalize } from '../transport'
import type { Statement } from '../types'
import type { Context } from './ui'
export function setDiskUsage(state: Context['state'], enabled: boolean) {
  if (enabled !== (state.get('diskUsage') === 'true')) state.delete('catalog')
  state.set('diskUsage', String(enabled))
}
/** Loads rows once per key and keeps the most recently used entries. Empty results are not kept. */
export async function cached<K>(
  cache: Map<K, unknown[][]>,
  key: K,
  load: (key: K) => Promise<unknown[][]>,
  // Bounds memory on databases with thousands of tables.
  limit = 200,
) {
  const rows = cache.get(key) ?? (await load(key))
  cache.delete(key)
  if (rows.length) cache.set(key, rows)
  for (const oldest of cache.keys()) {
    if (cache.size <= limit) break
    cache.delete(oldest)
  }
  return rows
}
const catalogFields = ['ns', 'entity', 'kind', 'disk_bytes']
const columnFields = [
  'field',
  'dtype',
  'nullable',
  'default_value',
  'pk',
  'native_type',
  'automatic',
  'enum_values',
  'reference_info',
]

export function queries(send: Context['send']) {
  const inFlight = new Map<string, Promise<ReturnType<typeof normalize>>>()
  function query(statement: Statement, names?: string[]) {
    const key = JSON.stringify(statement)
    let task = inFlight.get(key)
    if (!task) {
      task = send({ type: 'query', ...statement })
        .then((result) => normalize(result, names))
        .finally(() => inFlight.delete(key))
      inFlight.set(key, task)
    }
    return task
  }
  async function read(statement: Statement, names: string[]) {
    const page = await query(statement, names)
    // Older callback hosts may return only the original five named catalog fields.
    const positions = names.map((name) => page.columns.indexOf(name))
    const reorder = positions[0] >= 0 && positions.some((position, i) => position !== i)
    return reorder ? page.rows.map((row) => positions.map((i) => row[i])) : page.rows
  }
  /** Appends pages to `rows`, continuing after the ones it already holds. */
  async function all(
    make: (offset: number, size: number) => Statement,
    batch: number,
    max = batch,
    rows: unknown[][] = [],
    paged?: () => void,
  ) {
    for (let size = rows.length ? max : batch; ; size = max) {
      const statement = make(rows.length, size)
      const names = statement.sql.includes('AS entity') ? catalogFields : columnFields
      const page = await read(statement, names)
      for (const row of page) rows.push(row)
      if (page.length < size) return rows
      paged?.()
    }
  }
  return { query, read, all }
}

export type Relation = Table & { view: boolean; base?: boolean; size?: string }
const same = (a: Table, b: Table) => a.schema === b.schema && a.name === b.name
const identity = (t: Table) => t.schema + '\0' + t.name

/**
 * Columns of the table that will probably open first, read while the catalog loads. Without
 * `known` the statement picks the table itself and must report it in two extra fields.
 * This only saves time, so every failure or surprise leaves the normal read to report it.
 */
export function earlyColumns(
  send: Context['send'],
  db: ReturnType<typeof dialect>,
  batch: number,
  known?: Table,
) {
  async function read() {
    const names = known ? columnFields : [...columnFields, 'owner_schema', 'owner_name']
    const rows = await queries(send).read(db.columns(known), names)
    if (known) return { table: known, rows }
    const at = columnFields.length
    const [schema, name] = rows[0].slice(at)
    if (typeof schema !== 'string' || typeof name !== 'string') return
    if (!rows.every((row) => row[at] === schema && row[at + 1] === name)) return
    return { table: { schema, name }, rows: rows.map((row) => row.slice(0, at)) }
  }
  let pending: ReturnType<typeof read> | undefined = read().catch(() => undefined)
  /** Reads all columns, starting from the early page when it belongs to the table. */
  return async (
    table: Table,
    first: Table | undefined,
    load: (table: Table, rows?: unknown[][]) => Promise<unknown[][]>,
  ) => {
    if (pending && (known ? same(table, known) : table === first)) {
      const early = await pending
      pending = undefined
      if (early?.rows.length && same(table, early.table))
        return early.rows.length < batch ? early.rows : load(table, early.rows)
    }
    return load(table)
  }
}

/** The last opened table, and whether the first catalog page left it out. */
export function lastTable(state: Context['state']): (Table & { late: boolean }) | undefined {
  return JSON.parse(state.get('last') ?? 'null') ?? undefined
}

/**
 * Lists the tables, from the cache or page by page. `tables` is updated in place, and tables
 * listed earlier stay the same objects, so they can be selected, cached or shown meanwhile.
 */
export function openCatalog(ctx: Context, db: ReturnType<typeof dialect>, batch: number) {
  const { state, signal, config } = ctx
  const sized = state.get('diskUsage') === 'true'
  const tables: Relation[] = []
  const listeners: ((grown: boolean) => void)[] = []
  // 'waiting' is 'loading' with an action held back until every table is listed.
  let status: 'loading' | 'waiting' | 'failed' | 'complete' = 'loading'
  // Opened by name before the list reached it.
  let pinned: Relation | undefined
  let shown: { table: string; columns: string[] } | undefined
  let whole = Promise.resolve(true)
  let firstPage = () => {}
  let refuse = (_error: unknown) => {}
  const ready = new Promise<void>((resolve, reject) => {
    firstPage = resolve
    refuse = reject
  })
  function change(next: typeof status, grown = false) {
    status = next
    if (grown) saveNames()
    for (const listener of listeners) listener(grown)
  }
  const relation = ([schema, name, kind, size]: unknown[]): Relation => ({
    schema: String(schema),
    name: String(name),
    size: sized && typeof size === 'string' ? size : undefined,
    base: kind === 'BASE TABLE',
    view: kind === 'VIEW',
  })
  function merge(rows: unknown[][]) {
    const known = new Map((pinned ? [pinned, ...tables] : tables).map((t) => [identity(t), t]))
    const listed = new Set<Relation>()
    for (const row of rows) {
      const next = relation(row)
      const id = identity(next)
      const table = Object.assign(known.get(id) ?? next, next)
      // A table created between two pages moves the last row of one onto the next.
      known.set(id, table)
      listed.add(table)
    }
    tables.length = 0
    for (const table of listed) tables.push(table)
  }
  async function load(paged: (rows: () => unknown[][]) => void) {
    // Each catalog page costs the server a full listing, so later pages are large unless the host sets a size.
    const max = config.batchSizes?.tables ? batch : 100000
    const pages = (make: (offset: number, size: number) => Statement, page: typeof paged) => {
      const rows: unknown[][] = []
      return queries(ctx.send).all(make, batch, max, rows, () => page(() => rows))
    }
    if (!sized) return pages(db.tables, paged)
    return (await import('../features/disk')).sizedCatalog(ctx, db, pages, paged)
  }
  async function list() {
    let partial: () => unknown[][] = () => []
    // A change that deletes this entry also keeps the list read before it out of the cache.
    state.set('catalog', '')
    try {
      const rows = await load((rows) => {
        partial = rows
        if (tables.length) return
        merge(rows())
        firstPage()
      })
      signal.throwIfAborted()
      merge(rows)
      if (rows.length <= 2000 && state.has('catalog'))
        state.set('catalog', JSON.stringify({ time: Date.now(), rows }))
      change('complete', true)
      firstPage()
      return true
    } catch (error) {
      // Before the first page the caller reports the failure.
      refuse(error)
      if (!signal.aborted && tables.length) {
        const rows = partial()
        const grown = rows.length > tables.length
        if (grown) merge(rows)
        change('failed', grown)
        ctx.fail(error)
      }
      return false
    }
  }
  function retry() {
    change('loading')
    whole = list()
  }
  /** Keeps the names the editor completes, also as the list grows. */
  function saveNames() {
    if (!shown) return
    const listed = tables.map((t) => t.name)
    // A partial list adds to the previous names instead of replacing them.
    const previous =
      status === 'complete' ? [] : JSON.parse(state.get('schema') ?? '{"names":[]}').names
    state.set('schema', JSON.stringify({ ...shown, names: [...new Set([...previous, ...listed])] }))
  }
  const cached = JSON.parse(state.get('catalog') || 'null')
  if (cached && Date.now() - cached.time < 30000) {
    merge(cached.rows)
    status = 'complete'
    firstPage()
  } else whole = list()
  return {
    tables,
    get status() {
      return status
    },
    /** Settles with the first page and rejects when that fails. Later failures use `ctx.fail`. */
    ready,
    retry,
    /** Resolves once every table is listed, or with false when that fails. Starts a failed list again. */
    whole() {
      if (status === 'failed') retry()
      if (status === 'loading') change('waiting')
      return whole
    },
    listen(listener: (grown: boolean) => void) {
      listeners.push(listener)
    },
    /** Whether the table is listed or may still be. MySQL and MariaDB list one database. */
    has: (table: Table) =>
      tables.some((t) => same(t, table)) ||
      (status !== 'complete' &&
        (config.dialect === 'postgresql' || tables[0]?.schema === table.schema)),
    /** Looks one table up without waiting for the list. */
    async find(table: Table) {
      try {
        const rows = await queries(ctx.send).read(db.tables(0, 1, '', table), catalogFields)
        const found = rows.map(relation).find((t) => same(t, table))
        if (!found) return
        pinned = tables.find((t) => same(t, table)) ?? found
        return pinned
      } catch {
        // The list still finds it.
      }
    },
    /** Records the open table, so that the next visit can read it early. */
    remember({ schema, name }: Relation) {
      const late = !tables.slice(0, batch).some((t) => t.schema === schema && t.name === name)
      state.set('last', JSON.stringify({ schema, name, late }))
    },
    completion(table: Table, columns: string[]) {
      shown = { table: table.name, columns }
      saveNames()
    },
  }
}
export type Catalog = ReturnType<typeof openCatalog>
