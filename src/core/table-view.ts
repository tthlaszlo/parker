import { labels } from '../messages'
import { sqlLabels } from '../messages/sql'
import { tool } from './icons'
import { bar, type Context, dialog, el, input, loading, show } from './ui'

/** The enum, role and policy groups below the PostgreSQL tables. */
export function objectSections(ctx: Context, query: ObjectQuery) {
  if (ctx.config.dialect !== 'postgresql') return []
  const l = labels(ctx.config, sqlLabels)
  return (['enums', 'roles', 'policies'] as const).map((kind) => {
    const section = el('details')
    section.append(el('summary', l[kind], 'group'))
    section.ontoggle = () => {
      if (!section.open || section.childElementCount > 1) return
      const pending = loading(ctx.i18n)
      section.append(pending)
      ctx.run(async () => {
        try {
          const { objectList } = await import('../features/objects')
          pending.replaceWith(await objectList(ctx, kind, query))
        } finally {
          pending.remove()
        }
      })
    }
    return section
  })
}
type ObjectQuery = Parameters<typeof import('../features/objects').objectList>[2]

export function columnsDialog(
  ctx: Context,
  anchor: HTMLElement,
  layout: string[],
  hidden: Set<string>,
  type: (name: string) => string,
  apply: (layout: string[], hidden: Set<string>) => Promise<void>,
) {
  const l = labels(ctx.config, sqlLabels)
  const form = el('div'),
    search = input(l.searchColumn),
    list = el('div', '', 'stack')
  form.append(search, list)
  const choices = layout.map((n) => {
    const check = input(n)
    check.type = 'checkbox'
    check.checked = !hidden.has(n)
    const row = bar(check, el('span', n, 'mono grow'), el('small', type(n)))
    const up = tool('previous', l.moveUp, () => {
      if (row.previousElementSibling) row.previousElementSibling.before(row)
    })
    const down = tool('next', l.moveDown, () => {
      if (row.nextElementSibling) row.nextElementSibling.after(row)
    })
    row.append(up, down)
    list.append(row)
    return { row, n, check }
  })
  search.oninput = () => {
    for (const { row, n } of choices)
      row.hidden = !n.toLowerCase().includes(search.value.toLowerCase())
  }
  dialog(
    ctx,
    l.columns,
    form,
    async () => {
      if (!choices.some((e) => e.check.checked)) throw Error(l.selectColumn)
      await apply(
        Array.from(list.children).flatMap((child) =>
          choices.filter((e) => e.row === child).map((e) => e.n),
        ),
        new Set(choices.filter((e) => !e.check.checked).map((e) => e.n)),
      )
    },
    l.apply,
    anchor,
  )
}

/** Long values are hidden until asked for. */
export const hiddenByDefault = (meta: unknown[][], keys: string[]) =>
  meta
    .filter(
      (r) =>
        !keys.includes(String(r[0])) &&
        /^(longtext|mediumtext|bytea|.*blob|jsonb?)$/i.test(String(r[1])),
    )
    .map((r) => String(r[0]))

/**
 * Takes over columns that differ from the ones on screen, keeping what the user arranged.
 * The arrays are updated in place, because the open view holds them.
 */
export function takeColumns(
  meta: unknown[][],
  fields: string[],
  keys: string[],
  next: unknown[][],
  layout: string[],
  hidden: Set<string>,
) {
  const names = next.map((r) => String(r[0]))
  const added = new Set(names.filter((name) => !fields.includes(name)))
  const moved = layout.some((name, i) => name !== fields[i])
  meta.splice(0, meta.length, ...next)
  fields.splice(0, fields.length, ...names)
  keys.splice(0, keys.length, ...next.filter((r) => Number(r[4]) === 1).map((r) => String(r[0])))
  const long = hiddenByDefault(meta, keys).filter((name) => added.has(name))
  const left = new Set([...hidden].filter((n) => names.includes(n)).concat(long))
  if (left.size === names.length) left.clear()
  return {
    layout: moved ? [...layout.filter((n) => names.includes(n)), ...added] : names,
    hidden: left,
  }
}

export type Picked = { columns: string[]; rows: unknown[][] }

/** The rows of a new read that hold what was selected before, unless several could be meant. */
export function reselect(columns: string[], rows: unknown[][], picked?: Picked) {
  const selected = new Set<number>()
  if (!picked) return selected
  const shared = picked.columns.flatMap((name, i) =>
    columns.includes(name) ? [[i, columns.indexOf(name)]] : [],
  )
  if (!shared.length) return selected
  const key = (row: unknown[], side: number) =>
    JSON.stringify(shared.map((pair) => show(row[pair[side]])))
  const found = new Map<string, number>()
  for (const [i, row] of rows.entries()) {
    const id = key(row, 1)
    found.set(id, found.has(id) ? -1 : i)
  }
  for (const previous of picked.rows) {
    const i = found.get(key(previous, 0)) ?? -1
    if (i >= 0) selected.add(i)
  }
  return selected
}

/**
 * Whether an action may go on. While it waits it says so, and it is given up once the user
 * does something else, so that no dialog opens out of the blue.
 */
export async function patiently(ctx: Context, ready: boolean | Promise<boolean>) {
  const { root, main, signal } = ctx
  const waiting = new AbortController()
  const note = el('div', labels(ctx.config, {}).waitingDetails, 'listing')
  note.setAttribute('role', 'status')
  let left = false
  const leave = () => {
    left = true
    note.remove()
  }
  for (const type of ['pointerdown', 'keydown'])
    root.addEventListener(type, leave, { capture: true, signal: waiting.signal })
  const timer = setTimeout(() => left || main.append(note), 200)
  try {
    return (await ready) && !left && !signal.aborted && !root.querySelector('dialog[open]')
  } finally {
    clearTimeout(timer)
    waiting.abort()
    note.remove()
  }
}

/** Column metadata of every table as JSON. */
export async function schemaSummary(
  tables: { schema: string; name: string; view: boolean }[],
  columns: (table: (typeof tables)[number]) => Promise<unknown[][]>,
) {
  const entries = []
  for (const table of tables) {
    entries.push({
      schema: table.schema,
      name: table.name,
      view: table.view,
      columns: (await columns(table)).map(([name, type, nullable, defaultValue, primary]) => ({
        name,
        type,
        nullable,
        defaultValue,
        primary: Number(primary) === 1,
      })),
    })
  }
  return JSON.stringify(entries, null, 2)
}
