import { type Context, dialog, el, select, show } from '../core/ui'
export function exportDialog(
  ctx: Context,
  columns: string[],
  rows: unknown[][],
  all?: (signal: AbortSignal, progress: (count: number) => void) => Promise<unknown[][]>,
) {
  const format = select(['CSV', 'JSON', 'XLSX'], 'Format'),
    scope = select(all ? ['Current rows', 'All filtered rows'] : ['Current rows'], 'Scope')
  dialog(
    ctx,
    'Export ' + rows.length + ' rows',
    section(scope, format),
    async () => {
      const cancel = new AbortController(),
        progress = el('progress'),
        stop = el('button', 'Cancel export'),
        panel = section(progress, stop)
      stop.onclick = () => cancel.abort()
      ctx.main.prepend(panel)
      const signal = AbortSignal.any([ctx.signal, cancel.signal])
      try {
        if (scope.selectedIndex && all)
          rows = await all(signal, (n) => {
            stop.textContent = 'Cancel export · ' + n
          })
        signal.throwIfAborted()
        let blob: Blob
        if (format.value === 'XLSX') blob = await (await import('./xlsx')).xlsx([columns, ...rows])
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
    'Download',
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
  const file = el('input')
  file.type = 'file'
  file.accept = '.csv'
  dialog(
    ctx,
    'Insert CSV rows (up to 1,000)',
    file,
    async () => {
      const source = file.files?.[0]
      if (!source || source.size > 5_000_000) throw Error('Select a CSV under 5 MB')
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
        rows.length > 1000 ||
        rows.some((r) => r.length !== headers.length)
      )
        throw Error('Invalid CSV rows or column names')
      await save(rows.map((row) => Object.fromEntries(headers.map((h, i) => [h, row[i]]))))
    },
    'Import',
  )
}
