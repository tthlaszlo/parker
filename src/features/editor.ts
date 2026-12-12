import { autocompletion, completionKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { MySQL, PostgreSQL, sql } from '@codemirror/lang-sql'
import { defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { Compartment } from '@codemirror/state'
import { EditorView, keymap, lineNumbers } from '@codemirror/view'
import { button, type Context, el, select } from '../core/ui'
export function enhance(ctx: Context, textarea: HTMLTextAreaElement, tools: HTMLElement) {
  if (!textarea.isConnected) return
  const host = el('section', '', 'code grow'),
    keys = new Compartment()
  const pg = ctx.config.dialect === 'postgresql'
  const view = new EditorView({
    parent: host,
    doc: textarea.value,
    extensions: [
      lineNumbers(),
      keys.of([]),
      history(),
      sql({
        dialect: pg ? PostgreSQL : MySQL,
        schema: JSON.parse(ctx.state.get('schema') ?? '{}'),
      }),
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
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter')
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true }))
  }
  const bindings = select(['Default', 'Vim', 'Emacs'], 'Keybindings')
  bindings.onchange = () =>
    ctx.run(async () => {
      const extension =
        bindings.value === 'Vim'
          ? (await import('@replit/codemirror-vim')).vim()
          : bindings.value === 'Emacs'
            ? (await import('@replit/codemirror-emacs')).emacs()
            : []
      view.dispatch({ effects: keys.reconfigure(extension) })
    })
  textarea.onchange = () =>
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: textarea.value } })
  tools.append(
    bindings,
    button('Format', () =>
      ctx.run(async () => {
        const { format } = await import('sql-formatter')
        textarea.value = format(textarea.value, {
          language: pg ? 'postgresql' : ctx.config.dialect === 'mysql' ? 'mysql' : 'mariadb',
        })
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
