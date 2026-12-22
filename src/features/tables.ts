import { filterPanel } from '../components/filter-panel'
import { grid, gridLoader } from '../components/grid'
import { relatedRow } from '../components/related-row'
import { cached, relations } from '../core/catalog'
import { decorate, tool } from '../core/icons'
import { bar, button, type Context, dialog, el, input, loading, select, show } from '../core/ui'
import { fieldFromColumn } from '../dialects/fields'
import { dialect, type Filter, limit, type Sort, type Table } from '../dialects/sql'
import { format, labels } from '../messages'
import { sqlLabels } from '../messages/sql'
import { normalize, transport } from '../transport'
import type { Statement } from '../types'
import { navigation } from './navigation'
import type { SchemaAction } from './schema'

function queries(send: Context['send']) {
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
        ? ['ns', 'entity', 'kind', 'disk_bytes']
        : [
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
      const page = await query(statement, names)
      // Older callback hosts may return only the original five named catalog fields.
      const positions = names.map((name) => page.columns.indexOf(name))
      const reorder = positions[0] >= 0 && positions.some((position, i) => position !== i)
      for (const row of page.rows)
        rows.push(reorder ? positions.map((position) => row[position]) : row)
      if (page.rows.length < batch) return rows
    }
  }
  return { query, all }
}

