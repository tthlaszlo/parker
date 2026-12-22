import { type Catalog, columnFields, columnLimit, queries, type Relation } from '../core/catalog'
import type { Context } from '../core/ui'
import { dialect, limit, type Table } from '../dialects/sql'
import { transport } from '../transport'

/** Tables per request. */
const batch = 25
/** Tables per loaded schema, well under what the cache holds. */
const total = 100
/** Scrolling and typing must pause this long, so that only what is looked at gets read. */
const settle = 300
const fields = [...columnFields, 'owner_schema', 'owner_name', 'column_position', 'column_total']
const owner =
  ', c.table_schema AS owner_schema, c.table_name AS owner_name, c.ordinal_position AS column_position, COUNT(*) OVER () AS column_total'
const identity = (schema: unknown, name: unknown) => JSON.stringify([schema, name])

/**
 * One per-table column read for each table, so that none of them scans the whole catalog.
 * Starts with SELECT for hosts that accept nothing else.
 */
export function preloadStatement(db: ReturnType<typeof dialect>, tables: Table[]) {
  return db.build((bind) => {
    const reads = tables.map((t) => `(${db.columnSelect(bind, t, 0, owner)})`)
    return `SELECT * FROM (${reads.join(' UNION ALL ')}) AS preload`
  })
}

/**
 * Splits the answer into each table's columns, leaving out tables that are not complete.
 * Throws on anything unexpected, such as a host that drops fields.
 */
export function preloadedColumns<T extends Table>(rows: unknown[][], group: T[], full: number) {
  const parts = new Map(group.map((t) => [identity(t.schema, t.name), [] as unknown[][]]))
  for (const row of rows) {
    const part = parts.get(identity(row[9], row[10]))
    if (row.length !== fields.length || !part || !(Number(row[11]) > 0)) throw Error()
    part.push(row)
  }
  const found = new Map<T, unknown[][]>()
  for (const table of group) {
    const part = parts.get(identity(table.schema, table.name)) ?? []
    // A full page may continue, and a host may cut long results short.
    if (!part.length || part.length >= full || part.length !== Number(part[0][12])) continue
    part.sort((a, b) => Number(a[11]) - Number(b[11]))
    // MySQL widens the two flags in a union, which some hosts then return as text.
    found.set(
      table,
      part.map((row) =>
        row.slice(0, columnFields.length).map((v, i) => (i === 4 || i === 6 ? Number(v) : v)),
      ),
    )
  }
  return found
}

/** Keeps the answers as the least recently used entries, so they never push out opened ones. */
export function keepPreloaded<K>(
  cache: Map<K, unknown[][]>,
  found: Map<K, unknown[][]>,
  opened: Set<K> = new Set(),
) {
  const added = Array.from(found)
    .filter(([table]) => !opened.has(table) && !cache.has(table))
    .slice(0, Math.max(0, columnLimit - cache.size))
  const entries = [...added, ...cache]
  cache.clear()
  for (const [table, rows] of entries) cache.set(table, rows)
}

/**
 * Reads the columns of the tables visible in the sidebar with one request, so that opening one
 * needs only its rows. This only saves time: any failure or surprise is silent and ends it
 * until the session is reset.
 */
export function preloader(ctx: Context, catalog: Catalog) {
  const { config, root, side, main, signal, state } = ctx
  const list = side.querySelector<HTMLElement>('.list')
  const db = dialect(config)
  const { tables, columns: cache, preloaded } = catalog
  const full = limit(config.batchSizes?.columns, 250)
  const label = (t: Table) => (config.dialect === 'postgresql' ? db.table(t) : t.name)
  let names = new Map<string, Relation>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let flight:
    | {
        tables: Set<Relation>
        /** Opened by the user meanwhile, whose own read decides what is kept. */
        opened: Set<Relation>
        found: Promise<Map<Relation, unknown[][]>>
        controller: AbortController
      }
    | undefined

  /** The tables whose entries are on screen. */
  function visible() {
    if (!list || document.hidden) return []
    // Empty for a collapsed sidebar and for an element scrolled off the page.
    const box = list.getBoundingClientRect()
    const from = Math.max(box.top, 0)
    const to = Math.min(box.bottom, innerHeight)
    const shown = Array.from(list.querySelectorAll<HTMLElement>('[data-table]'))
      .filter((entry) => {
        const { top, bottom } = entry.getBoundingClientRect()
        return bottom > from && top < to
      })
      .map((entry) => entry.dataset.table ?? '')
    if (shown.some((name) => !names.has(name))) names = new Map(tables.map((t) => [label(t), t]))
    return shown.flatMap((name) => names.get(name) ?? [])
  }

  async function request(group: Relation[], signal: AbortSignal) {
    const { read } = queries(transport(config, signal))
    return preloadedColumns(await read(preloadStatement(db, group), fields), group, full)
  }

  function cancel() {
    if (!flight) return
    // Cancelled tables may be asked for again. A host that ignores the signal never answers.
    for (const table of flight.tables) preloaded.delete(table)
    flight.controller.abort()
  }

  async function run() {
    // A table being loaded schedules this again once its rows are shown.
    if (flight || signal.aborted || !catalog.kept || state.get('preload') === 'off') return
    if (main.querySelector('.table-loader, [aria-busy="true"]') || root.querySelector('.startup'))
      return
    const room = Math.min(batch, total - preloaded.size, columnLimit - cache.size)
    const group = visible()
      .filter((t) => !cache.has(t) && !preloaded.has(t))
      .slice(0, Math.max(0, room))
    if (!group.length) return
    for (const table of group) preloaded.add(table)
    const opened = new Set<Relation>()
    const controller = new AbortController()
    const found = request(group, controller.signal).then(
      (answer) => {
        // The schema may have changed while the request was on its way.
        if (!catalog.kept) return new Map<Relation, unknown[][]>()
        keepPreloaded(cache, answer, opened)
        return answer
      },
      () => {
        if (!controller.signal.aborted) state.set('preload', 'off')
        return new Map<Relation, unknown[][]>()
      },
    )
    flight = { tables: new Set(group), opened, found, controller }
    await found
    flight = undefined
    // More may be on screen than fits one request.
    schedule()
  }

  function schedule() {
    clearTimeout(timer)
    if (!signal.aborted) timer = setTimeout(() => run().catch(() => {}), settle)
  }

  if (list) {
    // Searching, filtering and a growing list redraw the entries.
    const redrawn = new MutationObserver(schedule)
    redrawn.observe(list, { childList: true, subtree: true })
    // Reports a sidebar that is shown again or scrolled into the viewport.
    const revealed = new IntersectionObserver(schedule)
    revealed.observe(list)
    list.addEventListener('scroll', schedule, { passive: true, signal })
    document.addEventListener('visibilitychange', schedule, { signal })
    signal.addEventListener('abort', () => {
      clearTimeout(timer)
      cancel()
      redrawn.disconnect()
      revealed.disconnect()
    })
  }

  return {
    schedule,
    /** Frees the connection for a table that the request on its way does not cover. */
    yieldTo(table: Relation) {
      if (!flight?.tables.has(table)) cancel()
    },
    race(table: Relation, normal: Promise<unknown[][]>) {
      if (!flight?.tables.has(table)) return normal
      flight.opened.add(table)
      const early = flight.found.then((found) => found.get(table) ?? Promise.reject())
      // When neither answers, the normal read reports why.
      return Promise.any([normal, early]).catch(() => normal)
    },
  }
}
export type Preload = ReturnType<typeof preloader>
