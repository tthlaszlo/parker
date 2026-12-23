import { autocompletion, type CompletionSource, completionKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import {
  MySQL,
  PostgreSQL,
  type SQLDialect,
  schemaCompletionSource,
  sql,
} from '@codemirror/lang-sql'
import { defaultHighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { Compartment, EditorState } from '@codemirror/state'
import { EditorView, keymap, lineNumbers } from '@codemirror/view'
import { button, type Context, el, select, setting } from '../core/ui'
import { labels } from '../messages'
import { consoleLabels } from '../messages/console'

// lang-sql builds its completion tree in quadratic time, which takes seconds with 100,000 names.
const largeCatalog = 2000
function completion(dialect: SQLDialect, stored = '{"names":[]}') {
  const saved: { table?: string; columns?: string[]; names: string[] } = JSON.parse(stored)
  const { table, columns = [] } = saved
  // PostgreSQL schemas often repeat the same table names.
  const names = [...new Set(saved.names)]
  // lang-sql reads a plain dot as a separator between schema and table.
  const entry = (name: string, fields: string[] = []) =>
    [name.replaceAll('.', '\\.'), fields] as const
  const schema = (list: string[]) =>
    Object.fromEntries([
      ...list.map((name) => entry(name)),
      ...(table === undefined ? [] : [entry(table, columns)]),
    ])
  if (names.length <= largeCatalog) return sql({ dialect, schema: schema(names) })
  // Large catalogs match names by prefix and hand lang-sql only the first 100 matches.
  const folded = names.map((name) => name.toLowerCase())
  const source: CompletionSource = (context) => {
    const { state, pos } = context
    // Quoted names may hold any character, so the syntax tree decides where the name starts.
    const node = syntaxTree(state).resolveInner(pos, -1)
    const typed = /Identifier|Keyword/.test(node.name)
      ? state.sliceDoc(node.from, pos).replace(/^["`]/, '').toLowerCase()
      : ''
    const matches: string[] = []
    for (let i = 0; i < names.length && matches.length < 100; i++)
      if (folded[i].startsWith(typed)) matches.push(names[i])
    const result = schemaCompletionSource({ dialect, schema: schema(matches) })(context)
    // A full list may miss names, so the next keystroke has to search the catalog again.
    return result && matches.length === 100 ? { ...result, validFor: undefined } : result
  }
  return [sql({ dialect }), dialect.language.data.of({ autocomplete: source })]
}
export function enhance(ctx: Context, textarea: HTMLTextAreaElement, tools: HTMLElement) {
  if (!textarea.isConnected) return
  const l = labels(ctx.config, consoleLabels)
  const host = el('section', '', 'code grow'),
    keys = new Compartment()
  const pg = ctx.config.dialect === 'postgresql'
  const view = new EditorView({
    parent: host,
    root: textarea.getRootNode() as ShadowRoot,
    doc: textarea.value,
    extensions: [
      EditorView.contentAttributes.of({ 'aria-label': l.editor }),
      EditorState.phrases.of({ Completions: l.completions, close: l.close }),
      lineNumbers({ formatNumber: ctx.i18n.number }),
      keys.of([]),
      history(),
      completion(pg ? PostgreSQL : MySQL, ctx.state.get('schema')),
      syntaxHighlighting(defaultHighlightStyle),
      autocompletion(),
      keymap.of([...completionKeymap, ...defaultKeymap, ...historyKeymap]),
      EditorView.updateListener.of(({ state, docChanged, selectionSet }) => {
        if (docChanged) {
          textarea.value = state.doc.toString()
          textarea.dispatchEvent(new Event('input'))
        }
        if (docChanged || selectionSet)
          textarea.setSelectionRange(state.selection.main.from, state.selection.main.to)
      }),
    ],
  })
  textarea.hidden = true
  textarea.after(host)
  host.onkeydown = (e) => {
    if (!e.repeat && (e.ctrlKey || e.metaKey) && e.key === 'Enter')
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }))
  }
  const bindings = select(['Default', 'Vim', 'Emacs'], l.keybindings, [
    l.defaultBindings,
    'Vim',
    'Emacs',
  ])
  bindings.onchange = () =>
    ctx.run(async () => {
      const selected = bindings.value
      const extension =
        bindings.value === 'Vim'
          ? (await import('@replit/codemirror-vim')).vim()
          : bindings.value === 'Emacs'
            ? (await import('@replit/codemirror-emacs')).emacs()
            : []
      if (!host.isConnected || selected !== bindings.value) return
      ctx.state.set('bindings', selected)
      view.dispatch({ effects: keys.reconfigure(extension) })
    })
  if (ctx.state.has('bindings')) {
    bindings.value = ctx.state.get('bindings') ?? 'Default'
    bindings.dispatchEvent(new Event('change'))
  }
  textarea.onchange = () =>
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: textarea.value } })
  tools.append(
    setting(l.keybindings, bindings),
    button(l.formatSql, () =>
      ctx.run(async () => {
        const { format } = await import('sql-formatter')
        if (!host.isConnected) return
        try {
          textarea.value = format(textarea.value, {
            language: pg ? 'postgresql' : ctx.config.dialect === 'mysql' ? 'mysql' : 'mariadb',
          })
        } catch {
          throw Error(l.formatFailed)
        }
        textarea.dispatchEvent(new Event('change'))
      }),
    ),
  )
  function dispose() {
    observer.disconnect()
    ctx.signal.removeEventListener('abort', dispose)
    view.destroy()
  }
  const observer = new MutationObserver(() => {
    if (!host.isConnected) {
      dispose()
    }
  })
  observer.observe(ctx.main, { childList: true })
  ctx.signal.addEventListener('abort', dispose, { once: true })
  view.focus()
}
