import { grid } from '../components/grid'
import { icon, tool } from '../core/icons'
import { keepsSchema } from '../core/sql-text'
import {
  bar,
  button,
  type Context,
  dialog,
  el,
  input,
  loading,
  menu,
  select,
  setting,
} from '../core/ui'
import { format, labels } from '../messages'
import { consoleLabels } from '../messages/console'
import { normalize } from '../transport'
import type { QueryResult, Statement, StatementResult } from '../types'
import { snippets } from './snippets'
export function openConsole(ctx: Context, initial?: Statement) {
  const { side, main, send, run, state, config } = ctx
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
  const library = snippets(ctx)
  let active =
    initial || config.features?.snippets === false ? '' : (state.get('activeSnippet') ?? '')
  const example = kv ? '["PING"]' : 'SELECT 1'
  const draft = (name: string) =>
    state.get('draft:' + name) ?? state.get('snippet:' + name) ?? example
  editor.value = initial?.sql ?? draft(active)
  editor.oninput = () => state.set('draft:' + active, editor.value)
  const params = input(
    l.parameters,
    initial ? JSON.stringify(initial.params ?? []) : (state.get('params:' + active) ?? '[]'),
  )
  params.oninput = () => state.set('params:' + active, params.value)
  const output = el('div', '', 'stack grow output')
  output.append(el('div', l.emptyResults, 'empty'))
  const title = el('strong', active || (kv ? l.commandConsole : l.untitled), 'grow')
  const tools = bar(title)
  tools.classList.add('toolbar')
  const preferences = el('div', '', 'stack preferences')
  side.append(preferences)
  const controls = el('div', '', 'segments')
  if (config.features?.snippets !== false) tools.append(controls)
  const history: string[] = JSON.parse(state.get('history') ?? '[]')
  const historyButton = tool(
    'history',
    l.history,
    () => {
      const items = history.map((text) => {
        const item = button('', () => {
          item.closest<HTMLElement>('.menu')?.hidePopover()
          editor.value = text
          editor.dispatchEvent(new Event('change'))
          params.value = '[]'
          params.dispatchEvent(new Event('input'))
        })
        item.title = text
        item.append(el('code', text.slice(0, 200)))
        return item
      })
      const hint = kv ? l.commandHistoryHint : l.historyHint
      menu(ctx.root, historyButton, [el('p', items.length ? hint : l.noHistory), ...items])
    },
    true,
  )
  const execute = (all = false, explain = false) =>
    run(async () => {
      if (output.querySelector('.loading')) return
      const text =
        (!all && editor.value.slice(editor.selectionStart, editor.selectionEnd)) || editor.value
      const sql = explain ? 'EXPLAIN ' + text : text
      output.replaceChildren()
      const values = parse(kv ? text : params.value)
      const started = performance.now()
      const elapsed = () => ctx.i18n.number(Math.round(performance.now() - started))
      const timer = el('span')
      const tick = () => {
        timer.textContent = format(l.runningTime, { duration: elapsed() })
      }
      tick()
      output.replaceChildren(timer, loading(ctx.i18n))
      const interval = window.setInterval(tick, 100)
      const stop = () => {
        clearInterval(interval)
        timer.remove()
      }
      ctx.signal.addEventListener('abort', stop)
      const request = () =>
        send(kv ? { type: 'command', args: values } : { type: 'query', sql, params: values })
      let data: Awaited<ReturnType<typeof send>>
      try {
        data = await (keepsSchema(sql) ? request() : state.change(ctx.signal, request))
        ctx.signal.throwIfAborted()
      } finally {
        stop()
        ctx.signal.removeEventListener('abort', stop)
      }
      const duration = format(l.requestTime, { duration: elapsed() })
      function feedback(view: HTMLElement, entry?: StatementResult) {
        const info = bar(el('span', duration))
        if (entry?.durationMs !== undefined)
          info.append(
            el('span', format(l.queryDuration, { duration: ctx.i18n.number(entry.durationMs) })),
          )
        view.append(info)
        if (!kv) {
          const details = el('details')
          details.append(
            el('summary', entry?.sql ? l.statementSql : l.requestSql),
            el('code', entry?.sql || sql),
          )
          info.append(details)
        }
      }
      history.unshift(text)
      history.splice(30)
      state.set('history', JSON.stringify(history))
      if (kv || (!Array.isArray(data) && !data?.rows && !data?.statementResults)) {
        output.replaceChildren()
        feedback(output)
        output.append(el('pre', JSON.stringify(data, null, 2)))
        return
      }
      if (!data.statementResults) {
        output.replaceChildren()
        feedback(output)
        renderResult(output, data)
        return
      }
      const results: StatementResult[] = data.statementResults
      if (!results.length) throw Error(l.requestFailed)
      const tabs = el('div', '', 'segments')
      tabs.style.overflowX = 'auto'
      const body = el('div', '', 'stack grow')
      output.replaceChildren(tabs, body)
      results.forEach((entry, i) => {
        let view: HTMLDivElement | undefined
        const caption = format(entry.error ? l.failedQueryTab : l.queryTab, {
          index: ctx.i18n.number(i + 1),
        })
        const tab = button(caption, () => {
          for (const item of tabs.children)
            item.setAttribute('aria-pressed', String(item.classList.toggle('active', item === tab)))
          if (!view) {
            view = el('div', '', 'stack grow')
            body.replaceChildren(view)
            feedback(view, entry)
            if (entry.error) view.append(el('pre', entry.error.message || l.requestFailed))
            else renderResult(view, entry.result)
          } else body.replaceChildren(view)
        })
        tab.setAttribute('aria-pressed', 'false')
        tabs.append(tab)
      })
      tabs.querySelector('button')?.click()
    })
  function renderResult(view: HTMLElement, data: QueryResult) {
    const json = () => el('pre', JSON.stringify(data, null, 2))
    const { columns, rows } = normalize(data)
    const selected = new Set<number>()
    const selection =
      config.features?.export === false
        ? {}
        : {
            selected,
            select(i: number, on: boolean) {
              if (on) selected.add(i)
              else selected.delete(i)
            },
          }
    const panel = el('div', '', 'stack grow')
    const table = () => {
      panel.replaceChildren(grid(ctx.i18n, columns, rows, selection))
      if (!rows.length) panel.append(el('p', l.noRows))
    }
    const controls = bar(
      button(l.table, table),
      button(l.json, () => panel.replaceChildren(json())),
    )
    if (config.features?.export !== false) {
      const download = button(l.export, () =>
        run(async () => {
          ;(await import('./files')).exportDialog(ctx, columns, rows, selected)
        }),
      )
      download.disabled = !rows.length
      controls.append(download)
    }
    controls.append(el('span', format(l.resultRows, { count: ctx.i18n.number(rows.length) })))
    table()
    view.append(controls, panel)
  }
  const sizes = [13, 15, 17, 19]
  const font = select(
    sizes.map(String),
    l.fontSize,
    sizes.map((size) => ctx.i18n.number(size) + ' px'),
  )
  font.onchange = () => {
    editor.style.fontSize = font.value + 'px'
    main.style.setProperty('--editor-size', font.value + 'px')
  }
  font.value = state.get('fontSize') ?? '13'
  font.addEventListener('change', () => state.set('fontSize', font.value))
  font.dispatchEvent(new Event('change'))
  preferences.append(setting(l.fontSize, font))
  tools.append(historyButton)
  const parameters = el('label', '', 'parameters')
  if (!kv) {
    const hint = el('small', l.parametersHint)
    hint.id = 'parameters-hint'
    params.setAttribute('aria-describedby', hint.id)
    parameters.append(el('span', l.parameters), params, hint)
    tools.append(
      button(l.explain, () => execute(false, true)),
      button(l.runAll, () => execute(true)),
    )
  }
  const runButton = tool('run', l.run, () => execute(), true)
  runButton.classList.add('primary')
  tools.append(runButton)
  if (config.features?.snippets !== false) {
    const { names, folders, move, check, put, persist, importFiles } = library
    const folder = select([], l.folderName)
    folder.className = 'grow'
    let selected = active.includes('/') ? active.split('/')[0] : ''
    const prefix = () => (selected ? selected + '/' : '')
    folder.onchange = () => {
      selected = folder.value
      draw()
    }
    function editFolder(rename: boolean) {
      const field = input(l.folderName, rename ? selected : '')
      dialog(ctx, rename ? l.renameFolder : l.newFolder, field, () => {
        const name = field.value.trim()
        check(name, true)
        if (rename) changeFolder(name)
        else {
          state.set('folder:' + name, '')
          selected = name
          persist(active)
          draw()
        }
      })
    }
    function changeFolder(to: string) {
      const old = prefix()
      state.delete('folder:' + selected)
      if (to) state.set('folder:' + to, '')
      selected = to
      const target = (name: string) => (to ? prefix() + name.slice(old.length) : '')
      for (const name of names()) if (name.startsWith(old)) move(name, target(name))
      if (active.startsWith(old)) load(target(active))
      else {
        persist(active)
        draw()
      }
    }
    const renameFolder = tool('settings', l.renameFolder, () => editFolder(true))
    const deleteFolder = tool('trash', l.deleteFolder, () =>
      dialog(ctx, l.deleteFolder, el('p', selected), () => changeFolder(''), l.delete),
    )
    const picker = el('input')
    picker.type = 'file'
    picker.multiple = true
    picker.accept = '.sql'
    picker.hidden = true
    picker.onchange = () => {
      const files = Array.from(picker.files ?? [])
      picker.value = ''
      const destination = selected
      run(async () => {
        const first = await importFiles(files, prefix())
        if (first) {
          selected = destination
          search.value = ''
          load(first)
        }
      })
    }
    const rename = tool('settings', l.renameSnippet, () => {
      const field = input(l.snippetName, active)
      dialog(ctx, l.renameSnippet, field, () => {
        const name = field.value.trim()
        check(name)
        move(active, name)
        if (name.includes('/')) state.set('folder:' + name.split('/')[0], '')
        selected = ''
        load(name)
      })
    })
    const list = el('div', '', 'list')
    list.setAttribute('aria-label', l.snippets)
    const search = input(l.searchSnippets)
    const box = el('div', '', 'search')
    box.append(icon('search'), search)
    function load(name: string) {
      active = name
      persist(name)
      title.textContent = name || l.untitled
      editor.value = draft(name)
      params.value = state.get('params:' + name) ?? '[]'
      editor.dispatchEvent(new Event('change'))
      editor.dispatchEvent(new Event('input'))
      draw()
    }
    const remove = tool('trash', l.deleteSnippet, () => {
      dialog(
        ctx,
        l.deleteSnippet,
        el('p', active),
        () => {
          move(active)
          load('')
        },
        l.delete,
      )
    })
    function uniqueName() {
      let n = 1
      while ([...names(), ...folders()].includes(prefix() + l.untitled + ' ' + n)) n++
      return prefix() + l.untitled + ' ' + n
    }
    function draw() {
      rename.disabled = remove.disabled = !active
      renameFolder.disabled = deleteFolder.disabled = !selected
      folder.replaceChildren(
        new Option(l.allFolders, ''),
        ...folders().map((f) => new Option(f, f)),
      )
      folder.value = selected
      list.replaceChildren()
      for (const name of ['', ...names()]) {
        if (name && !name.startsWith(prefix())) continue
        const caption = name || l.untitled
        if (!caption.toLowerCase().includes(search.value.toLowerCase())) continue
        const item = tool('terminal', caption, () => load(name), true)
        item.classList.toggle('active', name === active)
        list.append(item)
      }
    }
    search.oninput = draw
    side.prepend(
      bar(
        box,
        tool('plus', l.newSnippet, () => {
          const previous = active ? draft('') : editor.value
          if (previous !== example) {
            const name = uniqueName()
            state.set('snippet:' + name, previous)
            state.set('params:' + name, active ? (state.get('params:') ?? '[]') : params.value)
          }
          state.delete('draft:')
          state.delete('params:')
          search.value = ''
          load('')
        }),
      ),
      bar(
        folder,
        tool('plus', l.newFolder, () => editFolder(false)),
        renameFolder,
        deleteFolder,
      ),
      ...(kv ? [] : [picker, tool('upload', l.importSql, () => picker.click(), true)]),
      list,
    )
    controls.append(
      tool('save', l.saveSnippet, () => {
        const field = input(l.snippetName, active || prefix())
        dialog(ctx, l.saveSnippet, field, () => {
          const name = field.value.trim()
          if (name !== active || !name) check(name)
          put(name, editor.value)
          if (!name.startsWith(prefix())) selected = ''
          state.delete('draft:' + name)
          state.set('params:' + name, params.value)
          active = name
          persist(name)
          title.textContent = name
          draw()
        })
      }),
      rename,
      remove,
    )
    draw()
  }
  editor.onkeydown = (e) => {
    if (!e.repeat && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      execute()
    }
  }
  main.replaceChildren(tools, editor, ...(kv ? [] : [parameters]), output)
  editor.focus()
  if (!kv)
    run(async () => {
      ;(await import('./editor')).enhance(ctx, editor, preferences)
    })
}
