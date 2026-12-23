import { bar, button, type Context, el, input, select } from '../core/ui'
import { constraintDialect } from '../dialects/constraint'
import {
  type Column,
  type ColumnFact,
  type Condition,
  checkOperators,
  comparisons,
  needsFacts,
  schemaDialect,
} from '../dialects/schema'
import type { Table } from '../dialects/sql'
import { format, labels } from '../messages'
import { schemaLabels } from '../messages/schema'
import { sqlLabels } from '../messages/sql'
import type { Statement } from '../types'
import { check, columnForm, field, type Plan } from './column-form'
import { dropForm } from './drop-form'
import css from './schema.css?inline'

export type SchemaAction =
  | 'dropTable'
  | 'truncateTable'
  | 'createTable'
  | 'alterTable'
  | 'createView'
  | 'alterView'
type Messages = ReturnType<typeof labels<typeof schemaLabels>>
type Generator = ReturnType<typeof schemaDialect>
type Catalog = {
  read: (statement: Statement, names?: string[]) => Promise<unknown[][]>
  tables: (Table & { view: boolean })[]
  label: (table: Table) => string
  fields: (table: Table) => Promise<string[]>
}

function orderedColumns(l: Messages, body: HTMLElement, names: string[]) {
  const selected: string[] = []
  const list = el('ol')
  const choice = select([], l.availableColumn)
  const add = button(l.addColumn, () => {
    selected.push(choice.value)
    render()
  })
  body.append(field(l.availableColumn, choice), add, list)
  function render(focus?: number) {
    const remaining = names.filter((name) => !selected.includes(name))
    choice.replaceChildren(...remaining.map((name) => new Option(name, name)))
    choice.disabled = add.disabled = !remaining.length
    list.replaceChildren(
      ...selected.map((name, i) => {
        const row = el('li', '', 'definition')
        row.tabIndex = -1
        function move(to: number) {
          selected.splice(i, 1)
          selected.splice(to, 0, name)
          render(to)
        }
        const up = button(l.moveUp, () => move(i - 1))
        const down = button(l.moveDown, () => move(i + 1))
        up.disabled = i === 0
        down.disabled = i === selected.length - 1
        row.append(
          el('strong', name),
          up,
          down,
          button(l.remove, () => {
            selected.splice(i, 1)
            render(Math.min(i, selected.length - 1))
          }),
        )
        return row
      }),
    )
    if (focus !== undefined) (list.querySelectorAll('li')[focus] ?? choice).focus()
    else if (selected.length)
      (choice.disabled ? (list.lastElementChild as HTMLElement) : choice).focus()
  }
  render()
  return selected
}

/** The comparisons of a CHECK, combined with AND or OR. */
function checkForm(l: Messages, body: HTMLElement, names: string[]) {
  const rows = new Map<HTMLElement, () => Condition>()
  const list = el('div')
  const join = select(['AND', 'OR'], l.combineWith)
  const joinField = field(l.combineWith, join)
  function add(removable: boolean) {
    const column = select(names, l.columnName)
    const operator = select(checkOperators, l.checkOperator)
    const operand = select(['number', 'text', 'column'], l.compareWith, [
      l.numberOperand,
      l.textOperand,
      l.columnOperand,
    ])
    const value = input(l.checkValue)
    const caption = document.createTextNode(l.checkValue)
    const valueField = el('label')
    valueField.append(caption, value)
    const other = select(names, l.otherColumn)
    const otherField = field(l.otherColumn, other)
    function sync() {
      const unary = operator.value.startsWith('IS ')
      const title = operand.value === 'text' ? l.textValue : l.checkValue
      caption.data = value.placeholder = title
      value.setAttribute('aria-label', title)
      operand.disabled = unary
      valueField.hidden = unary || operand.value === 'column'
      otherField.hidden = unary || operand.value !== 'column'
    }
    operator.onchange = operand.onchange = sync
    sync()
    const row = el('div', '', 'definition')
    row.append(
      field(l.columnName, column),
      field(l.checkOperator, operator),
      field(l.compareWith, operand),
      valueField,
      otherField,
    )
    if (removable)
      row.append(
        button(l.removeCondition, () => {
          rows.delete(row)
          row.remove()
          joinField.hidden = rows.size < 2
          more.focus()
        }),
      )
    rows.set(row, () => ({
      column: column.value,
      operator: operator.value,
      operand: operand.value as Condition['operand'],
      value: operand.value === 'column' ? other.value : value.value,
    }))
    list.append(row)
    joinField.hidden = rows.size < 2
    return column
  }
  const more = button(l.addCondition, () => add(true).focus())
  add(false)
  body.append(list, joinField, more, el('p', l.checkNull, 'null'))
  return () => {
    const [first, ...rest] = Array.from(rows.values(), (read) => read())
    return { ...first, more: rest, join: join.value }
  }
}

