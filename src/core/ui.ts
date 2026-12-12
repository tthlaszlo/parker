import type { transport } from '../transport'
import type { Config } from '../types'
export type Action = () => void | Promise<void>
export type Context = {
  config: Config
  root: HTMLElement
  side: HTMLElement
  main: HTMLElement
  send: ReturnType<typeof transport>
  signal: AbortSignal
  run: (action: Action) => void
  state: Map<string, string>
  refresh: () => void
}
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', cls = '') {
  const e = document.createElement(tag)
  e.className = cls
  e.textContent = text
  return e
}
export function button(text: string, action: Action, cls = '') {
  const b = el('button', text, cls)
  b.type = 'button'
  b.onclick = action
  return b
}
export function input(label: string, value = '') {
  const e = el('input')
  e.placeholder = label
  e.value = value
  e.setAttribute('aria-label', label)
  return e
}
export function select(items: string[], label: string) {
  const e = el('select')
  e.setAttribute('aria-label', label)
  for (const i of items) e.add(new Option(i, i))
  return e
}
export function bar(...children: HTMLElement[]) {
  const e = el('div', '', 'bar')
  e.append(...children)
  return e
}
export function show(value: unknown) {
  return value === null ? 'NULL' : typeof value === 'object' ? JSON.stringify(value) : String(value)
}
export function loading() {
  const e = el('section', '', 'loading')
  e.setAttribute('aria-label', 'Loading')
  e.setAttribute('aria-busy', 'true')
  return e
}
export function explorer(
  ctx: Context,
  title: string,
  names: string[],
  active: string,
  open: (name: string) => void,
) {
  const search = input('Search ' + title.toLowerCase()),
    list = el('div', '', 'list')
  function render() {
    list.replaceChildren(
      ...names
        .filter((n) => n.toLowerCase().includes(search.value.toLowerCase()))
        .map((n) => button(n, () => open(n), n === active ? 'active' : '')),
    )
  }
  search.oninput = render
  render()
  ctx.side.replaceChildren(el('strong', title + ' · ' + names.length), search, list)
}
export function dialog(
  ctx: Context,
  title: string,
  content: HTMLElement,
  action: Action,
  submit = 'Save',
) {
  if (ctx.signal.aborted) return
  const d = el('dialog')
  const save = button(
    submit,
    () =>
      ctx.run(async () => {
        save.disabled = true
        d.close()
        await action()
      }),
    'primary',
  )
  d.append(
    el('h3', title),
    content,
    bar(
      button('Cancel', () => d.close()),
      save,
    ),
  )
  d.onclose = () => d.remove()
  ctx.root.append(d)
  d.showModal()
}
