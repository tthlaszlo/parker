import { button, type Context, dialog, el } from '../core/ui'
import { showCreate } from '../dialects/mysql-structure'
import { dialect, limit, type Table } from '../dialects/sql'
import { catalogSection, preview } from '../dialects/structure'
import type { Statement } from '../types'
import { snippets } from './snippets'

export async function schemaSql(
  ctx: Context,
  list: HTMLElement,
  tables: (Table & { view: boolean })[],
  query: (
    statement: Statement,
    names: string[],
  ) => Promise<{ columns: string[]; rows: unknown[][] }>,
  loadColumns: (t: Table) => Promise<unknown[][]>,
  canOpen: boolean,
) {
  const {
    config,
    signal,
    i18n: { l },
  } = ctx
  const db = dialect(config)
  const error = el('p')
  error.setAttribute('role', 'alert')
  const buttons = list.querySelectorAll('button')
  if (buttons[0].disabled) return
  for (const b of buttons) b.disabled = true
  list.querySelector('[role=alert]')?.remove()
  const available = () => list.closest('dialog')?.open && !signal.aborted
  function requireText(value: unknown) {
    if (typeof value !== 'string' || !value.trim()) throw Error(l.missingSchema)
    return value.trim()
  }
  async function definition(t: Table) {
    if (config.dialect !== 'postgresql') {
      const result = await query(showCreate(db, t), ['Table', 'Create Table'])
      const i = result.columns.findIndex((name) => name.toLowerCase() === 'create table')
      return requireText(result.rows[0]?.[i]).replace(/;?$/, ';')
    }
    const batches = config.batchSizes
    async function section(key: 'columns' | 'constraints' | 'indexes') {
      const size = limit(key === 'constraints' ? batches?.fks : batches?.[key], 250)
      const { fields, statement } = catalogSection(db, config.dialect, t, key, size)
      const rows: unknown[][] = []
      while (available()) {
        const page = await query(statement(rows.length), fields)
        const positions = fields.map((name) => page.columns.indexOf(name))
        for (const row of page.rows) {
          const values = positions.map((i) => row[i])
          requireText(values[0])
          requireText(values[1])
          if (key === 'indexes' && !['0', '1'].includes(String(values[3])))
            throw Error(l.missingSchema)
          rows.push(values)
        }
        if (page.rows.length < size) return rows
      }
      throw Error(l.missingSchema)
    }
    const meta = await loadColumns(t)
    if (!meta.length) throw Error(l.missingSchema)
    const details = new Map((await section('columns')).map((row) => [row[0], row]))
    const columns = meta.map(([name, , nullable, fallback]) => {
      const detail = details.get(name)
      return [name, requireText(detail?.[1]), nullable, fallback, detail?.[2]]
    })
    return preview(db, t, columns, await section('constraints'), await section('indexes'))
  }
  try {
    const parts = []
    for (const t of tables) {
      if (!available()) return
      if (!t.view) parts.push(await definition(t))
    }
    if (!parts.length) throw Error(l.missingSchema)
    if (!available()) return
    const text = parts.join('\n\n')
    const content = el('div')
    const copy = button(l.copySqlSchema, () =>
      ctx.run(async () => {
        try {
          await navigator.clipboard.writeText(text)
          copy.textContent = l.copied
          error.textContent = ''
        } catch {
          copy.textContent = l.copySqlSchema
          error.textContent = l.clipboardDenied
        }
      }),
    )
    content.append(copy)
    if (canOpen)
      content.append(
        button(l.openSqlSchema, () =>
          ctx.run(() => {
            const library = snippets(ctx)
            let name = l.schemaDraft
            for (let i = 2; library.names().includes(name) || library.folders().includes(name); i++)
              name = `${l.schemaDraft} ${i}`
            library.check(name)
            library.put(name, text)
            ctx.state.set('activeSnippet', name)
            ctx.console()
          }),
        ),
      )
    content.append(error, el('pre', text))
    list.closest('dialog')?.close()
    dialog(ctx, l.schemaSql, content, () => {}, l.close)
  } catch {
    if (available()) {
      error.textContent = l.missingSchema
      list.append(error)
      ctx.config.onError?.(Error(l.missingSchema), { operation: 'schemaSql' })
    }
  } finally {
    for (const b of buttons) b.disabled = false
  }
}