function constraintForm(
  config: Context['config'],
  l: Messages,
  body: HTMLElement,
  db: Generator,
  catalog: Catalog,
  existing: { names: string[]; hasKey: boolean; current: Table },
  plan: Plan,
) {
  const kind = select(['UNIQUE', 'PRIMARY KEY', 'FOREIGN KEY', 'CHECK'], l.constraintType)
  kind.options[1].disabled = existing.hasKey
  const local = el('fieldset')
  local.append(el('legend', l.localColumns))
  const columns = orderedColumns(l, local, existing.names)
  const foreign = el('fieldset')
  const tables = catalog.tables.filter((t) => !t.view)
  const source = select([l.sourcePrompt, ...tables.map(catalog.label)], l.referenceTable)
  const list = el('div')
  foreign.append(el('legend', l.referenceColumns), field(l.referenceTable, source), list)
  let reference: Table | undefined
  let available: string[] = []
  let remote: string[] = []
  let revision = 0
  source.onchange = async () => {
    const token = ++revision
    reference = undefined
    list.replaceChildren()
    const table = tables[source.selectedIndex - 1]
    if (!table) return
    list.textContent = l.loadingColumns
    try {
      const names = await catalog.fields(table)
      if (token !== revision) return
      list.replaceChildren()
      available = names
      remote = orderedColumns(l, list, names)
      reference = table
    } catch (reason) {
      if (token === revision)
        list.textContent = reason instanceof Error ? reason.message : l.loadFailed
    }
  }
  const onDelete = select(db.referentialActions, l.onDelete)
  const onUpdate = select(db.referentialActions, l.onUpdate)
  const cascade = el('p', l.cascadeNote, 'null')
  const assigned = el('p', l.setNote, 'null')
  const unread = el('p', '', 'null')
  foreign.append(
    field(l.onDelete, onDelete),
    field(l.onUpdate, onUpdate),
    cascade,
    assigned,
    unread,
  )
  // What the local columns allow is only read once an action depends on it.
  let facts: ColumnFact[] | undefined
  let reading = false
  const readFacts = () => constraintDialect(config).facts(existing.current, catalog.read)
  async function loadFacts() {
    if (reading) return
    reading = true
    unread.textContent = ''
    try {
      facts = await readFacts()
    } catch (reason) {
      unread.textContent = reason instanceof Error ? reason.message : l.columnUnreadable
    }
    reading = false
  }
  function syncActions() {
    const chosen = [onDelete.value, onUpdate.value]
    cascade.hidden = !chosen.includes('CASCADE')
    assigned.hidden = !chosen.some((action) => action.startsWith('SET'))
    if (!facts && needsFacts(onDelete.value, onUpdate.value)) void loadFacts()
  }
  onDelete.onchange = onUpdate.onchange = syncActions
  syncActions()
  const condition = el('div')
  const checked = checkForm(l, condition, existing.names)
  function sync() {
    local.hidden = kind.value === 'CHECK'
    foreign.hidden = kind.value !== 'FOREIGN KEY'
    condition.hidden = !local.hidden
  }
  kind.onchange = sync
  sync()
  body.append(field(l.constraintType, kind), local, foreign, condition)
  return (t: Table) => {
    const type = kind.value
    switch (type) {
      case 'CHECK':
        return db.constraint(t, existing, { kind: type, ...checked() })
      case 'FOREIGN KEY': {
        if (!reference) throw Error(l.chooseSource)
        const depends = needsFacts(onDelete.value, onUpdate.value)
        if (depends && !facts) {
          const message = unread.textContent || l.loadingColumns
          void loadFacts()
          throw Error(message)
        }
        const sql = db.constraint(t, existing, {
          kind: type,
          columns,
          reference: catalog.label(reference) === catalog.label(existing.current) ? t : reference,
          available,
          remote,
          onDelete: onDelete.value,
          onUpdate: onUpdate.value,
          facts,
        })
        if (depends) {
          const reviewed = JSON.stringify(facts)
          plan.verify = async () => {
            const current = await readFacts()
            if (JSON.stringify(current) === reviewed) return
            facts = current
            throw Error(l.tableChanged)
          }
        }
        return sql
      }
      case 'PRIMARY KEY':
      case 'UNIQUE':
        return db.constraint(t, existing, { kind: type, columns })
      default:
        throw Error(l.unsupportedConstraint)
    }
  }
}

