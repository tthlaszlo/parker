import { bar, button, type Context, el, input, select } from '../core/ui'
import { type Column, schemaDialect } from '../dialects/schema'
import type { Table } from '../dialects/sql'
import css from './schema.css?inline'

export type SchemaAction = 'Create table' | 'Alter table' | 'Create view' | 'Alter view'
type Generator = ReturnType<typeof schemaDialect>
type Catalog = {
  tables: Table[]
  label: (table: Table) => string
  fields: (table: Table) => Promise<string[]>
}

function field(title: string, control: HTMLElement) {
  const label = el('label', title)
  label.append(control)
  return label
}

function check(title: string, checked: boolean) {
  const box = input(title)
  box.type = 'checkbox'
  box.checked = checked
  return box
}

function tableForm(
  body: HTMLElement,
  db: Generator,
  existing?: { names: string[]; hasKey: boolean },
) {
  const list = el('div')
  const rows = new Map<HTMLElement, () => Column>()
  function add(first = false) {
    const name = input('Column name', first ? 'id' : '')
    const type = select(db.types, 'Data type')
    const value = input('Default')
    value.placeholder = 'None'
    const nullable = check('Nullable', !first)
    const primary = check('Primary key', first)
    primary.disabled = !!existing?.hasKey
    function sync() {
      if (primary.checked) nullable.checked = false
      nullable.disabled = primary.checked
    }
    primary.onchange = sync
    sync()
    const row = el('div', '', 'definition')
    row.append(
      field('Column name', name),
      field('Data type', type),
      field('Default', value),
      field('Nullable', nullable),
      field('Primary key', primary),
      button('Remove', () => {
        rows.delete(row)
        row.remove()
      }),
    )
    list.append(row)
    rows.set(row, () => ({
      name: name.value,
      type: type.value,
      defaultValue: value.value,
      nullable: nullable.checked,
      primary: primary.checked,
    }))
    return name
  }
  add(!existing)
  const columns = el('div')
  columns.append(
    list,
    button('Add column', () => add().focus()),
    el(
      'p',
      'Leave defaults blank to omit them. Use unquoted text, true or false for booleans, YYYY-MM-DD for dates and CURRENT_TIMESTAMP for timestamps.',
      'null',
    ),
  )
  const mode = select(['Add columns', 'Rename column'], 'Change')
  const from = select(existing?.names ?? [], 'Current name')
  const to = input('New name')
  if (existing) {
    const rename = el('div')
    rename.append(field('Current name', from), field('New name', to))
    rename.hidden = true
    mode.onchange = () => {
      columns.hidden = mode.selectedIndex === 1
      rename.hidden = !columns.hidden
    }
    body.append(field('Change', mode), rename)
  }
  body.append(columns)
  return (t: Table) =>
    existing && mode.selectedIndex === 1
      ? db.rename(t, existing.names, from.value, to.value)
      : db.columns(
          t,
          Array.from(rows.values(), (read) => read()),
          existing,
        )
}

function viewForm(
  body: HTMLElement,
  db: Generator,
  catalog: Catalog,
  current: Table,
  previous?: string[],
) {
  const sources = catalog.tables.filter((t) => !previous || t !== current)
  const source = select(['Choose a source', ...sources.map(catalog.label)], 'Source')
  const list = el('div', '', 'projection')
  if (previous)
    body.append(
      el(
        'p',
        'This replaces the entire view definition, including any filters and joins. Check which rows will become visible.',
      ),
    )
  body.append(field('Source', source), list)
  let revision = 0
  let choices: HTMLInputElement[] = []
  async function load() {
    const token = ++revision
    const t = sources[source.selectedIndex - 1]
    choices = []
    list.replaceChildren()
    if (!t) return
    list.append(el('span', 'Loading columns…'))
    try {
      const names = await catalog.fields(t)
      if (token !== revision) return
      choices = names.map((name) => {
        const box = check(name, !previous || previous.includes(name))
        box.value = name
        return box
      })
      list.replaceChildren(...choices.map((box) => field(box.value, box)))
    } catch (reason) {
      if (token === revision)
        list.textContent = reason instanceof Error ? reason.message : 'Cannot load columns.'
    }
  }
  source.onchange = load
  if (!previous) {
    source.selectedIndex = sources.indexOf(current) + 1
    void load()
  }
  return (t: Table) => {
    const selected = sources[source.selectedIndex - 1]
    if (!selected) throw Error('Choose a source.')
    return db.view(
      t,
      selected,
      choices.filter((box) => box.checked).map((box) => box.value),
      previous,
    )
  }
}

export function editSchema(
  ctx: Context,
  action: SchemaAction,
  catalog: Catalog,
  current?: Table,
  names: string[] = [],
  hasKey = false,
) {
  if (ctx.signal.aborted) return
  const db = schemaDialect(ctx.config)
  const dialog = el('dialog', '', 'schema')
  dialog.setAttribute('aria-label', action)
  const body = el('div')
  const alter = action === 'Alter table' || action === 'Alter view'
  const view = action === 'Create view' || action === 'Alter view'
  const title = view ? 'View name' : 'Table name'
  const name = input(title, alter ? current?.name : '')
  name.readOnly = alter
  body.append(field(title, name))
  if (current?.schema) body.prepend(el('strong', `Schema · ${current.schema}`))
  const generate =
    view && current
      ? viewForm(body, db, catalog, current, alter ? names : undefined)
      : tableForm(body, db, alter ? { names, hasKey } : undefined)

  const error = el('div', '', 'error')
  error.tabIndex = -1
  error.setAttribute('role', 'alert')
  const preview = el('pre')
  preview.hidden = true
  const actions = bar()
  const cancel = button('Cancel', () => dialog.close())
  function edit() {
    body.hidden = false
    preview.hidden = true
    actions.replaceChildren(cancel, button('Preview SQL', review, 'primary'))
  }
  function review() {
    const target = { schema: current?.schema ?? '', name: name.value }
    let sql: string
    try {
      sql = generate(target)
    } catch (reason) {
      error.textContent = reason instanceof Error ? reason.message : String(reason)
      error.focus()
      return
    }
    error.replaceChildren()
    body.hidden = true
    preview.textContent = sql
    preview.hidden = false
    const back = button('Back to form', () => {
      edit()
      name.focus()
    })
    const confirm = button(
      'Confirm change',
      async () => {
        if (confirm.disabled || !dialog.open) return
        confirm.disabled = back.disabled = cancel.disabled = true
        confirm.textContent = 'Applying…'
        dialog.oncancel = (event) => event.preventDefault()
        try {
          await ctx.send({ type: 'query', sql })
        } catch (reason) {
          if (ctx.signal.aborted) return
          const problem = reason instanceof Error ? reason : Error(String(reason))
          dialog.oncancel = null
          cancel.disabled = false
          edit()
          error.textContent = problem.message
          error.focus()
          ctx.config.onError?.(problem, { operation: 'schema' })
          return
        }
        dialog.close()
        const label = catalog.label(target)
        ctx.state.delete('catalog')
        ctx.state.delete('schema')
        ctx.state.delete(`filters:${label}`)
        ctx.state.set('table', label)
        ctx.refresh()
        ctx.config.onEvent?.('saved', { count: 1 })
      },
      'primary',
    )
    actions.replaceChildren(cancel, confirm, back)
    back.focus()
  }
  edit()
  dialog.append(el('style', css), el('h3', action), body, preview, error, actions)
  dialog.onclose = () => dialog.remove()
  ctx.root.append(dialog)
  dialog.showModal()
}
