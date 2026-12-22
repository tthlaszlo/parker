import type { dialect, Table } from '../dialects/sql'
import { labels } from '../messages'
import { normalize } from '../transport'
import type { Statement } from '../types'
import { button, type Context, el } from './ui'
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
  statement: Statement,
  batch: number,
  known?: Table,
) {
  const names = known ? columnFields : [...columnFields, 'owner_schema', 'owner_name']
  let pending: Promise<{ table: Table; rows: unknown[][] } | undefined> | undefined = queries(send)
    .read(statement, names)
    .then((rows) => {
      if (!rows.length) return
      if (known) return { table: known, rows }
      const [schema, name] = rows[0].slice(columnFields.length)
      if (typeof schema !== 'string' || typeof name !== 'string') return
      if (!rows.every((row) => row[9] === schema && row[10] === name)) return
      return { table: { schema, name }, rows: rows.map((row) => row.slice(0, 9)) }
    })
    .catch(() => undefined)
  /** Reads all columns, starting from the early page when it belongs to the table. */
  return async (
    table: Table,
    first: Table | undefined,
    load: (table: Table, rows?: unknown[][]) => Promise<unknown[][]>,
  ) => {
    const early = pending
    if (early && (known ? same(table, known) : table === first)) {
      const result = await early
      pending = undefined
      if (result && same(table, result.table))
        return result.rows.length < batch ? result.rows : load(table, result.rows)
    }
    return load(table)
  }
}

/** The last opened table, so that it can open before the catalog lists it. */
export function rememberTable(state: Context['state'], t: Relation) {
  state.set('last', JSON.stringify([t.schema, t.name, t.base ? 'BASE TABLE' : t.view && 'VIEW']))
}
export function lastTable(state: Context['state']) {
  const saved = state.get('last')
  if (!saved) return
  const [schema, name, kind] = JSON.parse(saved)
  return { schema, name, base: kind === 'BASE TABLE', view: kind === 'VIEW' } as Relation
}

/**
 * Resolves with the first catalog page and lists the rest in the background. `tables` is
 * updated in place, and entries listed earlier stay the same objects.
 */
export async function openCatalog(
  ctx: Context,
  db: ReturnType<typeof dialect>,
  batch: number,
  // Runs as the catalog is requested, not when it comes from the cache.
  requested: () => void,
) {
  const { state, signal, run, config } = ctx
  // Each catalog page costs the server a full listing, so later pages are large unless the host sets a size.
  const max = config.batchSizes?.tables ? batch : 100000
  function load(paged: (rows: () => unknown[][]) => void) {
    const pages = (make: (offset: number, size: number) => Statement, page: typeof paged) => {
      const rows: unknown[][] = []
      return queries(ctx.send).all(make, batch, max, rows, () => page(() => rows))
    }
    const listing =
      state.get('diskUsage') === 'true'
        ? import('../features/disk').then((disk) => disk.sizedCatalog(ctx, db, pages, paged))
        : pages(db.tables, paged)
    requested()
    return listing
  }
  const tables: Relation[] = []
  const listeners: (() => void)[] = []
  let complete = false,
    failed = false,
    pinned: Relation | undefined,
    current = Promise.resolve()
  const notify = () => {
    for (const listener of listeners) listener()
  }
  const relation = ([schema, name, kind, size]: unknown[]): Relation => ({
    schema: String(schema),
    name: String(name),
    size: state.get('diskUsage') === 'true' && typeof size === 'string' ? size : undefined,
    base: kind === 'BASE TABLE',
    view: kind === 'VIEW',
  })
  function merge(rows: unknown[][]) {
    const known = new Map((pinned ? [pinned, ...tables] : tables).map((t) => [identity(t), t]))
    tables.length = 0
    for (const row of rows) {
      const next = relation(row)
      const old = known.get(identity(next))
      tables.push(old ? Object.assign(old, next) : next)
    }
  }
  let first = () => {}
  const listed = new Promise<void>((resolve) => {
    first = resolve
  })
  function fill() {
    let partial: (() => unknown[][]) | undefined
    failed = false
    // A change that deletes this entry also keeps the list read before it out of the cache.
    state.set('catalog', '')
    current = load((rows) => {
      partial = rows
      if (tables.length) return
      merge(rows())
      first()
    }).then(
      (rows) => {
        signal.throwIfAborted()
        merge(rows)
        complete = true
        if (rows.length <= 2000 && state.has('catalog'))
          state.set('catalog', JSON.stringify({ time: Date.now(), rows }))
        notify()
      },
      (error) => {
        // Before the first page the caller reports the failure.
        if (!signal.aborted && tables.length) {
          const rows = partial?.() ?? []
          if (rows.length > tables.length) merge(rows)
          failed = true
          notify()
          run(() => Promise.reject(error))
        }
        throw error
      },
    )
    current.catch(() => {})
    notify()
    return current
  }
  const cached = JSON.parse(state.get('catalog') || 'null')
  if (cached && Date.now() - cached.time < 30000) {
    merge(cached.rows)
    complete = true
  } else await Promise.race([listed, fill()])
  let names: (() => void) | undefined
  listeners.push(() => {
    if (complete) names?.()
  })
  return {
    tables,
    /** False only when the complete list lacks the table. */
    has: (table: Table) => !complete || tables.some((t) => same(t, table)),
    /** Keeps the names the editor completes, also as the list grows. */
    completion(shown: Table, columns: string[]) {
      names = () => {
        const known = tables.map((t) => t.name)
        // A partial list adds to the previous names instead of replacing them.
        const previous = complete ? [] : JSON.parse(state.get('schema') ?? '{"names":[]}').names
        state.set(
          'schema',
          JSON.stringify({
            table: shown.name,
            columns,
            names: [...new Set([...previous, ...known])],
          }),
        )
      }
      names()
    },
    /** Redraws a list of the tables as it grows, keeping its place. */
    follow(list: HTMLElement, draw: (keep: string[]) => void) {
      listeners.push(() => redraw(list, draw))
    },
    get complete() {
      return complete
    },
    get failed() {
      return failed
    },
    listen(listener: () => void) {
      listeners.push(listener)
    },
    retry: fill,
    /** Settles once every table is listed. */
    whole: () => current,
    /**
     * The table to open when the listed pages do not contain the last one. An exact lookup
     * answers first for a remembered table. Otherwise this waits for the whole list.
     */
    async restore(
      send: Context['send'],
      lookup: (table: Table) => Statement,
      saved: Table | undefined,
      wanted: (table: Table) => boolean,
    ) {
      if (saved) {
        try {
          const rows = await queries(send).read(lookup(saved), catalogFields)
          const row = rows.find((r) => same(saved, relation(r)))
          if (row) {
            pinned = tables.find((t) => same(t, saved)) ?? relation(row)
            return pinned
          }
        } catch {
          // The list still finds it.
        }
      }
      await current.catch(() => {})
      return tables.find(wanted) ?? tables[0]
    },
  }
}
export type Catalog = Awaited<ReturnType<typeof openCatalog>>

