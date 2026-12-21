import { bar, button, type Context, el } from '../core/ui'
import type { Table } from '../dialects/sql'
import { labels } from '../messages'
import { schemaLabels } from '../messages/schema'

export function selectionBar(
  ctx: Context,
  selected: Set<Table>,
  label: (table: Table) => string,
  draw: () => void,
) {
  const l = labels(ctx.config, schemaLabels)
  function review(action: 'dropTable' | 'truncateTable', targets: Table[]) {
    ctx.run(async () => {
      if (!targets.length) return
      const { editSchema } = await import('./schema')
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
