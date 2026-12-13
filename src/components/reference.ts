import { button, el, input } from '../core/ui'
import type { Reference } from '../dialects/fields'
import { dialect } from '../dialects/sql'
import { format } from '../messages'
import { normalize, transport } from '../transport'
import type { Config } from '../types'
import type { EditorLabels } from './field-editor'

export function referencePicker(
  config: Config,
  signal: AbortSignal,
  l: EditorLabels,
  ref: Reference,
  box: HTMLInputElement,
) {
  const db = dialect(config)
  const panel = el('details', '', 'ref-picker')
  const search = input(format(l.findRelated, { table: ref.name }))
  const summary = el('summary', search.placeholder)
  box.addEventListener('input', () => {
    summary.textContent = search.placeholder
  })
  const results = el('div', '', 'ref-results')
  results.setAttribute('aria-live', 'polite')
  panel.append(summary, search, results)
  let current: AbortController | undefined
  let timer: number | undefined
  let caption: string | undefined
  function stop() {
    window.clearTimeout(timer)
    current?.abort()
  }
  signal.addEventListener('abort', stop, { once: true })
  async function load(offset = 0) {
    stop()
    current = new AbortController()
    const active = AbortSignal.any([signal, current.signal])
    const send = transport(config, active)
    results.textContent = l.loading
    try {
      if (!caption) {
        const data = await send({ type: 'query', ...db.referenceLabel(ref) })
        active.throwIfAborted()
        const column = normalize(data, ['caption']).rows[0]?.[0]
        caption = typeof column === 'string' && !column.includes('\0') ? column : ref.key
      }
      const data = await send({ type: 'query', ...db.lookup(ref, caption, search.value, offset) })
      active.throwIfAborted()
      const rows = normalize(data, ['ref_id', 'ref_label']).rows
      results.replaceChildren()
      for (const [id, label] of rows.slice(0, 20)) {
        const text =
          label == null || String(id) === String(label) ? String(id) : `${label} (#${id})`
        results.append(
          button(text, () => {
            box.value = String(id)
            box.dispatchEvent(new Event('input', { bubbles: true }))
            summary.textContent = text
            panel.open = false
            box.focus()
          }),
        )
      }
      if (!rows.length) results.textContent = l.noMatches
      if (offset) results.append(button(l.previous, () => load(offset - 20)))
      if (rows.length > 20) results.append(button(l.next, () => load(offset + 20)))
      results.scrollTop = 0
      if (panel.open) panel.scrollIntoView({ block: 'nearest' })
    } catch {
      if (!active.aborted) results.textContent = l.requestFailed
    }
  }
  panel.ontoggle = () => {
    if (!panel.open) return stop()
    search.focus()
    void load()
  }
  search.oninput = () => {
    stop()
    results.textContent = l.loading
    timer = window.setTimeout(() => void load(), 200)
  }
  return panel
}
