import { el, input, select } from '../core/ui'
import { type ColumnState, columnDialect } from '../dialects/column'
import type { schemaDialect } from '../dialects/schema'
import type { Table } from '../dialects/sql'
import { format, type labels } from '../messages'
import type { schemaLabels } from '../messages/schema'
import type { Config, Statement } from '../types'

/** What a reviewed change needs before it may be sent. */
export type Plan = {
  /** Shown with the statements. The change then needs the data loss acknowledgement. */
  warnings: string[]
  /** The acknowledgement's caption, where the change is not about data loss. */
  acknowledge?: string
  /** Fails when the server no longer matches what the statements were made from. */
  verify?: () => Promise<void>
}
type Messages = ReturnType<typeof labels<typeof schemaLabels>>

export function field(title: string, control: HTMLElement) {
  const label = el('label', title)
  label.append(control)
  return label
}

export function check(title: string, checked: boolean) {
  const box = input(title)
  box.type = 'checkbox'
  box.checked = checked
  return box
}

/** The panel that changes or drops one existing column, chosen from the given names. */
export function columnForm(
  config: Config,
  l: Messages,
  types: ReturnType<typeof schemaDialect>['types'],
  read: (statement: Statement, names: string[]) => Promise<unknown[][]>,
  table: Table,
  names: string[],
  plan: Plan,
  drop: boolean,
) {
  const db = columnDialect(config)
  const panel = el('div')
  const choice = select(['', ...names], l.columnName, [l.chooseColumn, ...names])
  const details = el('div')
  panel.append(field(l.columnName, choice), details)
  let state: ColumnState | undefined
  let revision = 0
  let generate = (_target: Table): string => {
    throw Error(l.chooseColumn)
  }
  function note(text: string) {
    return el('p', text, 'null')
  }
  function dropDetails(column: ColumnState) {
    // A MySQL-family foreign key and its index share a name.
    const owners = [...new Set(column.owners.map((owner) => owner.name))].join(', ')
    generate = (target) => {
      const sql = db.drop(target, column)
      plan.warnings.push(l.dropColumnWarning)
      if (owners) plan.warnings.push(format(l.alsoDropped, { names: owners }))
      return sql
    }
    // Says which column was read, before anything is reviewed.
    details.append(el('p', column.type, 'mono'))
    try {
      db.drop(table, column)
    } catch (reason) {
      details.append(note(reason instanceof Error ? reason.message : String(reason)))
    }
  }
  function changeDetails(column: ColumnState) {
    const offered = types.filter((type) => !db.same(column.type, type))
    const type = select(['', ...offered], l.dataType, [
      format(l.keepType, { type: column.type }),
      ...offered,
    ])
    // Identity columns take the integer types only.
    if (column.identity)
      for (const option of type.options) option.disabled = !/^(|INTEGER|BIGINT)$/.test(option.value)
    const nullable = check(l.nullable, column.nullable)
    const action = select(['keep', 'set', 'drop'], l.defaultAction, [
      format(l.keepDefault, { value: column.fallback ?? l.none }),
      l.setDefault,
      l.dropDefault,
    ])
    action.options[2].disabled = column.fallback === null
    const value = input(l.newDefault)
    const valueField = field(l.newDefault, value)
    valueField.hidden = true
    action.onchange = () => {
      valueField.hidden = action.value !== 'set'
    }
    type.disabled = column.generated
    nullable.disabled = column.generated || column.identity || (column.primary && !column.nullable)
    action.disabled = column.generated || column.identity
    details.append(
      field(l.dataType, type),
      field(l.nullable, nullable),
      field(l.defaultAction, action),
      valueField,
    )
    if (column.generated) details.append(note(l.generatedColumn))
    else if (column.identity) details.append(note(l.identityColumn))
    else if (column.primary) details.append(note(l.primaryColumn))
    if (column.definition?.inexact) details.append(note(l.inexactDefinition))
    else if (column.definition?.masked) details.append(note(l.maskedDefinition))
    generate = (target) => {
      const sql = db.alter(target, column, {
        type: type.value,
        nullable: nullable.checked,
        default: action.value as 'keep' | 'set' | 'drop',
        value: value.value,
      })
      if (sql && type.value) plan.warnings.push(l.typeWarning)
      if (sql && type.value && column.serial) plan.warnings.push(l.serialWarning)
      if (sql && config.dialect !== 'postgresql' && column.nullable && !nullable.checked)
        plan.warnings.push(l.nullWarning)
      return sql
    }
  }
  async function load() {
    const token = ++revision
    const name = choice.value
    state = undefined
    details.replaceChildren()
    generate = () => {
      throw Error(name ? l.loadingColumns : l.chooseColumn)
    }
    if (!name) return
    details.textContent = l.loadingColumns
    try {
      const column = await db.read(table, name, read)
      if (token !== revision) return
      state = column
      details.replaceChildren()
      if (drop) dropDetails(column)
      else changeDetails(column)
    } catch (reason) {
      if (token !== revision) return
      const message = reason instanceof Error ? reason.message : l.columnUnreadable
      details.textContent = message
      generate = () => {
        throw Error(message)
      }
    }
  }
  choice.onchange = load
  return {
    panel,
    generate(target: Table) {
      const sql = generate(target)
      const column = state
      if (sql && column)
        plan.verify = async () => {
          const current = await db.read(table, column.name, read)
          if (current.revision === column.revision) return
          void load()
          throw Error(l.columnChanged)
        }
      return sql
    },
  }
}
