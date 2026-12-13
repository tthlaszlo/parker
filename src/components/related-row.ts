import { bar, button, el, show } from '../core/ui'
import type { Reference } from '../dialects/fields'
import { format, type Localization } from '../messages'
import { normalize } from '../transport'
import type { QueryResult } from '../types'
import { gridSkeleton } from './grid'

export type RelatedRow = {
  source: string
  target: Reference
  value: unknown
  signal: AbortSignal
  close: () => void
}

export function relatedRow(
  { l }: Localization,
  { source, target, signal, close }: RelatedRow,
  load: () => Promise<QueryResult>,
  open?: () => void,
) {
  const panel = el('section', '', 'related')
  panel.setAttribute('aria-label', format(l.relatedRow, { table: target.name }))
  const title = el('strong', target.schema + '.' + target.name, 'mono')
  const mapping = el('span', source + ' → ' + target.key, 'grow mono')
  const header = bar(title, mapping)
  if (open) header.append(button(l.openTable, open))
  header.append(button('×', close, '', l.close))
  const body = el('div', '', 'related-data mono')
  const status = el('span', l.loading, 'sr')
  status.setAttribute('role', 'status')
  body.append(status, gridSkeleton(2, 3, 34))
  body.setAttribute('aria-busy', 'true')
  body.setAttribute('aria-live', 'polite')
  panel.append(header, body)
  panel.onkeydown = (event) => {
    if (event.key === 'Escape') close()
  }
  async function render() {
    try {
      const result = await load()
      if (signal.aborted) return
      const { columns, rows } = normalize(result)
      if (!rows.length) {
        body.textContent = l.noRows
        return
      }
      const table = el('table')
      const head = table.createTHead().insertRow()
      const row = table.createTBody().insertRow()
      for (const [i, name] of columns.entries()) {
        head.append(el('th', name))
        const value = rows[0][i]
        const cell = row.insertCell()
        cell.textContent = value === null ? l.nullValue : show(value)
        cell.title = cell.textContent.slice(0, 1000)
      }
      body.replaceChildren(table)
    } catch {
      if (!signal.aborted) body.textContent = l.requestFailed
    } finally {
      if (!signal.aborted) body.removeAttribute('aria-busy')
    }
  }
  void render()
  return panel
}
