import { labels } from '../messages'
import type { Catalog } from './catalog'
import { button, type Context, el } from './ui'

/** Says that the list is still incomplete and offers a retry after a failure. */
export function listingNote({ config, run }: Context, catalog: Catalog) {
  const l = labels(config, {})
  const note = el('div', '', 'listing')
  note.setAttribute('role', 'status')
  let previous = ''
  function update() {
    const { status } = catalog
    if (status === previous) return
    previous = status
    if (status === 'complete') return note.remove()
    const text = {
      loading: catalog.unconfirmed ? l.checkingTables : l.listingTables,
      waiting: l.waitingTables,
      failed: l.partialTables,
    }
    note.replaceChildren(el('span', text[status]))
    if (status === 'failed') note.append(button(l.retryTables, () => run(catalog.retry)))
  }
  update()
  catalog.listen(update)
  return catalog.status === 'complete' ? [] : [note]
}

/** Redraws without moving the visible rows or losing the focus. */
export function redraw(list: HTMLElement, draw: (keep: string[]) => void) {
  const entry = (name: string) =>
    list.querySelector<HTMLElement>(`[data-table="${CSS.escape(name)}"]`)
  const { top, bottom } = list.getBoundingClientRect()
  const element = (list.getRootNode() as ShadowRoot).activeElement as HTMLElement | null
  const focused = element && list.contains(element) ? element : undefined
  const row = focused?.closest('.relation')?.querySelector<HTMLElement>('[data-table]') ?? focused
  const visible = (node: HTMLElement) => {
    const box = node.getBoundingClientRect()
    return box.bottom > top && box.top < bottom
  }
  // A focused row in view stays put, otherwise the first visible one.
  const anchor = list.scrollTop
    ? row?.dataset.table && visible(row)
      ? row
      : Array.from(list.querySelectorAll<HTMLElement>('[data-table]')).find(visible)
    : undefined
  const offset = anchor?.getBoundingClientRect().top ?? 0
  const names = [anchor?.dataset.table ?? '', row?.dataset.table ?? '']
  draw(names)
  const moved = entry(names[0])
  if (moved) list.scrollTop += moved.getBoundingClientRect().top - offset
  if (!focused) return
  const next = entry(names[1])
  const target = focused.tagName === 'INPUT' ? next?.parentElement?.querySelector('input') : next
  ;(target ?? focused).focus({ preventScroll: true })
}

/**
 * Appends one row per item. Long lists are split into blocks, and only blocks near the
 * viewport hold rows, because scrolling stalls with hundreds of thousands of elements.
 */
export function appendRows<T>(
  list: HTMLElement,
  items: T[],
  row: (item: T) => HTMLElement,
  current: (item: T) => boolean,
) {
  if (items.length <= 500) {
    list.append(...items.map(row))
    return
  }
  const size = 100
  const blocks = new Map<Element, T[]>()
  const fill = (block: HTMLElement) => {
    if (block.firstChild) return
    block.style.height = ''
    block.replaceChildren(...(blocks.get(block) ?? []).map(row))
    // Observing again reports blocks that have already left the viewport.
    observer.unobserve(block)
    observer.observe(block)
  }
  let height = 0
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const block = target as HTMLElement
        if (isIntersecting) {
          fill(block)
        } else if (block.firstChild && !block.matches(':focus-within')) {
          block.style.height = block.offsetHeight + 'px'
          block.replaceChildren()
        }
      }
    },
    { root: list, rootMargin: '1500px 0px' },
  )
  for (let i = 0; i < items.length; i += size) {
    const part = items.slice(i, i + size)
    const block = document.createElement('div')
    block.className = 'block'
    blocks.set(block, part)
    list.append(block)
    // The first block gives the row height. The current row must exist to scroll to it.
    if (!i || part.some(current)) fill(block)
    if (!i) height = block.offsetHeight / size || 34
    if (!block.firstChild) block.style.height = height * part.length + 'px'
    observer.observe(block)
  }
  // Observers report a frame late, so fast scrolling fills the visible blocks before painting.
  const all = Array.from(blocks.keys()) as HTMLElement[]
  function scroll() {
    if (!all[0].isConnected) {
      observer.disconnect()
      list.removeEventListener('scroll', scroll)
      return
    }
    const { top, height: visible } = list.getBoundingClientRect()
    const offset = top - all[0].getBoundingClientRect().top
    const at = (y: number) => Math.max(0, Math.floor(y / (height * size)))
    all.slice(at(offset), offset + visible < 0 ? 0 : at(offset + visible) + 1).forEach(fill)
  }
  list.addEventListener('scroll', scroll)
}