type Relation = Table & { view: boolean; base?: boolean }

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
  const tables = await relations(workspace, async () => {
    const batch = limit(c.batchSizes?.tables, 250)
    return state.get('diskUsage') === 'true'
      ? await (await import('./disk')).sizedCatalog(workspace, db, all, batch)
      : await all(db.tables, batch)
  })
  if (!main.querySelector('.loading')) return
  const label = (t: Table) => (c.dialect === 'postgresql' ? db.table(t) : t.name)
  const initial = tables.find((x) => label(x) === state.get('table')) ?? tables[0]
  const ddl = !flags?.readOnly && !flags?.schemaReadOnly && flags?.schemaEditor !== false
  const extras: HTMLElement[] = []
  const objects = db.catalogObjects
  if (objects) {
    const labelsByKind = {
      enums: [l.schemaName, l.type, l.values],
      roles: [l.role, l.login],
      policies: [l.schemaName, l.table, l.policy, l.command],
    }
    for (const kind of ['enums', 'roles', 'policies'] as const) {
      const section = el('details')
      section.append(el('summary', l[kind], 'group'))
      section.ontoggle = () => {
        if (!section.open || section.childElementCount > 1) return
        const pending = loading(workspace.i18n)
        section.append(pending)
        workspace.run(async () => {
          try {
            const { rows } = await query({ sql: objects[kind] })
            const list = el('div')
            for (const row of rows) {
              const name = String(row[row.length - 2])
              const item = tool(
                'table',
                name,
                () => {
                  const info = el('div')
                  labelsByKind[kind].forEach((caption, i) => {
                    info.append(bar(el('strong', caption), el('span', show(row[i]), 'mono')))
                  })
                  dialog(workspace, name, info, () => {}, l.close)
                },
                true,
              )
              item.title = row.map(show).join(' · ')
              list.append(item)
            }
            if (!rows.length) list.append(el('p', l.noEntries))
            pending.replaceWith(list)
          } finally {
            pending.remove()
          }
        })
      }
      extras.push(section)
    }
  }
  const create = ddl ? button(l.createTable, () => {}) : undefined
  // Lives as long as this workspace. A schema refresh, schema edit or console visit mounts a new one.
  const columnCache = new Map<Relation, unknown[][]>()
  let controller: AbortController | undefined
  const { head, header, open } = navigation(
    workspace,
    tables,
    initial,
    label,
    extras,
    (table) => {
      workspace.run(() => switchTable(table))
    },
    create,
  )
  async function switchTable(table?: Relation) {
    controller?.abort()
    controller = new AbortController()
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
  await switchTable(initial)

  async function showTable(
    ctx: Context,
    selectedTable: Relation | undefined,
    initialLoader?: HTMLElement,
  ) {
    const { run, send } = ctx
    const { count, number } = ctx.i18n
    let size = limit(c.pageSize)
    const { query, all } = queries(send)
    const consoleEnabled = !flags?.readOnly && !flags?.schemaReadOnly && flags?.console !== false
    const loadColumns = (table: Table) =>
      all((n) => db.columns(table, n), limit(c.batchSizes?.columns, 250))
    const openSchema = (action: SchemaAction) => () =>
      run(async () => {
        const { editSchema } = await import('./schema')
        editSchema(
          ctx,
          action,
          {
            tables,
            label,
            definition: async (statement) => (await query(statement)).rows[0],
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
    const meta = selectedTable ? await cached(columnCache, selectedTable, loadColumns) : []
    ctx.signal.throwIfAborted()
    const fields = meta.map((r) => String(r[0])),
      keys = meta.filter((r) => Number(r[4]) === 1).map((r) => String(r[0]))
    if (flags?.export !== false)
      workspace.schemaSql = async (list) => {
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
      const entries = []
      for (const table of tables) {
        const columns = table === selectedTable ? meta : await loadColumns(table)
        entries.push({
          schema: table.schema,
          name: table.name,
          view: table.view,
          columns: columns.map(([name, type, nullable, defaultValue, primary]) => ({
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
    if (!fields.length) throw Error(l.noColumns)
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
          run(render)
        }),
      )
      dialog(
        ctx,
        l.sortBy,
        form,
        async () => {
          sort = [{ column: col.value, desc: direction.selectedIndex === 1 }]
          offset = 0
          await render()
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
    async function render(loader?: HTMLElement) {
      ctx.signal.throwIfAborted()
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
        if (!main.contains(pending)) return
        // The columns may have changed outside Parker, so read them again next time.
        columnCache.delete(t)
        if (!loader)
          pending.replaceWith(bar(tool('refresh', l.retryTable, () => run(render), true)))
        throw error
      }
      if (!main.contains(pending)) return
      state.set(pref, JSON.stringify(filters))
      const { columns, rows } = result
      const data = rows.slice(0, size)
      const visible = layout.filter((n) => columns.includes(n)).filter((n) => !hidden.has(n))
      const selected = new Set<number>()
      showStructure = structure
      insert.onclick = () => openRecord()
      columnsButton.onclick = columnsDialog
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
              return render()
            },
            l.apply,
            range,
          )
        },
      )
      const prev = button(l.previous, () => {
          offset = Math.max(0, offset - size)
          run(render)
        }),
        next = button(l.next, () => {
          offset += size
          run(render)
        })
      prev.disabled = !offset
      next.disabled = rows.length <= size
      const footer = bar(
        el('span', '', 'grow'),
        range,
        ...(rows.length <= size && data.length
          ? [el('span', format(l.totalRows, { total: number(offset + data.length) }))]
          : []),
        decorate(prev, 'previous'),
        decorate(next, 'next'),
      )
      footer.classList.add('pagination')
      if (rows.length > size && state.get('countRows') === 'true') {
        const statement = db.countRows(t, filters)
        run(async () => {
          const result = await query(statement, ['total'])
          const total = String(result.rows[0]?.[0])
          if (/^\d+$/.test(total) && main.contains(footer)) {
            range.after(el('span', format(l.totalRows, { total: number(BigInt(total)) })))
          }
        })
      }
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
      function openRecord(index?: number, editing = false) {
        run(async () => {
          const { recordDialog } = await import('../components/add-record')
          if (!main.contains(filterButton) || ctx.root.querySelector('dialog[open]')) return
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
        })
      }
      function edit(index: number) {
        if (editable && keyed(index)) return openRecord(index, true)
        const form = el('div', '', 'stack')
        for (const [j, field] of columns.entries()) {
          const row = el('label', field)
          const box = input(field, show(data[index][j]))
          box.readOnly = true
          row.append(box)
          form.append(row)
        }
        dialog(ctx, l.record, form, () => {}, l.close)
      }
      const actions = bar()
      function selection() {
        const [first] = selected
        actions.replaceChildren()
        if (!selected.size) return
        actions.append(el('span', count('selected', selected.size)))
        if (selected.size === 1) {
          actions.append(button(editable && keyed(first) ? l.edit : l.view, () => edit(first)))
          if (editable && (keys.length || fields.length === columns.length))
            actions.append(button(l.duplicate, () => openRecord(first)))
        }
        if (editable && [...selected].every(keyed))
          actions.append(
            button(l.delete, () =>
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
              ),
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
              await inspect(ctx, t, meta, content, columnsCard, tools, query, (target) =>
                tables.some((row) => row.schema === target.schema && row.name === target.name)
                  ? () => open(label(target))
                  : undefined,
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
      function columnsDialog() {
        const form = el('div'),
          search = input(l.searchColumn),
          list = el('div', '', 'stack')
        form.append(search, list)
        const choices = layout.map((n) => {
          const check = input(n)
          check.type = 'checkbox'
          check.checked = !hidden.has(n)
          const row = bar(
            check,
            el('span', n, 'mono grow'),
            el('small', String(meta[fields.indexOf(n)][1])),
          )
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
            layout = Array.from(list.children).flatMap((child) =>
              choices.filter((e) => e.row === child).map((e) => e.n),
            )
            hidden = new Set(choices.filter((e) => !e.check.checked).map((e) => e.n))
            await render()
          },
          l.apply,
          columnsButton,
        )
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
              run(render)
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
      let editor: ReturnType<typeof import('./inline').inline> | undefined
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
            tables.some((row) => row.schema === target.schema && row.name === target.name)
              ? () => open(label(target))
              : undefined,
          )
        },
        sortOrder: sort,
        compact: state.get('compact') === 'true',
        types: visible.map((n) => String(meta[fields.indexOf(n)]?.[1] ?? '')),
        draft: (i, j) => editor?.drafts.rows.get(i)?.get(visible[j]),
        edit: (i, j, anchor) => {
          if (!writable(i, j)) {
            if (!editor?.drafts.rows.size) edit(i)
            return
          }
          activate(i, j, anchor, 'edit')
        },
        clipboard: activate,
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
      })
      pending.replaceWith(actions, view, footer)
      actions.hidden = true
    }
    await render(initialLoader)
  }
}
