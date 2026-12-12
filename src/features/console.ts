import { grid } from '../components/grid'
import { bar, button, type Context, dialog, el, input, loading, select } from '../core/ui'
import { labels } from '../messages'
import { consoleLabels } from '../messages/console'
import { normalize } from '../transport'
import type { Statement } from '../types'
export function openConsole(ctx: Context, initial?: Statement) {
  const { main, send, run, state, config } = ctx
  if (ctx.signal.aborted) return
  const l = labels(config, consoleLabels)
  function parse(value: string) {
    try {
      return JSON.parse(value)
    } catch {
      throw Error(l.invalidJson)
    }
  }
  const kv = ['valkey', 'redis'].includes(config.dialect)
  const editor = el('textarea')
  editor.setAttribute('aria-label', l.editor)
  editor.value = initial?.sql ?? state.get('draft') ?? (kv ? '["PING"]' : 'SELECT 1')
  editor.oninput = () => state.set('draft', editor.value)
  const params = input(l.parameters, JSON.stringify(initial?.params ?? []))
  const output = el('div', '', 'stack grow')
  const tools = bar(el('strong', kv ? l.commandConsole : l.sqlConsole))
  const history: string[] = JSON.parse(state.get('history') ?? '[]')
  const historyPicker = select([l.history, ...history], l.history)
  historyPicker.onchange = () => {
    if (!historyPicker.selectedIndex) return
    editor.value = historyPicker.value
    editor.dispatchEvent(new Event('change'))
    params.value = '[]'
  }
  const execute = () =>
    run(async () => {
      const text = editor.value.slice(editor.selectionStart, editor.selectionEnd) || editor.value
      output.replaceChildren(loading(ctx.i18n))
      const data = kv
        ? await send({ type: 'command', args: parse(text) })
        : await send({ type: 'query', sql: text, params: parse(params.value) })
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
      const table = () => {
        panel.replaceChildren(grid(ctx.i18n, columns, rows))
        if (!rows.length) panel.append(el('p', l.noRows))
      }
      const controls = bar(
        button(l.table, table),
        button(l.json, () => panel.replaceChildren(json())),
      )
      if (config.features?.export !== false)
        controls.append(
          button(l.export, () =>
            run(async () => {
              ;(await import('./files')).exportDialog(ctx, columns, rows)
            }),
          ),
        )
      table()
      output.replaceChildren(controls, panel)
    })
  const sizes = [13, 15, 17, 19]
  const font = select(sizes.map(String), l.fontSize, sizes.map(ctx.i18n.number))
  font.onchange = () => {
    editor.style.fontSize = font.value + 'px'
    main.style.setProperty('--editor-size', font.value + 'px')
  }
  tools.append(button(l.run, execute, 'primary'), font, historyPicker)
  if (!kv) tools.append(params)
  if (config.features?.snippets !== false) {
    const names = () =>
      [...state.keys()].filter((k) => k.startsWith('snippet:')).map((k) => k.slice(8))
    const list = select([l.snippets, ...names()], l.snippets)
    list.onchange = () => {
      if (list.selectedIndex) editor.value = state.get('snippet:' + list.value) ?? ''
      editor.dispatchEvent(new Event('change'))
    }
    tools.append(
      list,
      button(l.saveSnippet, () => {
        const field = input(l.snippetName)
        dialog(ctx, l.saveSnippet, field, () => {
          const name = field.value
          if (!name) return
          if (!names().includes(name)) list.add(new Option(name, name))
          state.set('snippet:' + name, editor.value)
        })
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
