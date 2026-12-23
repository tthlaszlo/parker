import { bar, button, type Context, dialog, el, select, show } from '../core/ui'
import { labels } from '../messages'
import { fileLabels } from '../messages/files'
import { inlineLabels } from '../messages/inline'
import { download, streamExport } from './stream'

const allLabels = (ctx: Context) =>
  labels(ctx.config, { ...fileLabels, clipboardError: inlineLabels.clipboardError })

async function encode(format: string, columns: string[], records: unknown[][]) {
  if (format === 'JSON')
    return JSON.stringify(
      records.map((row) => Object.fromEntries(columns.map((name, i) => [name, row[i]]))),
    )
  const tabs = format === 'TSV'
  return (await import('papaparse')).default.unparse(
    [
      columns,
      ...records.map((row) =>
        row.map((value) =>
          value == null || typeof value === 'number' || typeof value === 'boolean'
            ? value
            : show(value),
        ),
      ),
    ],
    {
      delimiter: tabs ? '\t' : ',',
      // Spreadsheets take plain tabs, so quote only what would break a row.
      quotes: tabs ? false : (value) => typeof value === 'string',
      escapeFormulae: true,
    },
  )
}

async function save(
  ctx: Context,
  format: string,
  columns: string[],
  source: (signal: AbortSignal) => AsyncIterable<unknown[][]> | Iterable<unknown[][]>,
) {
  const l = allLabels(ctx)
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
  async function* batches() {
    let written = 0
    for await (const batch of source(signal)) {
      signal.throwIfAborted()
      yield batch
      written += batch.length
      stop.textContent = ctx.i18n.count('exportProgress', written)
      // Give input and rendering a turn even with an in-memory adapter.
      await new Promise((resolve) => setTimeout(resolve, 0))
      signal.throwIfAborted()
    }
  }
  try {
    if (format === 'XLSX') {
      const { xlsx } = await import('./xlsx')
      const blob = await xlsx(columns, batches(), signal, l)
      signal.throwIfAborted()
      download(blob, 'export.xlsx')
    } else {
      await streamExport(format, columns, batches(), signal, l.downloadSize, ctx.config.openExport)
    }
  } catch (error) {
    if (!signal.aborted) throw error
  } finally {
    panel.remove()
  }
}
function* chunks(records: unknown[][]) {
  for (let i = 0; i < records.length; i += 500) yield records.slice(i, i + 500)
}

/** Copies or downloads the selected rows from the menu of their button. */
export async function transferRows(
  ctx: Context,
  anchor: HTMLButtonElement,
  copy: boolean,
  format: string,
  columns: string[],
  records: unknown[][],
) {
  const l = allLabels(ctx)
  ctx.root.querySelector<HTMLElement>('.menu')?.hidePopover()
  if (!copy) return save(ctx, format, columns, () => chunks(records))
  const text = await encode(format, columns, records)
  if (ctx.signal.aborted) return
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    throw Error(l.clipboardError)
  }
  const caption = anchor.querySelector('span')
  if (!caption) return
  caption.textContent = l.copied
  setTimeout(() => {
    caption.textContent = l.copyRows
  }, 1500)
}

export function exportDialog(
  ctx: Context,
  columns: string[],
  rows: unknown[][],
  selected: ReadonlySet<number>,
  all?: (signal: AbortSignal) => AsyncIterable<unknown[][]>,
) {
  const l = allLabels(ctx)
  const { count } = ctx.i18n
  const subset = selected.size ? rows.filter((_, i) => selected.has(i)) : []
  const scopes = [l.currentRows]
  if (subset.length) scopes.unshift(l.selectedRowsScope)
  if (all) scopes.push(l.filteredRows)
  const format = select(['CSV', 'JSON', 'XLSX'], l.fileFormat),
    scope = select(scopes, l.scope)
  const filtered = () => !!all && scope.selectedIndex === scopes.length - 1
  const currentRows = () => (subset.length && scope.selectedIndex === 0 ? subset : rows)
  function copy(csv: boolean) {
    const action = button(csv ? l.copyCsv : l.copyJson, () =>
      ctx.run(async () => {
        const text = await encode(csv ? 'CSV' : 'JSON', columns, currentRows())
        if (ctx.signal.aborted || !action.isConnected) return
        try {
          await navigator.clipboard.writeText(text)
        } catch {
          throw Error(l.clipboardError)
        }
        if (!ctx.signal.aborted) action.closest('dialog')?.close()
      }),
    )
    return action
  }
  const copies = bar(copy(true), copy(false))
  scope.onchange = () => {
    const modal = scope.closest('dialog')
    const title = filtered() ? l.export : count('exportRows', currentRows().length)
    modal?.setAttribute('aria-label', title)
    const heading = modal?.querySelector('h3')
    if (heading) heading.textContent = title
    for (const action of copies.querySelectorAll('button'))
      action.disabled = filtered() || !rows.length
  }
  if (!rows.length) copies.replaceChildren()
  dialog(
    ctx,
    count('exportRows', subset.length || rows.length),
    section(scope, copies, format),
    () => {
      const records = currentRows()
      const source = filtered() && all ? all : () => chunks(records)
      return save(ctx, format.value, columns, source)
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