function tableForm(
  config: Context['config'],
  plan: Plan,
  catalog: Catalog,
  l: Messages,
  body: HTMLElement,
  db: Generator,
  existing?: { names: string[]; hasKey: boolean; current: Table },
) {
  const list = el('div')
  const rows = new Map<HTMLElement, () => Column>()
  function add(first = false) {
    const name = input(l.columnName, first ? 'id' : '')
    const type = select(db.types, l.dataType)
    const generated = input(l.generated)
    const value = input(l.defaultValue)
    value.placeholder = l.none
    const nullable = check(l.nullable, !first)
    const primary = check(l.primaryKey, first)
    primary.disabled = !!existing?.hasKey
    function sync() {
      if (primary.checked) nullable.checked = false
      nullable.disabled = primary.checked
    }
    primary.onchange = sync
    sync()
    const row = el('div', '', 'definition')
    row.append(
      field(l.columnName, name),
      field(l.dataType, type),
      field(l.defaultValue, value),
      field(l.generated, generated),
      field(l.nullable, nullable),
      field(l.primaryKey, primary),
      button(l.remove, () => {
        rows.delete(row)
        row.remove()
      }),
    )
    list.append(row)
    rows.set(row, () => ({
      name: name.value,
      type: type.value,
      defaultValue: value.value,
      generated: generated.value,
      nullable: nullable.checked,
      primary: primary.checked,
    }))
    return name
  }
  add(!existing)
  const columns = el('div')
  columns.append(
    list,
    button(l.addColumn, () => add().focus()),
    el('p', l.defaultsHelp, 'null'),
    el('p', l.generatedHelp, 'null'),
  )
  const definitions = (t: Table) =>
    db.columns(
      t,
      Array.from(rows.values(), (read) => read()),
      existing,
    )
  if (!existing) {
    body.append(columns)
    return definitions
  }
  const mode = select(
    [
      'Add columns',
      'Change column',
      'Rename column',
      'Drop column',
      'Create index',
      'Drop index',
      'Add constraint',
      'Drop constraint',
      'Rename table',
    ],
    l.change,
    [
      l.addColumns,
      l.changeColumn,
      l.renameColumn,
      l.dropColumn,
      l.createIndex,
      l.dropIndex,
      l.addConstraint,
      l.dropConstraint,
      l.renameTable,
    ],
  )
  const forms = [false, true].map((drop) =>
    columnForm(config, l, db.types, catalog.read, existing.current, existing.names, plan, drop),
  )
  const from = select(existing.names, l.currentName)
  const to = input(l.newName)
  const rename = el('div')
  rename.append(field(l.currentName, from), field(l.newName, to))
  const index = el('div')
  const indexName = input(l.indexName)
  const unique = check(l.uniqueIndex, false)
  index.append(field(l.indexName, indexName), field(l.uniqueIndex, unique))
  const selected = orderedColumns(l, index, existing.names)
  const constraint = el('div')
  const generateConstraint = constraintForm(config, l, constraint, db, catalog, existing, plan)
  const drops = (['index', 'constraint'] as const).map((kind) =>
    dropForm(config, l, catalog.read, existing.current, plan, kind),
  )
  const panels = [
    columns,
    forms[0].panel,
    rename,
    forms[1].panel,
    index,
    drops[0].panel,
    constraint,
    drops[1].panel,
    el('div'),
  ]
  const panelHost = el('div')
  function syncMode() {
    panelHost.replaceChildren(panels[mode.selectedIndex])
    // Read when first shown.
    drops.find((drop) => drop.panel === panels[mode.selectedIndex])?.load()
  }
  mode.onchange = syncMode
  syncMode()
  body.append(field(l.change, mode), panelHost)
  return (t: Table) => {
    switch (mode.value) {
      case 'Change column':
        return forms[0].generate(t)
      case 'Rename column':
        return db.rename(t, existing.names, from.value, to.value)
      case 'Drop column':
        return forms[1].generate(t)
      case 'Create index':
        return db.createIndex(t, indexName.value, existing.names, selected, unique.checked)
      case 'Drop index':
        return drops[0].generate(t)
      case 'Add constraint':
        return generateConstraint(t)
      case 'Drop constraint':
        return drops[1].generate(t)
      case 'Rename table':
        return ''
      default:
        return definitions(t)
    }
  }
}

