import { el, select } from '../core/ui'
import { constraintDialect, type DropKind, type TableObject } from '../dialects/constraint'
import type { Table } from '../dialects/sql'
import type { labels } from '../messages'
import type { schemaLabels } from '../messages/schema'
import type { Config, Statement } from '../types'
import { field, type Plan } from './column-form'

type Messages = ReturnType<typeof labels<typeof schemaLabels>>

/** The panel that drops one index or constraint of a table. */
export function dropForm(
  config: Config,
  l: Messages,
  read: (statement: Statement, names: string[]) => Promise<unknown[][]>,
  table: Table,
  plan: Plan,
  kind: DropKind,
) {
  const db = constraintDialect(config)
  const title = kind === 'index' ? l.indexToDrop : l.constraintToDrop
  const panel = el('div')
  const choice = select([], title)
  const details = el('div')
  panel.append(field(title, choice), details)
  let items: TableObject[] | undefined
  let problem = ''
  let loading = false
  const chosen = () => items?.[choice.selectedIndex - 1]
  function show() {
    const item = chosen()
    details.replaceChildren()
    if (!item) {
      if (items && !items.length) details.append(el('p', l.noObjects, 'null'))
      return
    }
    details.append(el('p', item.definition, 'mono'))
    try {
      db.drop(table, kind, item)
    } catch (reason) {
      details.append(el('p', reason instanceof Error ? reason.message : String(reason), 'null'))
    }
  }
  async function load() {
    if (loading || items) return
    loading = true
    problem = ''
    details.textContent = l.loading
    try {
      items = await db.list(table, kind, read)
      choice.replaceChildren(
        new Option(l.chooseObject, ''),
        ...items.map((item) => new Option(`${item.name} · ${item.kind}`)),
      )
      show()
    } catch (reason) {
      problem = reason instanceof Error ? reason.message : l.objectsUnreadable
      details.textContent = problem
    }
    loading = false
  }
  choice.onchange = show
  return {
    panel,
    load,
    generate(target: Table) {
      const item = chosen()
      if (!item) {
        const message = problem || (items ? l.chooseObject : l.loading)
        void load()
        throw Error(message)
      }
      const sql = db.drop(target, kind, item)
      plan.warnings.push(...db.warnings(item))
      plan.acknowledge = l.acceptRemoval
      const reviewed = JSON.stringify(item)
      plan.verify = async () => {
        const current = await db.list(table, kind, read)
        const same = (other: TableObject) => other.kind === item.kind && other.name === item.name
        if (JSON.stringify(current.find(same)) === reviewed) return
        items = undefined
        choice.replaceChildren()
        void load()
        throw Error(l.objectChanged)
      }
      return sql
    },
  }
}
