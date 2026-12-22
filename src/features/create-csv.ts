import Papa from 'papaparse'
import { bar, button, type Context, el, input, select } from '../core/ui'
import { schemaDialect } from '../dialects/schema'
import { dialect, type Table } from '../dialects/sql'
import { format, labels } from '../messages'
import { csvLabels, fileLabels } from '../messages/files'
import { schemaLabels } from '../messages/schema'
import { sqlLabels } from '../messages/sql'

function integer(value: string) {
  return (
    /^(0|-?[1-9]\d*)$/.test(value) && Number(value) >= -2147483648 && Number(value) <= 2147483647
  )
}

export function createCsv(ctx: Context, schema: string, label: (t: Table) => string) {
  const l = labels(ctx.config, { ...sqlLabels, ...schemaLabels, ...fileLabels, ...csvLabels })
  const db = dialect(ctx.config)
  const modal = el('dialog')
  modal.setAttribute('aria-label', l.createCsv)
  const file = input(l.csvFile)
  file.type = 'file'
  file.accept = '.csv'
  const name = input(l.tableName)
  const encoding = select(['UTF-8', 'windows-1252', 'UTF-16LE'], l.encoding)
  const header = input(l.headerRow)
  header.type = 'checkbox'
  header.checked = true
  const separator = select([',', ';', '\t', '|'], l.separator, [',', ';', l.tabSeparator, '|'])
  const escaping = select(['"', '\\'], l.quoteEscape, [l.doubled, l.backslash])
  const controls = el('section')
  for (const control of [file, name, encoding, header, separator, escaping]) {
    const field = el('label', control.getAttribute('aria-label') ?? '')
    field.append(control)
    controls.append(field)
  }
  const sample = el('div')
  sample.style.overflow = 'auto'
  sample.style.maxHeight = '30vh'
  const warning = el('p')
  warning.setAttribute('role', 'alert')
  const actions = bar()
  const cancel = button(l.cancel, () => modal.close())
  const review = button(l.previewSql, () => {}, 'primary')
  const sql = el('pre')
  function edit() {
    controls.hidden = false
    sql.hidden = true
    actions.replaceChildren(cancel, review)
  }
  let bytes: ArrayBuffer | undefined
  file.onchange = async () => {
    const source = file.files?.[0]
    bytes = undefined
    name.value = source?.name.replace(/\.csv$/i, '') ?? ''
    render()
    if (!source || source.size > 5000000) {
      warning.textContent = l.selectCsv
      return
    }
    try {
      const data = await source.arrayBuffer()
      if (source !== file.files?.[0] || !modal.open) return
      bytes = data
      render()
    } catch {
      if (source === file.files?.[0]) warning.textContent = l.invalidCsv
    }
  }
  for (const control of [encoding, header, separator, escaping]) control.onchange = render
  function render() {
    review.disabled = true
    sample.replaceChildren()
    warning.textContent = ''
    if (!bytes) return
    try {
      const text = new TextDecoder(encoding.value, { fatal: true }).decode(bytes)
      const { data, errors } = Papa.parse<string[]>(text, {
        delimiter: separator.value,
        escapeChar: escaping.value,
        skipEmptyLines: true,
      })
      const expected = data[0]?.length
      const names = header.checked ? data.shift() : undefined
      const width = data.reduce((n, row) => Math.max(n, row.length), expected ?? 0)
      if (errors.length || !data.length || data.length > 1000 || width > 1000) throw Error()
      const uneven = data.filter((row) => row.length !== expected).length
      const notice = uneven ? format(l.uneven, { count: String(uneven) }) : ''
      warning.textContent = notice
      const columns = Array.from({ length: width }, (_, i) => {
        const values = data.flatMap((row) => (row[i] === undefined ? [] : [row[i]]))
        return {
          name: names?.[i] || 'column_' + (i + 1),
          type: values.length && values.every(integer) ? 'INTEGER' : 'TEXT',
          nullable: true,
          primary: false,
          defaultValue: '',
        }
      })
      const table = el('table')
      const head = el('tr')
      for (const column of columns) head.append(el('th', column.name + ' ' + column.type))
      table.append(head)
      for (const row of data.slice(0, 20)) {
        const line = el('tr')
        for (const i of columns.keys()) line.append(el('td', row[i] ?? 'NULL'))
        table.append(line)
      }
      sample.append(table)
      review.disabled = false
      review.onclick = () => {
        const target = { schema, name: name.value }
        try {
          const ddl = schemaDialect(ctx.config).columns(target, columns)
          const insert = (row: string[]) =>
            db.write(
              target,
              'INSERT',
              Object.fromEntries(
                columns.map((column, i) => [
                  column.name,
                  row[i] === undefined ? null : column.type === 'INTEGER' ? Number(row[i]) : row[i],
                ]),
              ),
            )
          sql.textContent =
            ddl + ';\n\n-- ' + l.seed + ' × ' + data.length + '\n' + insert(data[0]).sql
          warning.textContent = notice
          controls.hidden = true
          sql.hidden = false
          actions.replaceChildren(
            cancel,
            button(l.backToForm, edit),
            button(l.confirmChange, () => apply(target, ddl, data, insert), 'primary'),
          )
        } catch (error) {
          warning.textContent = error instanceof Error ? error.message : l.invalidCsv
        }
      }
    } catch {
      warning.textContent = l.invalidCsv
    }
  }
  async function apply(
    target: Table,
    ddl: string,
    rows: string[][],
    insert: (row: string[]) => ReturnType<typeof db.write>,
  ) {
    if (!modal.open || ctx.signal.aborted) return
    let stopped = false,
      created = false,
      done = 0
    const status = el('p', l.creating)
    status.setAttribute('role', 'status')
    const progress = el('progress')
    progress.max = rows.length
    const stop = button(l.cancel, () => {
      stopped = true
      stop.disabled = true
      stop.textContent = l.stopPending
    })
    modal.oncancel = (e) => {
      e.preventDefault()
      stop.click()
    }
    modal.replaceChildren(el('h3', label(target)), status, progress, bar(stop))
    function count() {
      progress.value = done
      return format(l.inserted, { done: String(done), total: String(rows.length) })
    }
    let failed = false
    try {
      // Also when the statement fails: it may have been applied.
      ctx.state.forget()
      await ctx.send({ type: 'query', sql: ddl })
      created = true
      if (ctx.signal.aborted) return
      ctx.state.forget()
      ctx.state.delete('schema')
      status.textContent = l.seed + ' · ' + count()
      for (const row of rows) {
        if (done % 10 === 0) await new Promise((resolve) => setTimeout(resolve, 0))
        if (stopped || ctx.signal.aborted) break
        await ctx.send({ type: 'query', ...insert(row) })
        done++
        status.textContent = l.seed + ' · ' + count()
      }
    } catch (error) {
      failed = true
      if (!ctx.signal.aborted)
        ctx.config.onError?.(new Error(l.csvFailure, { cause: error }), { operation: 'schema' })
    }
    if (ctx.signal.aborted) return
    const outcome =
      done === rows.length ? l.csvDone : done ? l.partialCsv : created ? l.emptyCsvTable : ''
    status.textContent = [
      outcome,
      failed ? l.csvFailure : done < rows.length ? l.csvStopped : '',
      count(),
    ].join(' ')
    modal.oncancel = null
    cancel.textContent = l.close
    stop.replaceWith(cancel)
    if (created)
      cancel.after(
        button(
          l.openTable,
          () => {
            ctx.state.set('table', label(target))
            ctx.state.delete('filters:' + label(target))
            modal.close()
            ctx.refresh()
          },
          'primary',
        ),
      )
  }
  edit()
  review.disabled = true
  modal.append(el('h3', l.createCsv), controls, warning, sample, sql, actions)
  const close = () => modal.close()
  modal.onclose = () => {
    ctx.signal.removeEventListener('abort', close)
    modal.remove()
  }
  ctx.signal.addEventListener('abort', close, { once: true })
  ctx.root.append(modal)
  modal.showModal()
}