function viewForm(
  l: Messages,
  body: HTMLElement,
  db: Generator,
  catalog: Catalog,
  current: Table,
  reviewInfo: HTMLElement,
  alter: boolean,
  allowSql: boolean,
) {
  const security = (mode: string) => el('p', format(l.visibility, { mode }))
  if (alter) {
    const original = el('pre', l.loadingColumns)
    const editor = el('textarea')
    editor.rows = 10
    editor.style.width = '100%'
    editor.setAttribute('aria-label', l.editSelect)
    editor.disabled = true
    const info = el('div')
    info.append(el('strong', l.stored), original, el('p', l.replaceWarning))
    body.append(info, field(l.editSelect, editor))
    let mode = ''
    void catalog
      .read(db.definition(current))
      .then(([row]) => {
        if (!body.isConnected) return
        if (typeof row?.[0] !== 'string' || !row[0].trim()) throw Error()
        original.textContent = row[0]
        editor.value = row[0].trim().replace(/;$/, '')
        mode = String(row[1])
        info.append(security(mode))
        if (row[3]) info.append(el('p', format(l.definer, { name: String(row[3]) })))
        if (
          !allowSql ||
          (row[2] !== undefined && row[2] !== 'NONE') ||
          ![db.security, 'DEFINER'].includes(mode)
        ) {
          info.append(el('p', l.unavailable))
          return
        }
        editor.disabled = false
      })
      .catch(() => {
        original.textContent = l.unavailable
      })
    return () => {
      if (editor.disabled) throw Error(l.unavailable)
      const sql = db.replaceView(current, editor.value, mode)
      reviewInfo.replaceChildren(info.cloneNode(true))
      if (/\bwhere\b/i.test(original.textContent ?? '') && !/\bwhere\b/i.test(editor.value))
        reviewInfo.append(el('strong', l.removedWhere))
      return sql
    }
  }
  const sources: Table[] = catalog.tables
  const conditions = el('div')
  const predicates = new Map<
    HTMLElement,
    () => { column: string; operator: string; value: string }
  >()
  const add = button(l.addCondition, () => {
    const row = el('div', '', 'definition')
    const col = select(
      choices.map((box) => box.value),
      l.columnName,
    )
    const op = select([...comparisons, 'IS NULL', 'IS NOT NULL'], l.checkOperator)
    const value = input(l.conditionValue)
    op.onchange = () => {
      value.disabled = op.value.startsWith('IS ')
    }
    row.append(
      field(l.columnName, col),
      field(l.checkOperator, op),
      field(l.conditionValue, value),
      button(l.removeCondition, () => {
        predicates.delete(row)
        row.remove()
      }),
    )
    predicates.set(row, () => ({ column: col.value, operator: op.value, value: value.value }))
    conditions.append(row)
  })
  reviewInfo.append(security(db.security))
  const source = select([l.sourcePrompt, ...sources.map(catalog.label)], l.source)
  const list = el('div', '', 'projection')

  body.append(field(l.source, source), list, conditions, add, security(db.security))
  let revision = 0
  let choices: HTMLInputElement[] = []
  async function load() {
    const token = ++revision
    const t = sources[source.selectedIndex - 1]
    add.disabled = true
    predicates.clear()
    conditions.replaceChildren()
    choices = []
    list.replaceChildren()
    if (!t) return
    list.append(el('span', l.loadingColumns))
    try {
      const names = await catalog.fields(t)
      if (token !== revision) return
      choices = names.map((name) => {
        const box = check(name, true)
        box.value = name
        return box
      })
      add.disabled = !choices.length
      list.replaceChildren(...choices.map((box) => field(box.value, box)))
    } catch (reason) {
      if (token === revision)
        list.textContent = reason instanceof Error ? reason.message : l.loadFailed
    }
  }
  source.onchange = load
  source.selectedIndex = sources.indexOf(current) + 1
  void load()
  return (t: Table) => {
    const selected = sources[source.selectedIndex - 1]
    if (!selected) throw Error(l.chooseSource)
    return db.view(
      t,
      selected,
      choices.filter((box) => box.checked).map((box) => box.value),
      Array.from(predicates.values(), (read) => read()),
    )
  }
}