/** Redraws without moving the visible rows or losing the focus. */
function redraw(list: HTMLElement, draw: (keep: string[]) => void) {
  const entry = (name: string) =>
    list.querySelector<HTMLElement>(`[data-table="${CSS.escape(name)}"]`)
  const { top, bottom } = list.getBoundingClientRect()
  const element = (list.getRootNode() as ShadowRoot).activeElement as HTMLElement | null
  const focused = element && list.contains(element) ? element : undefined
  const row = focused?.closest('.relation')?.querySelector<HTMLElement>('[data-table]') ?? focused
  const visible = (node: HTMLElement) => {
    const box = node.getBoundingClientRect()
    return box.bottom > top && box.top < bottom
  }
  // A focused row in view stays put, otherwise the first visible one.
  const anchor = list.scrollTop
    ? row?.dataset.table && visible(row)
      ? row
      : Array.from(list.querySelectorAll<HTMLElement>('[data-table]')).find(visible)
    : undefined
  const offset = anchor?.getBoundingClientRect().top ?? 0
  const names = [anchor?.dataset.table ?? '', row?.dataset.table ?? '']
  draw(names)
  const moved = entry(names[0])
  if (moved) list.scrollTop += moved.getBoundingClientRect().top - offset
  if (!focused) return
  const next = entry(names[1])
  const target = focused.tagName === 'INPUT' ? next?.parentElement?.querySelector('input') : next
  ;(target ?? focused).focus({ preventScroll: true })
}

/** Says that the list is still incomplete and offers a retry after a failure. */
export function listingNote({ config, run }: Context, catalog: Catalog) {
  if (catalog.complete) return []
  const l = labels(config, {})
  const note = el('div', '', 'listing')
  note.setAttribute('role', 'status')
  function update() {
    if (catalog.complete) return note.remove()
    if (!catalog.failed) return note.replaceChildren(el('span', l.listingTables))
    note.replaceChildren(
      el('span', l.partialTables),
      button(l.retryTables, () =>
        run(() => {
          // The catalog reports its own failures.
          void catalog.retry().catch(() => {})
        }),
      ),
    )
  }
  update()
  catalog.listen(update)
  return [note]
}

/**
 * Appends one row per item. Long lists are split into blocks, and only blocks near the
 * viewport hold rows, because scrolling stalls with hundreds of thousands of elements.
 */
export function appendRows<T>(
  list: HTMLElement,
  items: T[],
  row: (item: T) => HTMLElement,
  current: (item: T) => boolean,
) {
  if (items.length <= 500) {
    list.append(...items.map(row))
    return
  }
  const size = 100
  const blocks = new Map<Element, T[]>()
  const fill = (block: HTMLElement) => {
    if (block.firstChild) return
    block.style.height = ''
    block.replaceChildren(...(blocks.get(block) ?? []).map(row))
    // Observing again reports blocks that have already left the viewport.
    observer.unobserve(block)
    observer.observe(block)
  }
  let height = 0
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const block = target as HTMLElement
        if (isIntersecting) {
          fill(block)
        } else if (block.firstChild && !block.matches(':focus-within')) {
          block.style.height = block.offsetHeight + 'px'
          block.replaceChildren()
        }
      }
    },
    { root: list, rootMargin: '1500px 0px' },
  )
  for (let i = 0; i < items.length; i += size) {
    const part = items.slice(i, i + size)
    const block = document.createElement('div')
    block.className = 'block'
    blocks.set(block, part)
    list.append(block)
    // The first block gives the row height. The current row must exist to scroll to it.
    if (!i || part.some(current)) fill(block)
    if (!i) height = block.offsetHeight / size || 34
    if (!block.firstChild) block.style.height = height * part.length + 'px'
    observer.observe(block)
  }
  // Observers report a frame late, so fast scrolling fills the visible blocks before painting.
  const all = Array.from(blocks.keys()) as HTMLElement[]
  function scroll() {
    if (!all[0].isConnected) {
      observer.disconnect()
      list.removeEventListener('scroll', scroll)
      return
    }
    const { top, height: visible } = list.getBoundingClientRect()
    const offset = top - all[0].getBoundingClientRect().top
    const at = (y: number) => Math.max(0, Math.floor(y / (height * size)))
    all.slice(at(offset), offset + visible < 0 ? 0 : at(offset + visible) + 1).forEach(fill)
  }
  list.addEventListener('scroll', scroll)
}
