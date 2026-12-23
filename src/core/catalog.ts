import type { dialect, Table } from '../dialects/sql'
import type { Preload } from '../features/preload'
import { normalize, transport } from '../transport'
import type { CatalogSnapshot, Statement } from '../types'
import { plainColumns, type snapshotStore, takeSnapshot } from './snapshot'
import type { Context } from './ui'
/** What one element keeps in memory for one connection, also while another view is shown. */
export class Session extends Map<string, string> {
  /** The table list, loading or complete, so that the next view can show it at once. */
  listing?: ReturnType<typeof createListing>
  private unsettled = false
  /** The host's catalog store, if it has one. */
  store?: ReturnType<typeof snapshotStore>
  /** The next list starts without the stored one. */
  bypass = false
  /** Requests on their way that may change the schema. Nothing is stored meanwhile. */
  changing = 0
  /** The schema may have changed, so the next view reads the list and the columns again. */
  forget(bypass = false) {
    this.bypass ||= bypass
    const { listing } = this
    this.listing = undefined
    listing?.release()
  }
  /** Sends a request that may change the schema. It may be applied even when it fails. */
  async change<T>(signal: AbortSignal, send: () => Promise<T>) {
    this.forget(true)
    this.store?.clear()
    this.changing++
    try {
      return await send()
    } finally {
      this.changing--
      // The server may still be working on a cancelled request, so the next list is not kept.
      // One that was started meanwhile is forgotten here.
      this.unsettled = signal.aborted && !this.listing
      this.forget()
    }
  }
  /** The kept list, or a new one unless that has failed. */
  list(create: () => NonNullable<Session['listing']>) {
    if (this.listing && this.listing.status !== 'failed') return this.listing
    const listing = create()
    this.listing = this.unsettled ? undefined : listing
    this.unsettled = false
    return listing
  }
  override clear() {
    this.forget()
    this.bypass = false
    super.clear()
  }
}
export function setDiskUsage(state: Session, enabled: boolean) {
  if (enabled !== (state.get('diskUsage') === 'true')) state.forget()
  state.set('diskUsage', String(enabled))
}
// Bounds memory on databases with thousands of tables.
export const columnLimit = 200
/** Loads rows once per key and keeps the most recently used entries. Empty results are not kept. */
export async function cached<K>(
  cache: Map<K, unknown[][]>,
  key: K,
  load: (key: K) => Promise<unknown[][]>,
  limit = columnLimit,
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
export const columnFields = [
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
 * Lists the tables page by page. `tables` is updated in place, and tables listed earlier stay
 * the same objects, so they can be selected, cached or shown meanwhile. The list outlives the
 * view that started it, unless the session forgets it, and `open` hands it to each next view.
 */
function createListing(ctx: Context, db: ReturnType<typeof dialect>, batch: number) {
  const { state, config, i18n } = ctx
  const controller = new AbortController()
  const { signal } = controller
  const send = transport(config, signal)
  // The view that shows the list, or what is left of the one that showed it last.
  let view: Pick<Context, 'signal' | 'fail'> = ctx
  const sized = state.get('diskUsage') === 'true'
  const tables: Relation[] = []
  // Columns of recently opened tables. Row data is never kept.
  const columns = new Map<Relation, unknown[][]>()
  // Tables whose columns were requested ahead of time, which caps those requests.
  const preloaded = new Set<Relation>()
  const listeners: ((grown: boolean) => void)[] = []
  // Shown from the host's store, until the whole list confirms it.
  let unconfirmed = false
  // Columns that came from the store. A view that shows them checks them before it writes.
  const stored = new WeakSet<unknown[][]>()
  // Stored tables that no list holds, for a store that left a long list out.
  let aside: Relation[] = []
  // Opened tables, the latest first, whose columns the store keeps.
  let recent: Relation[] = []
  let saving: ReturnType<typeof setTimeout> | undefined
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
  /** Every table that is listed or may be shown. */
  const index = () =>
    new Map([...aside, ...(pinned ? [pinned] : []), ...tables].map((t) => [identity(t), t]))
  function merge(rows: unknown[][]) {
    const known = index()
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
      return queries(send).all(make, batch, max, rows, () => page(() => rows))
    }
    if (!sized) return pages(db.tables, paged)
    const { sizedCatalog } = await import('../features/disk')
    return sizedCatalog({ config, i18n, signal }, db, pages, paged)
  }
  async function list() {
    let partial: () => unknown[][] = () => []
    try {
      const rows = await load((rows) => {
        partial = rows
        if (tables.length) return
        merge(rows())
        firstPage()
      })
      signal.throwIfAborted()
      merge(rows)
      if (unconfirmed) confirmList()
      state.bypass = true
      change('complete', true)
      save()
      firstPage()
      return true
    } catch (error) {
      // Before the first page the caller reports the failure.
      refuse(error)
      // A list that never arrived has failed too, so that the next view starts it again.
      // With a stored list on screen, `ready` has resolved and cannot report it.
      if (!tables.length && !unconfirmed) status = 'failed'
      else if (!signal.aborted) {
        const rows = partial()
        const grown = rows.length > tables.length
        if (grown) merge(rows)
        change('failed', grown)
        view.fail(error)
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
  /** Drops what is kept for tables that the stored list had and the real one lacks. */
  function confirmList() {
    unconfirmed = false
    aside = []
    const listed = new Set(tables)
    for (const table of columns.keys()) if (!listed.has(table)) columns.delete(table)
  }
  /** Stores a complete list and the columns of recently opened tables, once changes pause. */
  function save() {
    if (!state.store) return
    clearTimeout(saving)
    saving = setTimeout(() => {
      // A forgotten list may belong to a changed schema or another connection.
      if (status !== 'complete' || state.listing !== listing || state.changing) return
      state.store?.save(takeSnapshot(tables, recent, columns))
    }, 500)
  }
  /** Shows the stored catalog at once, unless the real one has arrived first. */
  function restore(snapshot: CatalogSnapshot) {
    if (signal.aborted || tables.length || status !== 'loading') return
    unconfirmed = true
    merge(snapshot.tables)
    const known = index()
    const find = (schema: string, name: string) => {
      const id = identity({ schema, name })
      let table = known.get(id)
      // Without a stored list, the opened tables wait aside for the real one.
      if (!table && !tables.length) {
        table = relation([schema, name, ''])
        known.set(id, table)
        aside.push(table)
      }
      return table
    }
    const { last } = snapshot
    const open = last && find(last[0], last[1])
    if (last && open) {
      if (!tables.length) Object.assign(open, relation(last))
      pinned ??= open
      recent = [open]
      if (!state.has('table')) {
        state.set('table', config.dialect === 'postgresql' ? db.table(open) : open.name)
        state.set('last', JSON.stringify({ schema: open.schema, name: open.name, late: false }))
      }
    }
    for (const { schema, name, rows } of snapshot.columns) {
      const table = find(schema, name)
      if (!table) continue
      columns.set(table, rows)
      stored.add(rows)
      if (!recent.includes(table)) recent.push(table)
    }
    if (tables.length || open) firstPage()
    else unconfirmed = false
  }
  // The request for the list goes out first, so a slow store delays nothing.
  whole = list()
  if (!state.bypass) state.store?.load(restore)
  let opened = false
  const listing = {
    get status() {
      return status
    },
    /** Stops loading a forgotten list once no view shows it. */
    release() {
      if (view.signal.aborted && state.listing !== listing) controller.abort()
    },
    open(next: Context) {
      view = next
      const reused = opened && (tables.length > 0 || status !== 'loading')
      opened = true
      if (status === 'waiting') status = 'loading'
      next.signal.addEventListener('abort', () => {
        listeners.length = 0
        // Lets go of the elements of the view that was left.
        view = { signal: next.signal, fail() {} }
        listing.release()
      })
      let preload: Preload | undefined
      let loading: Promise<void> | undefined
      // A view that was left must not act on what arrives later.
      const current = (listed: boolean) => listed && !next.signal.aborted
      /** Resolves once every table is listed, or with false when that fails. */
      const every = () => {
        if (status === 'failed') retry()
        if (status === 'loading') change('waiting')
        return whole.then(current)
      }
      return {
        tables,
        columns,
        preloaded,
        /** False once the schema may have changed, so that nothing more is kept here. */
        get kept() {
          return state.listing === listing
        },
        /** Call when rows are shown. Reads the columns of visible tables in the background. */
        preload() {
          if (next.config.features?.columnPreload === false) return
          loading ??= import('../features/preload').then(
            (module) => {
              if (!next.signal.aborted) preload = module.preloader(next, this)
              preload?.schedule()
            },
            // This only saves time.
            () => {},
          )
          preload?.schedule()
        },
        /** Call before opening a table, which goes before reading ahead. */
        yieldTo: (table: Relation) => preload?.yieldTo(table),
        /** The normal read, or an answer already on its way if that arrives first. */
        race: (table: Relation, read: Promise<unknown[][]>) =>
          preload ? preload.race(table, read) : read,
        /** Whether the list on screen comes from the store. */
        get unconfirmed() {
          return unconfirmed
        },
        /** Whether nothing was listed before this view. */
        fresh: !reused,
        get status() {
          return status
        },
        /** Settles with the first page and rejects when that fails. Later failures use `ctx.fail`. */
        get ready() {
          return ready.then(() => next.signal.throwIfAborted())
        },
        retry,
        /** Starts a failed list again. */
        whole: every,
        /**
         * Checks what a view took from the store, and says whether the table may be written to.
         * `outdated` gets the real columns when `shown` differs from them, and none when the
         * table is gone or of another kind.
         */
        verify(
          table: Relation,
          shown: unknown[][],
          read: () => Promise<unknown[][]>,
          outdated: (rows: unknown[][]) => void,
        ) {
          const { view, base } = table
          const sure = !unconfirmed
          const replaced = () =>
            table.view !== view || table.base !== base || !tables.includes(table)
          let listed = false
          if (!sure)
            listeners.push(() => {
              if (listed || unconfirmed) return
              listed = true
              if (replaced()) outdated([])
            })
          async function compare() {
            if (!stored.has(shown)) return true
            const rows = await read()
            const same = JSON.stringify(plainColumns(rows)) === JSON.stringify(shown)
            if (rows.length) columns.set(table, rows)
            else columns.delete(table)
            save()
            if (!same) outdated(rows)
            return same
          }
          let pending: Promise<boolean> | undefined
          const check = () =>
            // A failed read is tried again by the next action.
            (pending ??= compare().catch((error) => {
              pending = undefined
              throw error
            }))
          check().catch(() => {})
          return {
            /** Settles with false when stored columns explain a failed read of the rows. */
            holds: () => check().catch(() => true),
            /** Resolves with false when nothing may be written, after waiting as needed. */
            confirm: async () => (await check()) && (sure || ((await every()) && !replaced())),
          }
        },
        /** The tables that may be dropped or truncated: a stored list alone does not count. */
        async confirmed(targets: Table[]) {
          if (!unconfirmed) return targets
          if (!(await every())) return []
          return targets.filter((target) => tables.some((t) => t === target && t.base))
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
          if (pinned && same(pinned, table)) return pinned
          try {
            const rows = await queries(next.send).read(db.tables(0, 1, '', table), catalogFields)
            const found = rows.map(relation).find((t) => same(t, table))
            if (!found) return
            pinned = tables.find((t) => same(t, table)) ?? found
            return pinned
          } catch {
            // The list still finds it.
          }
        },
        /** Records the open table, so that the next visit can read it early. */
        remember(table: Relation) {
          const { schema, name } = table
          recent = [table, ...recent.filter((t) => t !== table)]
          save()
          const late = !tables.slice(0, batch).some((t) => t.schema === schema && t.name === name)
          state.set('last', JSON.stringify({ schema, name, late }))
        },
        completion(table: Table, columns: string[]) {
          shown = { table: table.name, columns }
          saveNames()
          save()
        },
        /** A failed read may mean that the table changed outside Parker. */
        drop(table: Relation) {
          // Requests cancelled by leaving the view say nothing about the table.
          if (next.signal.aborted) return
          columns.delete(table)
          save()
        },
        /** Reloads for a table without columns that an earlier view listed: it may be gone. */
        vanished() {
          // A reload would close a dialog opened in the meantime.
          if (!reused || next.root.querySelector('dialog[open]')) return false
          state.forget(true)
          next.refresh()
          return true
        },
      }
    },
  }
  return listing
}

/** Shows the list that the session kept, or starts a new one. */
export function openCatalog(ctx: Context, db: ReturnType<typeof dialect>, batch: number) {
  return ctx.state.list(() => createListing(ctx, db, batch)).open(ctx)
}
export type Catalog = ReturnType<typeof openCatalog>