export function editSchema(
  ctx: Context,
  action: SchemaAction,
  catalog: Catalog | { label: Catalog['label']; targets: Table[] },
  active?: Table,
  names: string[] = [],
  hasKey = false,
) {
  if (ctx.signal.aborted) return
  const targets = 'targets' in catalog ? catalog.targets : undefined
  const current = targets ? targets[0] : active
  const db = schemaDialect(ctx.config)
  const l = labels(ctx.config, schemaLabels)
  const heading = labels(ctx.config, sqlLabels)[action]
  const dialog = el('dialog', '', 'schema')
  dialog.setAttribute('aria-label', heading)
  const body = el('div')
  const destructive = action === 'dropTable' || action === 'truncateTable'
  const alter = action === 'alterTable' || action === 'alterView'
  const view = action === 'createView' || action === 'alterView'
  const title = view ? l.viewName : l.tableName
  const name = input(title, alter ? current?.name : '')
  name.readOnly = action === 'alterView'
  body.append(field(title, name))
  if (current?.schema) body.prepend(el('strong', format(l.schema, { name: current.schema })))
  if (action === 'createTable' && ctx.config.features?.import !== false) {
    const fromCsv = button(l.createCsv, () =>
      ctx.run(async () => {
        const { createCsv } = await import('./create-csv')
        if (ctx.signal.aborted || !dialog.open) return
        dialog.close()
        createCsv(ctx, current?.schema ?? '', catalog.label)
      }),
    )
    body.append(fromCsv)
  }
  const reviewInfo = el('div')
  if (destructive) {
    if (!current) return
    if (targets) {
      const list = el('ol')
      for (const table of targets) list.append(el('li', catalog.label(table), 'mono'))
      reviewInfo.append(list)
    }
    body.replaceChildren(el('strong', catalog.label(current)))
    const warning = targets
      ? action === 'dropTable'
        ? l.dropSelectedWarning
        : l.truncateSelectedWarning
      : action === 'dropTable'
        ? l.dropWarning
        : l.truncateWarning
    reviewInfo.prepend(el('strong', warning))
  }
  const plan: Plan = { warnings: [] }
  let generate: (target: Table) => string
  if (destructive) generate = (target) => db.destructive(action, target)
  else if (!('tables' in catalog)) return
  else
    generate =
      view && current
        ? viewForm(
            l,
            body,
            db,
            catalog,
            current,
            reviewInfo,
            alter,
            ctx.config.features?.console !== false,
          )
        : tableForm(
            ctx.config,
            plan,
            catalog,
            l,
            body,
            db,
            alter && current ? { names, hasKey, current } : undefined,
          )

  const error = el('div', '', 'error')
  error.tabIndex = -1
  error.setAttribute('role', 'alert')
  const preview = el('pre')
  preview.hidden = true
  const actions = bar()
  const cancel = button(l.cancel, () => dialog.close())
  function edit() {
    reviewInfo.hidden = true
    body.hidden = false
    preview.hidden = true
    actions.replaceChildren(cancel, button(l.previewSql, review, 'primary'))
  }
  function review() {
    const target =
      destructive && current ? current : { schema: current?.schema ?? '', name: name.value }
    const statements: string[] = []
    const renamed = action === 'alterTable' && current && current.name !== target.name
    plan.warnings.length = 0
    plan.verify = undefined
    plan.acknowledge = undefined
    try {
      if (renamed) statements.push(db.renameTable(current, target.name))
      if (targets) statements.push(...targets.map(generate))
      else {
        const change = generate(target)
        if (change) statements.push(change)
      }
      if (!statements.length) throw Error(action === 'alterTable' ? l.noChanges : l.invalidRename)
    } catch (reason) {
      error.textContent = reason instanceof Error ? reason.message : String(reason)
      error.focus()
      return
    }
    error.replaceChildren()
    body.hidden = true
    preview.textContent = statements.join(';\n')
    preview.hidden = false
    const back = button(l.backToForm, () => {
      edit()
      name.focus()
    })
    const confirm = button(
      l.confirmChange,
      async () => {
        if (confirm.disabled || !dialog.open) return
        confirm.disabled = back.disabled = cancel.disabled = true
        confirm.textContent = l.applying
        dialog.oncancel = (event) => event.preventDefault()
        function reload() {
          dialog.close()
          const label = catalog.label(target)
          ctx.state.delete('schema')
          if (renamed) ctx.state.delete(`filters:${catalog.label(current)}`)
          if (!targets) ctx.state.delete(`filters:${label}`)
          if (targets) {
            for (const table of targets.slice(0, completed)) {
              const key = catalog.label(table)
              ctx.state.delete(`filters:${key}`)
              if (action === 'dropTable' && ctx.state.get('table') === key)
                ctx.state.delete('table')
            }
          } else if (action === 'dropTable') ctx.state.delete('table')
          else ctx.state.set('table', label)
          ctx.refresh()
        }
        let completed = 0
        try {
          await plan.verify?.()
          if ('read' in catalog) await db.checkText(statements, catalog.read)
          for (const sql of statements) {
            if (ctx.signal.aborted) return
            await ctx.state.change(ctx.signal, () => ctx.send({ type: 'query', sql }))
            completed++
          }
          if (ctx.signal.aborted) return
        } catch (reason) {
          if (ctx.signal.aborted) return
          const problem = reason instanceof Error ? reason : Error(String(reason))
          if (completed || targets) {
            const message = targets
              ? format(l.batchFailed, {
                  count: String(completed),
                  table: catalog.label(targets[completed]),
                })
              : l.partialChange
            error.textContent = `${message} ${problem.message}`
            actions.replaceChildren(button(l.close, reload))
            dialog.oncancel = (event) => {
              event.preventDefault()
              reload()
            }
            error.focus()
            ctx.config.onError?.(new Error(message, { cause: problem }), {
              operation: 'schema',
            })
            return
          }
          dialog.oncancel = null
          cancel.disabled = false
          edit()
          error.textContent = problem.message
          error.focus()
          ctx.config.onError?.(problem, { operation: 'schema' })
          return
        }
        reload()
        ctx.config.onEvent?.('saved', { count: completed })
      },
      'primary',
    )
    if (action === 'alterTable')
      reviewInfo.replaceChildren(...plan.warnings.map((text) => el('strong', text)))
    reviewInfo.hidden = false
    actions.replaceChildren(cancel, confirm, ...(targets ? [] : [back]))
    const lossy = destructive || plan.warnings.length > 0
    if (view || lossy) {
      const caption = plan.acknowledge ?? (lossy ? l.acceptLoss : l.acknowledge)
      const ack = check(caption, false)
      confirm.disabled = true
      ack.onchange = () => {
        confirm.disabled = !ack.checked
      }
      actions.insertBefore(field(caption, ack), confirm)
      confirm.addEventListener('click', () => {
        ack.disabled = true
      })
    }
    back.focus()
  }
  edit()
  dialog.append(el('style', css), el('h3', heading), body, reviewInfo, preview, error, actions)
  dialog.onclose = () => dialog.remove()
  ctx.root.append(dialog)
  dialog.showModal()
  if (destructive) {
    review()
    cancel.focus()
  }
}
