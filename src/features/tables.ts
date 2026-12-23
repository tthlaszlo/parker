import { filterPanel } from '../components/filter-panel'
import { grid, gridLoader } from '../components/grid'
import { relatedRow } from '../components/related-row'
import {
  cached,
  earlyColumns,
  lastTable,
  openCatalog,
  queries,
  type Relation,
} from '../core/catalog'
import { decorate, tool } from '../core/icons'
import {
  columnsDialog,
  hiddenByDefault,
  objectSections,
  type Picked,
  patiently,
  reselect,
  schemaSummary,
  takeColumns,
} from '../core/table-view'
import {
  bar,
  button,
  type Context,
  dialog,
  dialogsClosed,
  el,
  input,
  loading,
  menu,
  refocus,
  select,
  show,
} from '../core/ui'
import { fieldFromColumn } from '../dialects/fields'
import { dialect, type Filter, limit, type Sort, type Table } from '../dialects/sql'
import { format, labels } from '../messages'
import { sqlLabels } from '../messages/sql'
import { normalize, transport } from '../transport'
import type { Statement } from '../types'
import { navigation } from './navigation'
import type { SchemaAction } from './schema'

function tableLoader(ctx: Context, name: string, keepFilters = false) {
  const { main } = ctx
  const panel = gridLoader(
    ctx.i18n,
    name,
    ctx.state.get('compact') === 'true',
    main.clientWidth,
    main.clientHeight,
  )
  for (const node of Array.from(main.children)) {
    if (node.matches('.toolbar') || (keepFilters && node.matches('.filters'))) continue
    node.remove()
  }
  main.append(panel)
  return panel
}

