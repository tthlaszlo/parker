import type { Context } from './ui'
export function setDiskUsage(state: Context['state'], enabled: boolean) {
  if (enabled !== (state.get('diskUsage') === 'true')) state.delete('catalog')
  state.set('diskUsage', String(enabled))
}
/** Loads rows once per key and keeps the most recently used entries. Empty results are not kept. */
export async function cached<K>(
  cache: Map<K, unknown[][]>,
  key: K,
  load: (key: K) => Promise<unknown[][]>,
  // Bounds memory on databases with thousands of tables.
  limit = 200,
) {
  const rows = cache.get(key) ?? (await load(key))
  cache.delete(key)
  if (rows.length) cache.set(key, rows)
  for (const oldest of cache.keys()) {
    if (cache.size <= limit) break
    cache.delete(oldest)
  }
  return rows
}
export async function relations({ state, signal }: Context, load: () => Promise<unknown[][]>) {
  async function catalog(): Promise<unknown[][]> {
    const cached = state.get('catalog')
    if (cached) {
      const { time, rows } = JSON.parse(cached)
      if (Date.now() - time < 30000) return rows
    }
    const rows = await load()
    signal.throwIfAborted()
    if (rows.length <= 2000) state.set('catalog', JSON.stringify({ time: Date.now(), rows }))
    return rows
  }
  return (await catalog()).map(([schema, name, kind, size]) => ({
    schema: String(schema),
    name: String(name),
    size: state.get('diskUsage') === 'true' && typeof size === 'string' ? size : undefined,
    base: kind === 'BASE TABLE',
    view: kind === 'VIEW',
  }))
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
