import type { Catalog } from '../core/catalog'
import { bar, button, type Context, el } from '../core/ui'
import type { Table } from '../dialects/sql'
import { labels } from '../messages'
import { schemaLabels } from '../messages/schema'

export function selectionBar(
  ctx: Context,
  catalog: Catalog,
  selected: Set<Table>,
  label: (table: Table) => string,
  draw: () => void,
) {
  const l = labels(ctx.config, schemaLabels)
  function review(action: 'dropTable' | 'truncateTable', targets: Table[]) {
    ctx.run(async () => {
      targets = await catalog.confirmed(targets)
      const { editSchema } = await import('./schema')
      // Waiting for the list may have let another dialog open.
      if (!targets.length || ctx.signal.aborted || ctx.root.querySelector('dialog[open]')) return
      editSchema(ctx, action, { label, targets })
    })
  }
  const controls = bar(
    el('strong', ctx.i18n.count('tables', selected.size)),
    button(l.truncateSelected, () => review('truncateTable', [...selected])),
    button(l.dropSelected, () => review('dropTable', [...selected])),
    button(l.clearSelection, () => {
      selected.clear()
      controls.remove()
      draw()
    }),
  )
  return controls
}
