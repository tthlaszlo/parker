import { bar, type Context, dialog, el, select } from '../core/ui'
import { labels } from '../messages'
import { fileLabels } from '../messages/files'
import { download, streamExport } from './stream'

export function exportDialog(
  ctx: Context,
  columns: string[],
  rows: unknown[][],
  all?: (signal: AbortSignal) => AsyncIterable<unknown[][]>,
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
        panel = bar(progress, stop)
      progress.setAttribute('aria-label', l.export)
      stop.onclick = () => {
        cancel.abort()
        panel.remove()
      }
      ctx.root.append(panel)
      const signal = AbortSignal.any([ctx.signal, cancel.signal])
      function* current() {
        for (let i = 0; i < rows.length; i += 500) yield rows.slice(i, i + 500)
      }
      async function* batches() {
        let written = 0
        const source = scope.selectedIndex && all ? all(signal) : current()
        for await (const batch of source) {
          signal.throwIfAborted()
          yield batch
          written += batch.length
          stop.textContent = count('exportProgress', written)
          // Give input and rendering a turn even with an in-memory adapter.
          await new Promise((resolve) => setTimeout(resolve, 0))
          signal.throwIfAborted()
        }
      }
      try {
        if (format.value === 'XLSX') {
          const { xlsx } = await import('./xlsx')
          const blob = await xlsx(columns, batches(), signal, l)
          signal.throwIfAborted()
          download(blob, 'export.xlsx')
        } else {
          await streamExport(
            format.value,
            columns,
            batches(),
            signal,
            l.downloadSize,
            ctx.config.openExport,
          )
        }
      } catch (error) {
        if (!signal.aborted) throw error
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
