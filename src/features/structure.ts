import { gridSkeleton } from '../components/grid'
import { bar, button, type Context, el } from '../core/ui'
import { fieldFromColumn } from '../dialects/fields'
import { showCreate } from '../dialects/mysql-structure'
import { dialect, limit, type Table } from '../dialects/sql'
import { catalogSection, preview, type Section } from '../dialects/structure'
import { labels } from '../messages'
import { sqlLabels } from '../messages/sql'
import type { Statement } from '../types'

export async function inspect(
  ctx: Context,
  t: Table,
  meta: unknown[][],
  content: HTMLElement,
  columnsCard: HTMLElement,
  tools: HTMLElement,
  query: (
    statement: Statement,
    names: string[],
  ) => Promise<{ columns: string[]; rows: unknown[][] }>,
  navigate: (target: Table) => (() => void) | undefined,
  // MariaDB has to open every table to find incoming references.
  deferReferences: boolean,
) {
  const db = dialect(ctx.config)
  const pg = ctx.config.dialect === 'postgresql'
  const l = labels(ctx.config, sqlLabels)
  const batches = ctx.config.batchSizes
  const { number } = ctx.i18n
  function report(error: unknown) {
    ctx.config.onError?.(error instanceof Error ? error : new Error(l.requestFailed), {
      operation: 'structure',
    })
  }
  function placeholder(rows = 2, columns = 2, step = 42) {
    const panel = el('div')
    panel.setAttribute('role', 'status')
    panel.append(el('span', l.loading, 'sr'), gridSkeleton(rows, columns, step))
    return panel
  }
  function card(title: string, rows?: number, columns?: number, step?: number) {
    const section = el('section', '', 'card')
    section.setAttribute('aria-label', title)
    section.append(bar(el('strong', title)), placeholder(rows, columns, step))
    content.append(section)
    return section
  }
  function entry(key: Section, row: unknown[]) {
    const [first, second, third, cmd, using, check] = row
    const line = el('div', '', 'catalog-entry')
    const code = (value: unknown) => el('code', String(value))
    if (key === 'rowSecurity') {
      line.append(el('strong', Number(first) ? l.rlsEnabled : l.rlsDisabled))
      if (Number(second)) line.append(l.rlsForced)
    } else if (key === 'referencedBy') {
      const name = first + '.' + second
      const action = navigate({ schema: String(first), name: String(second) })
      line.append(action ? button(name, action) : code(name), code(third))
    } else if (key === 'policies') {
      line.append(el('strong', String(first)), code(`${second} · ${cmd} TO ${third}`))
      if (using != null) line.append(code('USING (' + using + ')'))
      if (check != null) line.append(code('WITH CHECK (' + check + ')'))
    } else {
      if (key === 'indexes') line.append(el('small', String(third)))
      line.append(el('strong', String(first), 'mono'), code(second))
    }
    return line
  }
  // Opening the table already loaded everything except exact types and generation details.
  function showColumns(rows: unknown[][], pending = false) {
    const details = new Map(rows.map((row) => [row[0], row]))
    const wrap = el('div', '', 'catalog-columns')
    const table = el('table')
    table.setAttribute('aria-label', l.columns)
    const head = table.createTHead().insertRow()
    for (const text of [l.column, l.type, l.constraints, l.defaultValue, l.generated])
      head.append(el('th', text))
    const body = table.createTBody()
    const columns = meta.map((row) => {
      const field = fieldFromColumn(row)
      const ref = field.reference
      const detail = details.get(field.name)
      const type = detail?.[1] ?? (pg ? row[1] : (row[5] ?? row[1]))
      const generation = detail?.[2]
      const tr = body.insertRow()
      const copy = button(
        field.name,
        () =>
          ctx.run(async () => {
            await navigator.clipboard.writeText(field.name)
            copy.title = l.copied
          }),
        'mono',
      )
      copy.title = l.copyColumn
      tr.insertCell().append(copy)
      tr.insertCell().textContent = String(type)
      const flags = tr.insertCell()
      if (field.primary) flags.append(el('strong', 'PK'))
      if (ref) flags.append(el('strong', `FK → ${ref.schema}.${ref.name}.${ref.key}`))
      flags.append(el('span', field.nullable ? l.nullable : 'NOT NULL'))
      tr.insertCell().textContent = String(field.fallback ?? '—')
      tr.insertCell().textContent = String(
        generation ??
          (field.automatic && pending
            ? '…'
            : field.automatic && !field.fallback
              ? l.automatic
              : '—'),
      )
      return [field.name, type, row[2], field.fallback, generation]
    })
    wrap.append(table)
    columnsCard.lastElementChild?.replaceWith(wrap)
    return columns.every((row) => details.has(row[0])) ? columns : undefined
  }
  async function load(key: Section, section: HTMLElement) {
    const size = limit(
      key === 'indexes' ? batches?.indexes : key === 'columns' ? batches?.columns : batches?.fks,
      250,
    )
    const { fields, statement, format } = catalogSection(db, ctx.config.dialect, t, key, size)
    const raw: unknown[][] = []
    try {
      while (ctx.main.contains(content)) {
        const page = await query(statement(raw.length), fields)
        const positions = fields.map((name) => page.columns.indexOf(name))
        if (page.rows.length && positions.includes(-1)) throw Error(l.unavailable)
        for (const row of page.rows) raw.push(positions.map((i) => row[i]))
        if (page.rows.length < size) break
      }
      if (!ctx.main.contains(content)) return
      const rows = format(raw)
      if (key === 'columns') return showColumns(rows)
      const heading = bar(el('strong', l[key]))
      if (key !== 'rowSecurity') heading.append(el('span', number(rows.length)))
      section.replaceChildren(heading, ...rows.map((row) => entry(key, row)))
      if (!rows.length)
        section.append(
          el(
            'p',
            key === 'policies' ? l.noPolicies : key === 'rowSecurity' ? l.unavailable : l.noEntries,
          ),
        )
      return rows
    } catch (error) {
      if (!ctx.main.contains(content) || ctx.signal.aborted) return
      if (key === 'columns') showColumns([])
      else section.lastElementChild?.replaceWith(el('p', l.unavailable))
      report(error)
    }
  }
  showColumns([], true)
  const constraintsCard = card(l.constraints)
  const indexesCard = card(l.indexes)
  tools.append(
    button(l.constraints, () => constraintsCard.scrollIntoView({ block: 'nearest' })),
    button(l.indexes, () => indexesCard.scrollIntoView({ block: 'nearest' })),
  )
  const references = card(l.referencedBy)
  const security = pg && card(l.rowSecurity)
  const policies = pg && card(l.policies)
  const ddl = card(l.ddlPreview, 6, 1, 20)
  // MySQL-family metadata is complete unless a column is generated.
  const columns =
    pg || meta.some((row) => fieldFromColumn(row).automatic)
      ? await load('columns', columnsCard)
      : undefined
  const constraints = await load('constraints', constraintsCard)
  const indexes = await load('indexes', indexesCard)
  if (deferReferences) {
    const note = el('p', l.slowReferences + ' ')
    note.append(
      button(l.findReferences, () => {
        note.replaceWith(placeholder())
        ctx.run(async () => {
          await load('referencedBy', references)
        })
      }),
    )
    references.lastElementChild?.replaceWith(note)
  } else await load('referencedBy', references)
  if (!ctx.main.contains(content)) return
  let text: unknown
  if (security && policies) {
    await load('rowSecurity', security)
    await load('policies', policies)
    if (columns && constraints && indexes) text = preview(db, t, columns, constraints, indexes)
  } else {
    try {
      const result = await query(showCreate(db, t), ['Table', 'Create Table'])
      const index = result.columns.findIndex((name) => name.toLowerCase() === 'create table')
      text = result.rows[0]?.[index < 0 ? 1 : index]
    } catch (error) {
      if (ctx.main.contains(content) && !ctx.signal.aborted) report(error)
    }
  }
  if (ctx.main.contains(content))
    ddl.lastElementChild?.replaceWith(
      typeof text === 'string' ? el('pre', text) : el('p', l.unavailable),
    )
}
