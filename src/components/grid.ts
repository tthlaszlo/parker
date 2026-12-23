import { icon } from '../core/icons'
import { button, el, show } from '../core/ui'
import type { Reference } from '../dialects/fields'
import { format, type Localization } from '../messages'
import type { RelatedRow } from './related-row'
export function grid(
  { l, number }: Localization,
  columns: string[],
  rows: unknown[][],
  options: {
    references?: (Reference | undefined)[]
    preview?: (request: RelatedRow) => HTMLElement
    keys?: string[]
    compact?: boolean
    sortOrder?: { column: string; desc: boolean }[]
    types?: string[]
    sort?: (i: number) => void
    edit?: (i: number, j: number, anchor: HTMLElement) => void
    clipboard?: (
      i: number,
      j: number,
      anchor: HTMLElement,
      action: 'copy' | 'paste' | 'menu',
    ) => void
    /** Cells that offer an edit button. Every cell with a clipboard offers a copy button. */
    editable?: (i: number, j: number) => boolean
    draft?: (i: number, j: number) => string | null | undefined
    select?: (i: number, on: boolean) => void
    selected?: Set<number>
  } = {},
) {
  const view = el('div', '', 'viewport'),
    plane = el('div', '', 'plane'),
    widths = columns.map((name, i) =>
      Math.min(
        320,
        Math.max(
          140,
          46 +
            (options.references?.[i] ? 20 : 0) +
            name.length * 8 +
            (options.types?.[i]?.length ?? 0) * 7,
        ),
      ),
    ),
    gutter = 48,
    height = options.compact ? 28 : 36
  view.style.setProperty('--row', height + 'px')
  view.setAttribute('role', 'grid')
  view.setAttribute('aria-label', l.grid)
  view.tabIndex = 0
  const lines = el('div')
  lines.style.display = 'contents'
  const detail = el('div', '', 'detail')
  plane.append(lines, detail)
  view.append(plane)
  // One set of buttons moves to the cell in use, so scrolling does not build them for every cell.
  const tools = el('div', '', 'cell-tools')
  tools.ondblclick = (event) => event.stopPropagation()
  function offer(i: number, j: number, cell: HTMLElement) {
    if (tools.parentElement === cell) return
    const add = (name: 'edit' | 'copy', label: string, action: () => void) => {
      const tool = button('', action, '', label)
      tool.title = label
      tool.append(icon(name))
      tools.append(tool)
    }
    tools.replaceChildren()
    if (options.editable?.(i, j)) add('edit', l.editCell, () => options.edit?.(i, j, cell))
    add('copy', l.copyValue, () => options.clipboard?.(i, j, cell, 'copy'))
    cell.append(tools)
  }
  let expanded: { row: number; column: number; controller: AbortController } | undefined
  function close() {
    const previous = expanded
    expanded?.controller.abort()
    expanded = undefined
    detail.replaceChildren()
    paint(previous)
  }
  function toggle(row: number, column: number, target: Reference) {
    if (expanded?.row === row && expanded.column === column) return close()
    if (!options.preview) return
    expanded?.controller.abort()
    const controller = new AbortController()
    expanded = { row, column, controller }
    const panel = options.preview({
      source: columns[column],
      value: rows[row][column],
      target,
      signal: controller.signal,
      close,
    })
    detail.replaceChildren(panel)
    paint()
    panel.querySelector('button')?.focus({ preventScroll: true })
    detail.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }
  function paint(restore?: { row: number; column: number }) {
    let focus: HTMLElement = view
    const extra = expanded ? 146 : 0
    const start = expanded ? (expanded.row + 2) * height : 0
    if (expanded) {
      detail.style.top = start + 'px'
      detail.style.setProperty('--preview-height', extra + 'px')
      detail.style.setProperty('--width', view.clientWidth + 'px')
    }
    const scroll = view.scrollTop - Math.min(extra, Math.max(0, view.scrollTop - start))
    const top = Math.max(0, Math.floor(scroll / height) - 3),
      end = Math.min(rows.length, top + Math.ceil(view.clientHeight / height) + 8)
    plane.style.height = (rows.length + 1) * height + extra + 'px'
    plane.style.width = widths.reduce((a, b) => a + b, gutter) + 'px'
    const result = document.createDocumentFragment()
    function row(i: number) {
      const header = i === -1,
        r = el('div', '', 'row' + (header ? ' header' : ''))
      r.setAttribute('role', 'row')
      if (!header)
        r.style.top = (i + 1) * height + (expanded && i > expanded.row ? extra : 0) + 'px'
      const rowNumber = header ? '#' : number(i + 1)
      const start = el('span', options.select ? '' : rowNumber, 'num')
      start.style.width = gutter + 'px'
      if (options.select) {
        const check = el('input')
        check.type = 'checkbox'
        const selected = options.selected?.size ?? 0
        check.disabled = !rows.length
        check.checked = header
          ? selected > 0 && selected === rows.length
          : (options.selected?.has(i) ?? false)
        check.indeterminate = header && selected > 0 && selected < rows.length
        check.setAttribute(
          'aria-label',
          header ? l.selectAll : format(l.selectRow, { row: rowNumber }),
        )
        check.onchange = () => {
          if (header) {
            for (let n = 0; n < rows.length; n++)
              options.selected?.[check.checked ? 'add' : 'delete'](n)
            options.select?.(0, check.checked)
          } else options.select?.(i, check.checked)
          paint()
          plane.querySelectorAll('input')[header ? 0 : i - top + 1]?.focus({ preventScroll: true })
        }
        start.append(check)
        r.classList.toggle('selected', !header && check.checked)
      }
      r.append(start)
      let x = gutter
      for (let j = 0; j < columns.length; j++) {
        const width = widths[j]
        x += width
        if (x < view.scrollLeft) continue
        if (x - width > view.scrollLeft + view.clientWidth + 180) break
        const draft = header ? undefined : options.draft?.(i, j)
        const value = header ? columns[j] : draft === undefined ? rows[i][j] : draft
        const cell = el('div', '', 'cell' + (value === null ? ' null' : ''))
        cell.style.left = x - width + 'px'
        cell.style.width = width + 'px'
        cell.setAttribute('role', header ? 'columnheader' : 'gridcell')
        const target = options.references?.[j]
        if (header) {
          const name = options.sort
            ? button(String(value), () => options.sort?.(j))
            : el('b', String(value))
          name.title = String(value)
          const handle = el('i')
          handle.onpointerdown = (e) => {
            const initial = e.clientX
            handle.setPointerCapture(e.pointerId)
            handle.onpointerup = (ev) => {
              widths[j] = Math.max(80, width + ev.clientX - initial)
              paint()
            }
          }
          if (options.keys?.includes(columns[j])) {
            const key = icon('key')
            key.setAttribute('aria-label', l.primaryKey)
            cell.append(key)
          }
          if (target) {
            const link = icon('link')
            link.classList.add('foreign')
            link.removeAttribute('aria-hidden')
            link.setAttribute('role', 'img')
            cell.title = format(l.foreignKey, {
              target: [target.schema, target.name, target.key].join('.'),
            })
            link.setAttribute('aria-label', cell.title)
            cell.append(link)
          }
          const order = options.sortOrder?.find((s) => s.column === columns[j])
          if (order) cell.setAttribute('aria-sort', order.desc ? 'descending' : 'ascending')
          cell.append(name, el('small', options.types?.[j] ?? ''), handle)
        } else {
          const text = value === null ? l.nullValue : show(value)
          cell.textContent = text.slice(0, 500)
          cell.title = text.slice(0, 1000)
          if (target && value != null && options.preview) {
            const label = format(l.showRelated, { table: target.name, row: rowNumber })
            const trigger = button('', () => toggle(i, j, target), 'resolve', label)
            trigger.title = label
            trigger.setAttribute(
              'aria-expanded',
              String(expanded?.row === i && expanded.column === j),
            )
            trigger.append(icon('link'))
            trigger.ondblclick = (event) => event.stopPropagation()
            if (restore?.row === i && restore.column === j) focus = trigger
            cell.prepend(trigger)
          }
          if (draft !== undefined) cell.style.boxShadow = 'inset 0 -3px var(--accent)'
          const clipboard = options.clipboard
          if (clipboard) {
            cell.tabIndex = 0
            cell.onpointerenter = cell.onfocus = () => offer(i, j, cell)
            cell.dataset.at = `${i}:${j}`
            cell.oncontextmenu = (event) => {
              if (event.target !== cell) return
              event.preventDefault()
              cell.focus({ preventScroll: true })
              clipboard(i, j, cell, 'menu')
            }
            cell.onkeydown = (event) => {
              if (
                event.target !== cell ||
                !(event.ctrlKey || event.metaKey) ||
                event.altKey ||
                event.shiftKey
              )
                return
              const key = event.key.toLowerCase()
              if (key !== 'c' && key !== 'v') return
              event.preventDefault()
              if (!event.repeat) clipboard(i, j, cell, key === 'c' ? 'copy' : 'paste')
            }
          }
          cell.ondblclick = () => options.edit?.(i, j, cell)
        }
        r.append(cell)
      }
      return r
    }
    result.append(row(-1))
    for (let i = top; i < end; i++) result.append(row(i))
    // Repainting replaces the cells, so keyboard focus moves to the new copy.
    const focused = lines.querySelector<HTMLElement>('.cell:focus')?.dataset.at
    lines.replaceChildren(result)
    if (focused)
      lines.querySelector<HTMLElement>(`[data-at="${focused}"]`)?.focus({ preventScroll: true })
    if (restore) focus.focus({ preventScroll: true })
  }
  view.onscroll = () => paint()
  const observer = new ResizeObserver(() => {
    if (view.isConnected) paint()
    else {
      expanded?.controller.abort()
      observer.disconnect()
    }
  })
  observer.observe(view)
  paint()
  return view
}

export function gridLoader(
  { l }: Localization,
  name: string,
  compact: boolean,
  width: number,
  height: number,
) {
  const panel = el('section', '', 'table-loader')
  panel.setAttribute('role', 'status')
  const skeleton = gridSkeleton(
    Math.ceil(height / 28) + 1,
    Math.ceil(width / 145) + 1,
    compact ? 28 : 36,
  )
  const badge = el('div', '', 'loading-badge')
  badge.append(el('span', '', 'spinner'), el('span', l.loading + ' ' + name, 'mono'))
  panel.append(skeleton, badge)
  return panel
}

export function gridSkeleton(rows: number, cols: number, step: number) {
  const skeleton = el('div', '', 'skeleton')
  skeleton.setAttribute('aria-hidden', 'true')
  skeleton.style.setProperty('--step', step + 'px')
  for (let i = 0; i < rows; i++) {
    const row = el('div')
    for (let j = 0; j < cols; j++) {
      const cell = el('span')
      cell.style.setProperty('--length', 48 + ((j * 37 + i * 13) % 65) + 'px')
      row.append(cell)
    }
    skeleton.append(row)
  }
  return skeleton
}
