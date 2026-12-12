import { grid } from '../components/grid'
import { bar, button, type Context, el, input, loading, select } from '../core/ui'
import { normalize } from '../transport'
import type { Statement } from '../types'
export function openConsole(ctx: Context, initial?: Statement) {
  const { main, send, run, state, config } = ctx
  if (ctx.signal.aborted) return
  const kv = ['valkey', 'redis'].includes(config.dialect)
  const editor = el('textarea')
  editor.setAttribute('aria-label', 'Editor')
  editor.value = initial?.sql ?? state.get('draft') ?? (kv ? '["PING"]' : 'SELECT 1')
  editor.oninput = () => state.set('draft', editor.value)
  const params = input('Parameters (JSON)', JSON.stringify(initial?.params ?? []))
  const output = el('div', '', 'stack grow')
  const tools = bar(el('strong', kv ? 'Command · JSON arguments' : 'SQL console'))
  const history: string[] = JSON.parse(state.get('history') ?? '[]')
  const historyPicker = select(['History', ...history], 'History')
  historyPicker.onchange = () => {
    if (!historyPicker.selectedIndex) return
    editor.value = historyPicker.value
    editor.dispatchEvent(new Event('change'))
    params.value = '[]'
  }
  const execute = () =>
    run(async () => {
      const text = editor.value.slice(editor.selectionStart, editor.selectionEnd) || editor.value
      output.replaceChildren(loading())
      const data = kv
        ? await send({ type: 'command', args: JSON.parse(text) })
        : await send({ type: 'query', sql: text, params: JSON.parse(params.value) })
      history.unshift(text)
      history.splice(30)
      state.set('history', JSON.stringify(history))
      historyPicker.add(new Option(text.slice(0, 80), text), 1)
      if (historyPicker.options.length > 31) historyPicker.remove(31)
      const json = () => el('pre', JSON.stringify(data, null, 2))
      if (kv || !data || (!Array.isArray(data) && !data.rows)) {
        output.replaceChildren(json())
        return
      }
      const { columns, rows } = normalize(data)
      const panel = el('div', '', 'stack grow')
      const table = () => panel.replaceChildren(grid(columns, rows))
      const controls = bar(
        button('Table', table),
        button('JSON', () => panel.replaceChildren(json())),
      )
      if (config.features?.export !== false)
        controls.append(
          button('Export', () =>
            run(async () => {
              ;(await import('./files')).exportDialog(ctx, columns, rows)
            }),
          ),
        )
      table()
      output.replaceChildren(controls, panel)
    })
  const font = select(['13', '15', '17', '19'], 'Font size')
  font.onchange = () => {
    editor.style.fontSize = font.value + 'px'
    main.style.setProperty('--editor-size', font.value + 'px')
  }
  tools.append(button('Run', execute, 'primary'), font, historyPicker)
  if (!kv) tools.append(params)
  if (config.features?.snippets !== false) {
    const names = () =>
      [...state.keys()].filter((k) => k.startsWith('snippet:')).map((k) => k.slice(8))
    const list = select(['Snippets', ...names()], 'Snippets')
    list.onchange = () => {
      if (list.selectedIndex) editor.value = state.get('snippet:' + list.value) ?? ''
      editor.dispatchEvent(new Event('change'))
    }
    tools.append(
      list,
      button('Save snippet', () => {
        const name = prompt('Folder/name')
        if (name) {
          if (!names().includes(name)) list.add(new Option(name, name))
          state.set('snippet:' + name, editor.value)
        }
      }),
    )
  }
  editor.onkeydown = (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      execute()
    }
  }
  main.replaceChildren(tools, editor, output)
  editor.focus()
  if (!kv)
    run(async () => {
      ;(await import('./editor')).enhance(ctx, editor, tools)
    })
}
