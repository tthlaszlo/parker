import type { Localization } from '../messages'
import type { transport } from '../transport'
import type { Config } from '../types'
export type Action = () => void | Promise<void>
export type Context = {
  config: Config
  i18n: Localization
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
export function button(text: string, action: Action, cls = '', label?: string) {
  const b = el('button', text, cls)
  b.type = 'button'
  if (label) b.setAttribute('aria-label', label)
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
export function select(items: string[], label: string, captions: string[] = items) {
  const e = el('select')
  e.setAttribute('aria-label', label)
  for (const [i, value] of items.entries()) e.add(new Option(captions[i], value))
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
export function loading({ l }: Localization) {
  const e = el('section', '', 'loading')
  e.setAttribute('aria-label', l.loading)
  e.setAttribute('aria-busy', 'true')
  return e
}
export function explorer(
  ctx: Context,
  title: string,
  placeholder: string,
  names: string[],
  active: string,
  open: (name: string) => void,
) {
  const search = input(placeholder),
    list = el('div', '', 'list')
  function render() {
    const term = search.value.toLocaleLowerCase(ctx.i18n.locale)
    list.replaceChildren(
      ...names
        .filter((n) => n.toLocaleLowerCase(ctx.i18n.locale).includes(term))
        .map((n) => button(n, () => open(n), n === active ? 'active' : '')),
    )
  }
  search.oninput = render
  render()
  ctx.side.replaceChildren(el('strong', title), search, list)
}
export function dialog(
  ctx: Context,
  title: string,
  content: HTMLElement,
  action: Action,
  submit = ctx.i18n.l.save,
) {
  if (ctx.signal.aborted) return
  const d = el('dialog')
  d.setAttribute('aria-label', title)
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
      button(ctx.i18n.l.cancel, () => d.close()),
      save,
    ),
  )
  d.onclose = () => d.remove()
  ctx.root.append(d)
  d.showModal()
}
