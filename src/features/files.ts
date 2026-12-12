import { type Context, dialog, el, select, show } from '../core/ui'
import { labels } from '../messages'
import { fileLabels } from '../messages/files'
export function exportDialog(
  ctx: Context,
  columns: string[],
  rows: unknown[][],
  all?: (signal: AbortSignal, progress: (count: number) => void) => Promise<unknown[][]>,
) {
  const l = labels(ctx.config, fileLabels)
  const { count } = ctx.i18n
  const format = select(['CSV', 'JSON', 'XLSX'], l.fileFormat),
    scope = select(all ? [l.currentRows, l.filteredRows] : [l.currentRows], l.scope)
  dialog(
    ctx,
    count('exportRows', rows.length),
    section(scope, format),
    async () => {
      const cancel = new AbortController(),
        progress = el('progress'),
        stop = el('button', l.cancelExport),
        panel = section(progress, stop)
      progress.setAttribute('aria-label', l.export)
      stop.onclick = () => cancel.abort()
      ctx.main.prepend(panel)
      const signal = AbortSignal.any([ctx.signal, cancel.signal])
      try {
        if (scope.selectedIndex && all)
          rows = await all(signal, (n) => {
            stop.textContent = count('exportProgress', n)
          })
        signal.throwIfAborted()
        let blob: Blob
        if (format.value === 'XLSX')
          blob = await (await import('./xlsx')).xlsx([columns, ...rows], l)
        else if (format.value === 'CSV')
          blob = new Blob(
            [
              (await import('papaparse')).default.unparse(
                [columns, ...rows.map((row) => row.map((v) => (v == null ? '' : show(v))))],
                { escapeFormulae: true },
              ),
            ],
            { type: 'text/csv' },
          )
        else blob = new Blob([JSON.stringify({ columns, rows })], { type: 'application/json' })
        signal.throwIfAborted()
        const a = el('a')
        a.href = URL.createObjectURL(blob)
        a.download = 'export.' + format.value.toLowerCase()
        a.click()
        setTimeout(() => URL.revokeObjectURL(a.href), 10000)
      } finally {
        panel.remove()
      }
    },
    l.download,
  )
}
function section(...children: HTMLElement[]) {
  const e = el('section')
  e.append(...children)
  return e
}
export function importDialog(
  ctx: Context,
  fields: string[],
  save: (records: Record<string, string>[]) => Promise<void>,
) {
  const l = labels(ctx.config, fileLabels)
  const limit = 1000
  const file = el('input')
  file.type = 'file'
  file.setAttribute('aria-label', l.csvFile)
  file.accept = '.csv'
  dialog(
    ctx,
    ctx.i18n.count('importRows', limit),
    file,
    async () => {
      const source = file.files?.[0]
      if (!source || source.size > 5_000_000) throw Error(l.selectCsv)
      const parsed = (await import('papaparse')).default.parse<string[]>(await source.text(), {
        skipEmptyLines: true,
        delimiter: ',',
      })
      const [headers, ...rows] = parsed.data
      if (
        parsed.errors.length ||
        !headers ||
        headers.some((h) => !fields.includes(h)) ||
        new Set(headers).size !== headers.length ||
        !rows.length ||
        rows.length > limit ||
        rows.some((r) => r.length !== headers.length)
      )
        throw Error(l.invalidCsv)
      await save(rows.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]]))))
    },
    l.import,
  )
}
