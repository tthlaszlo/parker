import type { Localization } from '../messages'
import type { transport } from '../transport'
import type { Config, Statement } from '../types'
import type { Session } from './catalog'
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
  /** Reports a background failure without touching what the main view is loading. */
  fail: (reason: unknown) => void
  state: Session
  console: (initial?: Statement) => void
  schemaSql?: (list: HTMLElement) => Promise<void>
  /** Undefined when the table list fails, which is reported on its own. */
  schemaSummary?: () => Promise<string | undefined>
  progress: (step: number) => void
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
/** Shows the name of an editor setting beside its control. */
export function setting(name: string, control: HTMLElement) {
  const row = el('label')
  row.append(el('span', name, 'grow'), control)
  return row
}
/** Brings focus back if it was lost, and leaves it where it has moved since. */
export function refocus(find: () => HTMLElement | null) {
  if (document.activeElement === document.body) find()?.focus({ preventScroll: true })
}
/** Returns focus to a grid cell when the open dialog closes, as a repaint may have replaced the cell. */
export function returnFocus(root: ParentNode, view: HTMLElement, at: string) {
  root
    .querySelector('dialog[open]')
    ?.addEventListener('close', () => refocus(() => view.querySelector(`[data-at="${at}"]`)))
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
  // Navigation shown above the names, unaffected by the search.
  pinned: HTMLElement[] = [],
) {
  const search = input(placeholder),
    list = el('div', '', 'list')
  function render() {
    const term = search.value.toLocaleLowerCase(ctx.i18n.locale)
    list.replaceChildren(
      ...pinned,
      ...names
        .filter((n) => n.toLocaleLowerCase(ctx.i18n.locale).includes(term))
        .map((n) => button(n, () => open(n), n === active ? 'active' : '')),
    )
  }
  search.oninput = render
  render()
  ctx.side.replaceChildren(el('strong', title), search, list)
}
/** Opens a list of actions beside its button. A click elsewhere, Escape or the button closes it. */
export function menu(
  root: HTMLElement,
  anchor: HTMLButtonElement,
  items: HTMLElement[],
  closed?: () => void,
) {
  // The browser closes an open list after this click.
  if (anchor.popoverTargetElement?.matches(':popover-open')) return
  const list = el('div', '', 'menu')
  list.popover = 'auto'
  list.setAttribute('role', 'dialog')
  list.setAttribute('aria-label', anchor.textContent ?? '')
  list.append(...items)
  list.addEventListener('toggle', (event) => {
    if (event.newState !== 'closed') return
    list.remove()
    closed?.()
  })
  const { left, top, bottom } = anchor.getBoundingClientRect()
  list.style.left = Math.max(8, Math.min(left, innerWidth - 308)) + 'px'
  if (top > innerHeight / 2) list.style.bottom = innerHeight - top + 5 + 'px'
  else list.style.top = bottom + 5 + 'px'
  root.append(list)
  // Shown by the browser as part of the same click.
  anchor.popoverTargetElement = list
}
export function dialog(
  ctx: Context,
  title: string,
  content: HTMLElement,
  action: Action,
  submit = ctx.i18n.l.save,
  anchor?: HTMLElement,
  dock?: HTMLElement,
) {
  if (ctx.signal.aborted) return
  const d = el('dialog')
  d.setAttribute('aria-label', title)
  const save = button(
    submit,
    () =>
      ctx.run(async () => {
        if (content instanceof HTMLFormElement && !content.reportValidity()) return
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
  if (dock) {
    const bounds = dock.getBoundingClientRect()
    d.classList.add('draft')
    d.style.width = Math.min(window.innerWidth, Math.max(320, bounds.width)) + 'px'
    d.style.left = Math.max(0, Math.min(bounds.left, window.innerWidth - d.offsetWidth)) + 'px'
    d.style.bottom =
      Math.max(0, Math.min(window.innerHeight * 0.25, window.innerHeight - bounds.bottom)) + 'px'
    d.onkeydown = (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        if (!e.repeat) save.click()
      }
    }
  }
  if (anchor) {
    d.classList.add('popup')
    const bounds = anchor.getBoundingClientRect()
    d.style.left =
      Math.max(8, Math.min(window.innerWidth - d.offsetWidth - 8, bounds.right - d.offsetWidth)) +
      'px'
    if (bounds.bottom < window.innerHeight / 2) d.style.top = bounds.bottom + 5 + 'px'
    else d.style.bottom = window.innerHeight - bounds.top + 5 + 'px'
    d.addEventListener('click', (event) => {
      if (event.target !== d) return
      const box = d.getBoundingClientRect()
      if (
        event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom
      )
        d.close()
    })
  }
}
/** The open dialog or menu, which a redraw in the background must not close. */
export const overlay = (root: HTMLElement) => root.querySelector('dialog[open], .menu:popover-open')
/** Resolves once no dialog or menu is open, so that a redraw does not change what one acts on. */
export async function dialogsClosed(root: HTMLElement, signal: AbortSignal) {
  while (overlay(root))
    await new Promise((done) => {
      for (const event of ['close', 'toggle'])
        root.addEventListener(event, done, { capture: true, once: true, signal })
    })
}
