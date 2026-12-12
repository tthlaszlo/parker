import { grid } from '../components/grid'
import {
  bar,
  button,
  type Context,
  dialog,
  el,
  explorer,
  input,
  loading,
  select,
  show,
} from '../core/ui'
import { dialect, type Filter, limit, type Sort, type Table } from '../dialects/sql'
import { normalize } from '../transport'
import type { Statement } from '../types'
import type { SchemaAction } from './schema'
export async function mount(ctx: Context) {
  const { main, side, config: c, run, send, state } = ctx
  const db = dialect(c),
    size = limit(c.pageSize),
    flags = c.features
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
  async function all(make: (offset: number) => Statement, batch: number) {
    const rows: unknown[][] = []
    for (;;) {
      const statement = make(rows.length)
      const names = statement.sql.includes('AS entity')
        ? ['ns', 'entity', 'kind']
        : ['field', 'dtype', 'nullable', 'default_value', 'pk']
      const page = await query(statement, names)
      for (const row of page.rows) rows.push(row)
      if (page.rows.length < batch) return rows
    }
  }
  async function catalog(): Promise<unknown[][]> {
    const cached = state.get('catalog')
    if (cached) {
      const { time, rows } = JSON.parse(cached)
      if (Date.now() - time < 30000) return rows
    }
    const rows = await all(db.tables, limit(c.batchSizes?.tables, 250))
    if (rows.length <= 2000) state.set('catalog', JSON.stringify({ time: Date.now(), rows }))
    return rows
  }
  const tables = (await catalog()).map(([schema, name, kind]) => ({
    schema: String(schema),
    name: String(name),
    view: kind === 'VIEW',
  }))
  if (!main.querySelector('.loading')) return
  const label = (t: Table) => (c.dialect === 'postgresql' ? db.table(t) : t.name)
  const t = tables.find((x) => label(x) === state.get('table')) ?? tables[0]
  explorer(ctx, 'Tables', tables.map(label), t ? label(t) : '', (name) => {
    state.set('table', name)
    ctx.refresh()
  })
  const trail: string[] = JSON.parse(state.get('trail') ?? '[]')
  if (t && trail.at(-1) !== label(t)) {
    trail.push(label(t))
    state.set('trail', JSON.stringify(trail.slice(-25)))
  }
  if (trail.length > 1)
    side.append(
      button('Back', () => {
        trail.pop()
        state.set('table', trail.at(-1) ?? '')
        state.set('trail', JSON.stringify(trail))
        ctx.refresh()
      }),
    )
  const ddl = !flags?.readOnly && !flags?.schemaReadOnly && flags?.schemaEditor !== false
  const open = (statement: Statement) =>
    run(async () => {
      ;(await import('./console')).openConsole(ctx, statement)
    })
  const loadColumns = (table: Table) =>
    all((n) => db.columns(table, n), limit(c.batchSizes?.columns, 250))
  const schemaButton = (action: SchemaAction) =>
    button(action, () =>
      run(async () => {
        const { editSchema } = await import('./schema')
        editSchema(
          ctx,
          action,
          {
            tables,
            label,
            fields: async (source) =>
              source === t ? fields : (await loadColumns(source)).map((row) => String(row[0])),
          },
          t,
          fields,
          keys.length > 0,
        )
      }),
    )
  const meta = t ? await loadColumns(t) : []
  if (!main.querySelector('.loading')) return
  const fields = meta.map((r) => String(r[0])),
    keys = meta.filter((r) => Number(r[4]) === 1).map((r) => String(r[0]))
  if (ddl) side.append(schemaButton('Create table'))
  if (!t) {
    main.replaceChildren(el('p', 'No tables found.'))
    return
  }
  state.set('table', label(t))
  if (!fields.length) throw Error('No visible columns')
  state.set(
    'schema',
    JSON.stringify(Object.fromEntries(tables.map((a) => [a.name, a === t ? fields : []]))),
  )
  const editable = !flags?.readOnly && !t.view
  const pref = 'filters:' + label(t)
  let filters: Filter[] = JSON.parse(state.get(pref) ?? '[]'),
    sort: Sort[] = [],
    hidden = new Set(
      meta
        .filter(
          (r) =>
            !keys.includes(String(r[0])) &&
            /^(longtext|mediumtext|bytea|.*blob|jsonb?)$/i.test(String(r[1])),
        )
        .map((r) => String(r[0])),
    ),
    offset = 0
  if (hidden.size === fields.length) hidden.clear()
  async function render() {
    const pending = loading()
    main.replaceChildren(pending)
    const names = fields.filter((n) => !hidden.has(n) || keys.includes(n))
    const order = sort.concat(
      keys
        .filter((k) => !sort.some((s) => s.column === k))
        .map((column) => ({ column, desc: false })),
    )
    const statement = db.read(t, names, filters, order, offset, size + 1)
    const { columns, rows } = await query(statement, names)
    if (!main.contains(pending)) return
    const data = rows.slice(0, size)
    const visible = columns.filter((n) => !hidden.has(n))
    const selected = new Set<number>()
    const top = bar(
      el('strong', label(t)),
      button('Structure', structure),
      button('Filter' + (filters.length ? ' · ' + filters.length : ''), filter),
      button(hidden.size ? 'Columns · ' + hidden.size + ' hidden' : 'Columns', columnsDialog),
    )
    const count = el('span', data.length ? offset + 1 + '–' + (offset + data.length) : 'No rows')
    const prev = button('Previous', () => {
        offset = Math.max(0, offset - size)
        run(render)
      }),
      next = button('Next', () => {
        offset += size
        run(render)
      })
    prev.disabled = !offset
    next.disabled = rows.length <= size
    const footer = bar(count, el('span', '', 'grow'), prev, next)
    const identity = (i: number) =>
      Object.fromEntries(keys.map((k) => [k, data[i][columns.indexOf(k)]]))
    const execute = async (queries: Statement[]) => {
      if (queries.length === 1) await send({ type: 'query', ...queries[0] })
      else await send({ type: 'transaction', queries })
      ctx.config.onEvent?.('saved', { count: queries.length })
      await render()
    }
    function edit(index?: number, copy = false) {
      const can = editable && (index === undefined || copy || keys.length > 0)
      const form = el('div', '', 'stack')
      const entries = (index === undefined ? fields : columns).map((field, j) => {
        const original =
          index === undefined || (copy && keys.includes(field)) ? undefined : data[index][j]
        const box = input(field, original == null ? '' : show(original))
        const choice = select(['Skip', 'Value', 'NULL'], field + ' mode')
        choice.value =
          copy && original !== undefined ? (original === null ? 'NULL' : 'Value') : 'Skip'
        box.oninput = () => {
          choice.value = 'Value'
        }
        box.readOnly = !can
        const row = el('label', field)
        row.append(box)
        if (can) row.append(choice)
        form.append(row)
        return { field, box, choice }
      })
      dialog(
        ctx,
        can ? (index === undefined || copy ? 'Add record' : 'Edit record') : 'Record',
        form,
        async () => {
          if (!can) return
          const changes = Object.fromEntries(
            entries
              .filter((x) => x.choice.value !== 'Skip')
              .map((x) => [x.field, x.choice.value === 'NULL' ? null : x.box.value]),
          )
          const insert = index === undefined || copy
          await execute([
            db.write(t, insert ? 'INSERT' : 'UPDATE', changes, insert ? {} : identity(index)),
          ])
        },
        can ? 'Save' : 'Close',
      )
    }
    const actions = bar()
    function selection() {
      const [first] = selected
      actions.replaceChildren()
      if (!selected.size) return
      actions.append(el('span', selected.size + ' selected'))
      if (selected.size === 1) {
        actions.append(button(editable && keys.length ? 'Edit' : 'View', () => edit(first)))
        if (editable && fields.length === columns.length)
          actions.append(button('Duplicate', () => edit(first, true)))
      }
      if (editable && keys.length)
        actions.append(
          button('Delete', () =>
            dialog(
              ctx,
              'Delete records?',
              el('p', 'Permanently delete ' + selected.size + ' selected records?'),
              () => execute([...selected].map((i) => db.write(t, 'DELETE', {}, identity(i)))),
              'Delete',
            ),
          ),
        )
    }
    function structure() {
      const tools = bar(
        button('Data', () => run(render)),
        el('strong', label(t)),
      )
      for (const kind of ['indexes', 'fks'] as const) {
        tools.append(
          button(kind === 'indexes' ? 'Indexes' : 'Foreign keys', () =>
            run(async () => {
              const pending = loading()
              main.replaceChildren(tools, pending)
              const result = await all(
                (n) => db.details(t, kind, n),
                limit(c.batchSizes?.[kind], 250),
              )
              const pg = c.dialect === 'postgresql'
              const headers =
                kind === 'indexes'
                  ? pg
                    ? ['Index', 'Definition']
                    : ['Index', 'Column', 'Non-unique']
                  : pg
                    ? ['Constraint', 'Definition']
                    : ['Column', 'Table', 'Reference']
              pending.replaceWith(result.length ? grid(headers, result) : el('p', 'No entries'))
            }),
          ),
        )
      }
      if (ddl)
        tools.append(
          schemaButton(t.view ? 'Alter view' : 'Alter table'),
          schemaButton('Create view'),
        )
      main.replaceChildren(
        tools,
        grid(['Column', 'Type', 'Nullable', 'Default', 'Primary key'], meta),
      )
    }
    function columnsDialog() {
      const form = el('div'),
        choices = fields.map((n) => {
          const check = input(n)
          check.type = 'checkbox'
          check.checked = !hidden.has(n)
          const row = el('label', n)
          row.prepend(check)
          form.append(row)
          return check
        })
      dialog(
        ctx,
        'Columns',
        form,
        async () => {
          if (!choices.some((e) => e.checked)) throw Error('Select at least one column')
          hidden = new Set(fields.filter((_, i) => !choices[i].checked))
          await render()
        },
        'Apply',
      )
    }
    function filter() {
      const form = el('div')
      function add(f?: Filter) {
        const col = select(fields, 'Column'),
          op = select(
            ['=', '<>', '<', '>', '<=', '>=', 'LIKE', 'IS NULL', 'IS NOT NULL'],
            'Operator',
          ),
          value = input('Value', f?.value)
        if (f) {
          col.value = f.column
          op.value = f.op
        }
        const row = bar(
          col,
          op,
          value,
          button('Remove', () => row.remove()),
        )
        form.append(row)
      }
      if (filters.length) filters.forEach(add)
      else add()
      form.prepend(button('Add condition', () => add()))
      dialog(
        ctx,
        'Filters',
        form,
        async () => {
          filters = Array.from(form.querySelectorAll('.bar'), (row) => ({
            column: row.querySelectorAll('select')[0].value,
            op: row.querySelectorAll('select')[1].value,
            value: row.querySelector('input')?.value ?? '',
          }))
          state.set(pref, JSON.stringify(filters))
          offset = 0
          await render()
        },
        'Apply',
      )
    }
    if (editable) top.append(button('Add record', () => edit(), 'primary'))
    if (!flags?.readOnly && !flags?.schemaReadOnly && flags?.console !== false)
      top.append(button('Open in SQL', () => open(statement)))
    if (flags?.export !== false)
      top.append(
        button('Export', () =>
          run(async () => {
            ;(await import('./files')).exportDialog(
              ctx,
              visible,
              (selected.size ? [...selected].map((i) => data[i]) : data).map((row) =>
                indexes.map((i) => row[i]),
              ),
              async (signal, progress) => {
                const allRows: unknown[][] = []
                for (;;) {
                  signal.throwIfAborted()
                  const batch = await query(
                    db.read(t, names, filters, order, allRows.length, 500),
                    names,
                  )
                  allRows.push(...batch.rows.map((row) => indexes.map((i) => row[i])))
                  progress(allRows.length)
                  if (batch.rows.length < 500) return allRows
                }
              },
            )
          }),
        ),
      )
    if (editable && flags?.import !== false)
      top.append(
        button('Import', () =>
          run(async () => {
            ;(await import('./files')).importDialog(ctx, fields, (records) =>
              execute(records.map((r) => db.write(t, 'INSERT', r))),
            )
          }),
        ),
      )
    const indexes = visible.map((n) => columns.indexOf(n))
    const view = grid(
      visible,
      data.map((r) => indexes.map((i) => r[i])),
      {
        types: visible.map((n) => String(meta[fields.indexOf(n)]?.[1] ?? '')),
        edit: (i) => edit(i),
        selected,
        select: (i, on) => {
          if (on) selected.add(i)
          else selected.delete(i)
          selection()
          actions.hidden = !selected.size
        },
        sort: (i) => {
          const column = visible[i],
            existing = sort.find((s) => s.column === column)
          if (existing?.desc) sort = sort.filter((s) => s !== existing)
          else if (existing) existing.desc = true
          else sort.push({ column, desc: false })
          offset = 0
          run(render)
        },
      },
    )
    if (sort.length)
      top.append(
        button(sort.map((s) => s.column + (s.desc ? ' ↓' : ' ↑')).join(', ') + ' ×', () => {
          sort = []
          run(render)
        }),
      )
    main.replaceChildren(top, actions, view, footer)
    actions.hidden = true
  }
  await render()
}