export async function mount(workspace: Context) {
  const { main, config: c, state } = workspace
  const l = labels(c, sqlLabels)
  const db = dialect(c),
    flags = c.features
  const { all, query } = queries(workspace.send)
  const label = (t: Table) => (c.dialect === 'postgresql' ? db.table(t) : t.name)
  const columnBatch = limit(c.batchSizes?.columns, 250)
  const batch = limit(c.batchSizes?.tables, 250)
  const catalog = openCatalog(workspace, db, batch)
  const { tables } = catalog
  const remembered = () => {
    const wanted = state.get('table')
    const last = lastTable(state)
    return { wanted, saved: last && label(last) === wanted ? last : undefined }
  }
  let { wanted, saved } = remembered()
  // These reads travel with the first catalog page.
  const { fresh } = catalog
  const early =
    fresh && (saved || !wanted) ? earlyColumns(workspace.send, db, columnBatch, saved) : undefined
  const lookup = fresh && saved?.late ? catalog.find(saved) : undefined
  await catalog.ready
  if (!main.querySelector('.loading')) return
  workspace.root.querySelector('.startup')?.remove()
  // A stored catalog that arrived meanwhile names the last table.
  if (!wanted) ({ wanted, saved } = remembered())
  let initial = tables.find((t) => label(t) === wanted)
  if (!wanted || catalog.status === 'complete') initial ??= tables[0]
  const ddl = !flags?.readOnly && !flags?.schemaReadOnly && flags?.schemaEditor !== false
  const create = ddl ? button(l.createTable, () => {}) : undefined
  // Outlives this view until the schema may have changed.
  const columnCache = catalog.columns
  let controller: AbortController | undefined
  let chosen = false
  const { head, header, open, choose } = navigation(
    workspace,
    catalog,
    initial,
    label,
    objectSections(workspace, query),
    (table) => {
      chosen = true
      workspace.run(() => switchTable(table))
    },
    create,
  )
  // Links stay available while the list is incomplete, and opening one waits for its table.
  const link = (target: Table) => (catalog.has(target) ? () => open(label(target)) : undefined)

  async function switchTable(table?: Relation) {
    controller?.abort()
    controller = new AbortController()
    if (table) catalog.yieldTo(table)
    const signal = AbortSignal.any([controller.signal, workspace.signal])
    const ctx: Context = {
      ...workspace,
      signal,
      send: transport(c, signal),
      run: (action) =>
        workspace.run(async () => {
          if (signal.aborted) return
          try {
            await action()
          } catch (error) {
            if (!signal.aborted) throw error
          }
        }),
    }
    workspace.schemaSummary = undefined
    workspace.schemaSql = undefined
    if (create) create.disabled = true
    const pending =
      table && !workspace.root.querySelector('.startup') ? tableLoader(ctx, table.name) : undefined
    try {
      await showTable(ctx, table, pending)
    } catch (error) {
      if (!signal.aborted) {
        if (pending && table)
          pending.replaceWith(
            bar(tool('refresh', l.retryTable, () => workspace.run(() => switchTable(table)), true)),
          )
        throw error
      }
    } finally {
      pending?.remove()
    }
  }
  if (!initial && catalog.status !== 'complete') {
    if (create) create.disabled = true
    tableLoader(workspace, saved?.name ?? wanted ?? '')
    initial = saved && (await (lookup ?? catalog.find(saved)))
    if (!initial && !chosen) {
      await catalog.whole()
      initial = tables.find((t) => label(t) === wanted) ?? tables[0]
    }
    // A table picked in the meantime wins.
    if (chosen || workspace.signal.aborted) return
    if (initial) choose(initial)
  }
  await switchTable(initial)

  async function showTable(
    ctx: Context,
    selectedTable: Relation | undefined,
    initialLoader?: HTMLElement,
  ) {
    const { run, send } = ctx
    const { count, number } = ctx.i18n
    let size = limit(c.pageSize)
    // Stored columns are read again, and nothing is written until they are confirmed.
    let check: ReturnType<typeof catalog.verify> | undefined
    const allowed = () => patiently(ctx, check?.confirm() ?? true)
    const { query, all } = queries(send)
    const consoleEnabled = !flags?.readOnly && !flags?.schemaReadOnly && flags?.console !== false
    const loadColumns = (table: Table, rows?: unknown[][]) =>
      all((n) => db.columns(table, n), columnBatch, columnBatch, rows)
    const read = (table: Table) =>
      early ? early(table, tables[0], loadColumns) : loadColumns(table)
    const openSchema = (action: SchemaAction) => () =>
      run(async () => {
        // These forms offer every table.
        const listed = !['createTable', 'dropTable', 'truncateTable'].includes(action)
        if (listed && !(await catalog.whole())) return
        const { editSchema } = await import('./schema')
        if (!(await allowed())) return
        editSchema(
          ctx,
          action,
          {
            tables,
            label,
            read: async (statement, names) => (await query(statement, names)).rows,
            fields: async (source) =>
              source === selectedTable
                ? fields
                : (await loadColumns(source)).map((row) => String(row[0])),
          },
          selectedTable,
          fields,
          keys.length > 0,
        )
      })
    const schemaButton = (action: SchemaAction) => button(l[action], openSchema(action))
    ctx.progress(2)
    const meta = selectedTable
      ? await cached(columnCache, selectedTable, (table) => catalog.race(table, read(table)))
      : []
    ctx.signal.throwIfAborted()
    const fields = meta.map((r) => String(r[0])),
      keys = meta.filter((r) => Number(r[4]) === 1).map((r) => String(r[0]))
    if (flags?.export !== false)
      workspace.schemaSql = async (list) => {
        if (!(await catalog.whole())) return
        const { schemaSql } = await import('./schema-sql')
        if (!ctx.signal.aborted && list.isConnected)
          await schemaSql(
            ctx,
            list,
            tables,
            query,
            loadColumns,
            consoleEnabled && flags?.snippets !== false,
          )
      }
    workspace.schemaSummary = async () => {
      if (!(await catalog.whole())) return
      const sure = await check?.confirm()
      return schemaSummary(tables, async (table) =>
        sure && table === selectedTable ? meta : loadColumns(table),
      )
    }
    if (create) {
      create.onclick = openSchema('createTable')
      create.disabled = false
    }
    ctx.progress(3)
    if (!selectedTable) {
      main.replaceChildren(el('p', l.noTables))
      return
    }
    const t = selectedTable
    const verify = (shown: unknown[][]) => catalog.verify(t, shown, () => read(t), outdated)
    check = verify(meta)
    if (!fields.length) {
      if (catalog.vanished()) return
      throw Error(l.noColumns)
    }
    let picked: Picked | undefined
    async function outdated(rows: unknown[][]) {
      const next = !rows.length && (await catalog.whole()) && !tables.includes(t) ? tables[0] : t
      await dialogsClosed(ctx.root, ctx.signal)
      if (ctx.signal.aborted) return
      if (!rows.length) {
        if (next && next !== t) choose(next)
        return workspace.run(() => switchTable(next))
      }
      ;({ layout, hidden } = takeColumns(meta, fields, keys, rows, layout, hidden))
      sort = sort.filter((s) => fields.includes(s.column))
      picked = shownRows?.()
      check = verify(rows)
      catalog.completion(t, fields)
      // Before the first rows there is nothing to show but the data.
      run(main.querySelector('.structure') ? showStructure : render)
    }
    catalog.completion(t, fields)
    const editable = !flags?.readOnly && !t.view
    const pref = 'filters:' + label(t)
    let filters: Filter[] = JSON.parse(state.get(pref) ?? '[]'),
      sort: Sort[] = [],
      hidden = new Set(hiddenByDefault(meta, keys)),
      offset = 0
    if (hidden.size === fields.length) hidden.clear()
    // Paging and sorting keep the count. Anything else that draws the rows reads it again.
    let total: Promise<string> | undefined
    let counting: AbortController | undefined
    const turn = () => render(undefined, true)
    function countRows() {
      counting = new AbortController()
      const { query } = queries(transport(c, AbortSignal.any([ctx.signal, counting.signal])))
      return query(db.countRows(t, filters), ['total']).then(({ rows }) =>
        number(BigInt(rows[0][0] as string)),
      )
    }
    let layout = fields.slice()
    function apply(next: Filter[]) {
      filters = next
      offset = 0
      run(render)
    }
    const { filterButton, clear, update } = filterPanel(
      ctx,
      fields,
      meta,
      filters,
      apply,
      consoleEnabled
        ? (draft) => {
            const { names, order } = projection()
            ctx.console(db.read(t, names, draft, order, 0, size))
          }
        : undefined,
    )
    function projection() {
      const names = layout.filter((n) => !hidden.has(n) || keys.includes(n))
      const order = sort.concat(
        keys
          .filter((k) => !sort.some((s) => s.column === k))
          .map((column) => ({ column, desc: false })),
      )
      return { names, order }
    }
    const insert = tool('plus', l.addRecord, () => {})
    insert.classList.add('insert')
    const columnsButton = tool('columns', l.columns, () => {})
    const download = tool('download', l.export, () => {})
    const upload = tool('upload', l.import, () => {})
    const sql = tool('terminal', l.openSql, () => {})
    let showStructure: () => void
    let shownRows: (() => Picked) | undefined
    const sortButton = tool('sort', l.sortBy, () => {
      const form = el('div', '', 'stack')
      const col = select(fields, l.sortBy),
        direction = select([l.ascending, l.descending], l.direction)
      if (sort.length) {
        col.value = sort[0].column
        direction.selectedIndex = Number(sort[0].desc)
      }
      form.append(
        bar(col, direction),
        button(l.clear, () => {
          form.closest('dialog')?.close()
          sort = []
          offset = 0
          run(turn)
        }),
      )
      dialog(
        ctx,
        l.sortBy,
        form,
        async () => {
          sort = [{ column: col.value, desc: direction.selectedIndex === 1 }]
          offset = 0
          await turn()
        },
        l.apply,
        sortButton,
      )
    })

    function updateToolbar() {
      if (!main.contains(filterButton)) {
        const top = header(
          false,
          () => {},
          () => showStructure(),
        )
        if (editable) top.append(insert)
        top.append(filterButton, columnsButton, sortButton)
        if (flags?.export !== false) top.append(download)
        if (editable && flags?.import !== false) top.append(upload)
        if (consoleEnabled) top.append(sql)
        top.append(tool('refresh', l.refreshData, () => run(render)))
        if (head.parentElement !== main) main.prepend(head)
      }
      update(filters.length)
      columnsButton.textContent = hidden.size ? count('hiddenColumns', hidden.size) : l.columns
      decorate(columnsButton, 'columns')
      columnsButton.classList.toggle('active', !!hidden.size)
      sortButton.classList.toggle('active', !!sort.length)
    }
    async function render(loader?: HTMLElement, keepTotal = false) {
      ctx.signal.throwIfAborted()
      if (!keepTotal) {
        counting?.abort()
        total = undefined
      }
      const pending = loader ?? tableLoader(ctx, t.name, true)
      pending.setAttribute('aria-busy', 'true')
      download.disabled = sql.disabled = true
      const { names, order } = projection()
      let statement: Statement
      let result: ReturnType<typeof normalize>
      try {
        statement = db.read(t, names, filters, order, offset, size + 1)
        result = await query(statement, names)
      } catch (error) {
        // Stored columns that are wrong are replaced without an error.
        if ((await check?.holds()) === false || !main.contains(pending)) return
        catalog.drop(t)
        if (!loader)
          pending.replaceWith(bar(tool('refresh', l.retryTable, () => run(render), true)))
        throw error
      }
      if (!main.contains(pending)) return
      state.set(pref, JSON.stringify(filters))
      catalog.preload()
      const { columns, rows } = result
      const data = rows.slice(0, size)
      const visible = layout.filter((n) => columns.includes(n)).filter((n) => !hidden.has(n))
      const selected = reselect(columns, data, picked)
      picked = undefined
      shownRows = () => ({ columns, rows: [...selected].map((i) => data[i]) })
      showStructure = structure
      insert.onclick = () => openRecord()
      columnsButton.onclick = () =>
        columnsDialog(
          ctx,
          columnsButton,
          layout,
          hidden,
          (name) => String(meta[fields.indexOf(name)][1]),
          (nextLayout, nextHidden) => {
            layout = nextLayout
            hidden = nextHidden
            return render()
          },
        )
      sql.onclick = () => ctx.console(statement)
      download.disabled = sql.disabled = false
      updateToolbar()
      const range = button(
        data.length
          ? format(l.rowRange, { first: number(offset + 1), last: number(offset + data.length) })
          : l.noRows,
        () => {
          const form = el('form')
          function field(name: string, value: number, min: number, max: number) {
            const label = el('label', name)
            const box = input(name, String(value))
            Object.assign(box, { type: 'number', required: true, min, max, step: 1 })
            label.append(box)
            form.append(label)
            return box
          }
          const take = field(l.limit, size, 1, 100000)
          const skip = field(l.offset, offset, 0, Number.MAX_SAFE_INTEGER - 100000)
          dialog(
            ctx,
            l.pageRange,
            form,
            () => {
              size = take.valueAsNumber
              offset = skip.valueAsNumber
              return turn()
            },
            l.apply,
            range,
          )
        },
      )
      const prev = button(l.previous, () => {
          offset = Math.max(0, offset - size)
          run(turn)
        }),
        next = button(l.next, () => {
          offset += size
          run(turn)
        })
      prev.disabled = !offset
      next.disabled = rows.length <= size
      const last = rows.length <= size
      const sum = el('span')
      const showTotal = (total: string) => {
        sum.textContent = format(l.totalRows, { total })
      }
      if (last && data.length) showTotal(number(offset + data.length))
      else if ((!last || offset) && state.get('countRows') === 'true') {
        showTotal('…')
        total ??= countRows()
        // The rows stay usable without a total, so a failure is only noted next to the range.
        total.then(showTotal, (error) => {
          showTotal('?')
          sum.title = error.message
        })
      }
      const footer = bar(
        el('span', '', 'grow'),
        range,
        sum,
        decorate(prev, 'previous'),
        decorate(next, 'next'),
      )
      footer.classList.add('pagination')
      const identity = (i: number) =>
        Object.fromEntries(keys.map((k) => [k, data[i][columns.indexOf(k)]]))
      const keyed = (i: number) =>
        keys.length > 0 && Object.values(identity(i)).every((value) => value != null)
      const execute = async (queries: Statement[]) => {
        if (queries.length === 1) await send({ type: 'query', ...queries[0] })
        else await send({ type: 'transaction', queries })
        ctx.config.onEvent?.('saved', { count: queries.length })
        await render()
      }
      let editor: ReturnType<typeof import('./inline').inline> | undefined
      function openRecord(index?: number, editing = false, at?: string) {
        run(async () => {
          const { recordDialog } = await import('../components/add-record')
          if (!(await allowed()) || !main.contains(filterButton)) return
          const initial = new Map<string, unknown>()
          if (index !== undefined) {
            for (const [j, name] of columns.entries()) initial.set(name, data[index][j])
            const missing = fields.filter((name) => !initial.has(name))
            if (missing.length) {
              const filters = Object.entries(identity(index)).map(([column, value]) => ({
                column,
                op: '=',
                value: String(value),
              }))
              const result = await query(db.read(t, missing, filters, [], 0, 1), missing)
              if (!main.contains(filterButton) || ctx.root.querySelector('dialog[open]')) return
              if (!result.rows.length) throw Error(l.noRows)
              for (const [j, name] of result.columns.entries()) initial.set(name, result.rows[0][j])
            }
          }
          // Changes may have been staged, or another dialog opened, while the form was loading.
          if (editor?.drafts.rows.size || ctx.root.querySelector('dialog[open]')) return
          recordDialog(
            ctx,
            label(t),
            meta,
            initial,
            editing,
            async (values) => {
              const statement =
                editing && index !== undefined
                  ? db.write(t, 'UPDATE', values, identity(index))
                  : db.write(t, 'INSERT', values)
              return send({ type: 'query', ...statement })
            },
            render,
          )
          returnTo(at)
        })
      }
      // A repaint may replace the cell that opened a dialog, which then loses the focus to return.
      function returnTo(at?: string) {
        if (!at) return
        const popup = ctx.root.querySelector('dialog[open]')
        popup?.addEventListener('close', () =>
          refocus(() => view.querySelector(`[data-at="${at}"]`)),
        )
      }
      function edit(index: number, at?: string) {
        if (editable && keyed(index)) return openRecord(index, true, at)
        const form = el('div', '', 'stack')
        for (const [j, field] of columns.entries()) {
          const row = el('label', field)
          const box = input(field, show(data[index][j]))
          box.readOnly = true
          row.append(box)
          form.append(row)
        }
        dialog(ctx, l.record, form, () => {}, l.close)
        returnTo(at)
      }
      const actions = bar()
      function selection() {
        const [first] = selected
        actions.replaceChildren()
        if (!selected.size) return
        actions.append(el('span', count('selected', selected.size)))
        const offer = (copy: boolean, formats: string[]) => {
          const anchor = tool(
            copy ? 'copy' : 'download',
            copy ? l.copyRows : l.downloadRows,
            () =>
              menu(
                ctx.root,
                anchor,
                formats.map((format) =>
                  button(format, () =>
                    run(async () =>
                      (await import('./files')).transferRows(
                        ctx,
                        anchor,
                        copy,
                        format,
                        visible,
                        displayed.filter((_, i) => selected.has(i)),
                      ),
                    ),
                  ),
                ),
              ),
            true,
          )
          actions.append(anchor)
        }
        if (flags?.export !== false) {
          offer(true, ['TSV', 'CSV', 'JSON'])
          offer(false, ['CSV', 'JSON', 'XLSX'])
        }
        if (selected.size === 1) {
          actions.append(button(editable && keyed(first) ? l.edit : l.view, () => edit(first)))
          if (editable && (keys.length || fields.length === columns.length))
            actions.append(button(l.duplicate, () => openRecord(first)))
        }
        if (editable && [...selected].every(keyed))
          actions.append(
            button(l.delete, () =>
              run(async () => {
                if (!(await allowed()) || !main.contains(actions)) return
                dialog(
                  ctx,
                  l.deleteRecords,
                  el('p', count('confirmDelete', selected.size)),
                  async () => {
                    const queries = [...selected].map((i) => db.write(t, 'DELETE', {}, identity(i)))
                    await (await import('./remove')).removeRows(ctx, queries, () => {
                      if (rows.length === queries.length) offset = Math.max(0, offset - size)
                      return render()
                    })
                  },
                  l.delete,
                )
              }),
            ),
          )
      }
      function structure() {
        header(
          true,
          () => run(render),
          () => {},
        )
        const content = el('div', '', 'structure')
        const title = el('strong', t.schema + '.' + t.name, 'mono')
        const tools = bar(tool('table', l.browseData, () => run(render), true))
        if (consoleEnabled)
          tools.append(tool('terminal', l.openSql, () => ctx.console(statement), true))
        const columnsCard = el('section', '', 'card')
        columnsCard.classList.add('columns-card')
        columnsCard.style.setProperty('--lines', String(meta.length + 1))
        const detailed = !t.view
        columnsCard.append(
          bar(el('strong', l.columns), el('span', number(meta.length))),
          detailed
            ? loading(ctx.i18n)
            : grid(ctx.i18n, [l.column, l.type, l.nullable, l.defaultValue, l.primaryKey], meta),
        )
        content.append(title, tools, columnsCard)
        if (detailed) {
          run(async () => {
            const { inspect } = await import('./structure')
            if (main.contains(content))
              await inspect(
                ctx,
                t,
                meta,
                content,
                columnsCard,
                tools,
                query,
                link,
                c.dialect === 'mariadb' && (catalog.status !== 'complete' || tables.length > 1000),
              )
          })
        } else {
          const extra = el('section', '', 'card')
          extra.hidden = true
          content.append(extra)
          for (const kind of ['indexes', 'fks'] as const) {
            tools.append(
              button(kind === 'indexes' ? l.indexes : l.foreignKeys, () =>
                run(async () => {
                  const pending = loading(ctx.i18n)
                  extra.hidden = false
                  extra.replaceChildren(
                    bar(el('strong', kind === 'indexes' ? l.indexes : l.foreignKeys)),
                    pending,
                  )
                  extra.scrollIntoView({ block: 'nearest' })
                  const result = await all(
                    (n) => db.details(t, kind, n),
                    limit(c.batchSizes?.[kind], 250),
                  )
                  const pg = c.dialect === 'postgresql'
                  const headers =
                    kind === 'indexes'
                      ? pg
                        ? [l.index, l.definition]
                        : [l.index, l.column, l.nonUnique]
                      : pg
                        ? [l.constraint, l.definition]
                        : [l.column, l.table, l.reference]
                  pending.replaceWith(
                    result.length ? grid(ctx.i18n, headers, result) : el('p', l.noEntries),
                  )
                }),
              ),
            )
          }
        }
        if (ddl) {
          const alter = schemaButton(t.view ? 'alterView' : 'alterTable')
          alter.classList.add('primary')
          tools.append(schemaButton('createView'), alter)
          if (t.base) tools.append(schemaButton('truncateTable'), schemaButton('dropTable'))
        }
        main.replaceChildren(head, content)
      }
      const indexes = visible.map((n) => columns.indexOf(n))
      const displayed = data.map((row) => indexes.map((i) => row[i]))
      download.onclick = () =>
        run(async () => {
          const conditions = filters
          const ordering = order.map((item) => ({ ...item }))
          ;(await import('./files')).exportDialog(
            ctx,
            visible,
            displayed,
            selected,
            async function* (signal) {
              const request = transport(c, signal)
              for (let start = 0; ; start += 500) {
                const statement = db.read(t, visible, conditions, ordering, start, 500)
                const result = await request({ type: 'query', ...statement })
                const batch = normalize(result, visible)
                const positions = visible.map((name) => batch.columns.indexOf(name))
                if (batch.rows.length && positions.includes(-1)) throw Error(l.noColumns)
                if (batch.rows.length) yield batch.rows.map((row) => positions.map((i) => row[i]))
                if (batch.rows.length < 500) return
              }
            },
          )
        })
      upload.onclick = () =>
        run(async () => {
          if (!(await allowed())) return
          ;(await import('./files')).importDialog(ctx, fields, (records) =>
            execute(records.map((r) => db.write(t, 'INSERT', r))),
          )
        })
      if (sort.length) {
        const columns = sort.map((s) => s.column + (s.desc ? ' ↓' : ' ↑')).join(', ')
        footer.prepend(
          button(
            columns + ' ×',
            () => {
              sort = []
              run(turn)
            },
            '',
            format(l.clearSort, { columns }),
          ),
        )
      }
      if (!data.length && filters.length && !offset) {
        const empty = el('section', '', 'filter-empty')
        empty.append(
          el('strong', l.noFilteredRows),
          el('span', l.filterHint),
          button(l.resetFilters, clear),
        )
        pending.replaceWith(empty, footer)
        return
      }
      const definitions = visible.map((name) => fieldFromColumn(meta[fields.indexOf(name)]))
      const writable = (i: number, j: number) =>
        displayed[i]?.[j] !== undefined &&
        editable &&
        keyed(i) &&
        !definitions[j].automatic &&
        !definitions[j].primary
      function activate(
        i: number,
        j: number,
        anchor: HTMLElement,
        action: 'edit' | 'menu' | 'copy' | 'paste',
      ) {
        run(async () => {
          const { inline } = await import('./inline')
          if (action !== 'copy' && !(await allowed())) return
          if (!main.contains(view) || ctx.root.querySelector('dialog[open]')) return
          editor ??= inline(
            ctx,
            view,
            definitions,
            displayed,
            { columns, data },
            (row, values) =>
              send({ type: 'query', ...db.write(t, 'UPDATE', values, identity(row)) }),
            render,
            writable,
          )
          if (action === 'edit') editor.edit(i, j, anchor)
          else editor.clipboard(i, j, anchor, action)
        })
      }
      const view = grid(ctx.i18n, visible, displayed, {
        keys,
        references: definitions.map((field) => field.reference),
        preview(request) {
          const { target, value, signal } = request
          const send = transport(c, AbortSignal.any([ctx.signal, signal]))
          return relatedRow(
            ctx.i18n,
            request,
            () => send({ type: 'query', ...db.related(target, value) }),
            link(target),
          )
        },
        sortOrder: sort,
        compact: state.get('compact') === 'true',
        types: visible.map((n) => String(meta[fields.indexOf(n)]?.[1] ?? '')),
        draft: (i, j) => editor?.drafts.rows.get(i)?.get(visible[j]),
        edit: (i, j, anchor) => {
          if (!writable(i, j)) {
            if (!editor?.drafts.rows.size) edit(i, anchor.dataset.at)
            return
          }
          activate(i, j, anchor, 'edit')
        },
        clipboard: activate,
        editable: writable,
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
          run(turn)
        },
      })
      pending.replaceWith(actions, view, footer)
      selection()
      actions.hidden = !selected.size
    }
    await render(initialLoader)
  }
}
