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
    /** Initial column widths in pixels, instead of widths based on the names. */
    widths?: number[]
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
    widths = columns.map(
      (name, i) =>
        options.widths?.[i] ??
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
  view.setAttribute('aria-rowcount', String(rows.length + 1))
  view.setAttribute('aria-colcount', String(columns.length))
  // With data cells, one of them is the Tab stop instead of the viewport.
  view.tabIndex = rows.length && columns.length ? -1 : 0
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
      tool.dataset.tool = name
      tool.title = label
      tool.append(icon(name))
      tools.append(tool)
    }
    tools.replaceChildren()
    if (options.editable?.(i, j)) add('edit', l.editCell, () => options.edit?.(i, j, cell))
    add('copy', l.copyValue, () => options.clipboard?.(i, j, cell, 'copy'))
    cell.append(tools)
  }
  // The roving Tab stop. It follows the scroll position until it first takes focus.
  const active = { row: 0, column: 0 }
  let held = false
  let painting = false
  function rove() {
    const at = `${active.row}:${active.column}`
    for (const node of lines.querySelectorAll<HTMLElement>('[data-at]')) {
      const index = node.dataset.at === at ? 0 : -1
      node.tabIndex = index
      const trigger = node.querySelector<HTMLButtonElement>('.resolve')
      if (trigger) trigger.tabIndex = index
      // Buttons in use stay with the active cell, so that a repaint does not change the Tab order.
      if (!index && tools.parentElement) offer(active.row, active.column, node)
    }
    // The header checkbox has row -1 and stays a Tab stop of its own.
    for (const check of lines.querySelectorAll<HTMLInputElement>('input[data-row]'))
      check.tabIndex = ['-1', String(active.row)].includes(check.dataset.row as string) ? 0 : -1
  }
  function activate(row: number, column = active.column) {
    held = true
    active.row = row
    active.column = column
    rove()
  }
  function columnStart(column: number) {
    return widths.slice(0, column).reduce((a, b) => a + b, gutter)
  }
  // Scrolls a cell out from under the sticky header and row numbers.
  function reveal(i: number, j: number) {
    const top = (i + 1) * height + (expanded && i > expanded.row ? previewHeight : 0)
    if (top < view.scrollTop + height) view.scrollTop = top - height
    else if (top + height > view.scrollTop + view.clientHeight)
      view.scrollTop = top + height - view.clientHeight
    const left = columnStart(j),
      right = left + widths[j]
    if (left < view.scrollLeft + gutter) view.scrollLeft = left - gutter
    else if (right > view.scrollLeft + view.clientWidth)
      view.scrollLeft = Math.min(left - gutter, right - view.clientWidth)
  }
  function navigate(event: KeyboardEvent, i: number, j: number) {
    const mod = event.ctrlKey || event.metaKey
    if (event.altKey || event.shiftKey || (mod && event.key !== 'Home' && event.key !== 'End'))
      return
    const page = Math.max(1, Math.floor(view.clientHeight / height) - 1)
    let row = i,
      column = j
    if (event.key === 'ArrowUp') row--
    else if (event.key === 'ArrowDown') row++
    else if (event.key === 'ArrowLeft') column--
    else if (event.key === 'ArrowRight') column++
    else if (event.key === 'PageUp') row -= page
    else if (event.key === 'PageDown') row += page
    else if (event.key === 'Home') {
      column = 0
      if (mod) row = 0
    } else if (event.key === 'End') {
      column = columns.length - 1
      if (mod) row = rows.length - 1
    } else return
    event.preventDefault()
    row = Math.max(0, Math.min(rows.length - 1, row))
    column = Math.max(0, Math.min(columns.length - 1, column))
    activate(row, column)
    reveal(row, column)
    paint()
    lines.querySelector<HTMLElement>(`[data-at="${row}:${column}"]`)?.focus({ preventScroll: true })
  }
  const previewHeight = 146
  let expanded: { row: number; column: number; controller: AbortController } | undefined
  function close() {
    const previous = expanded
    expanded?.controller.abort()
    expanded = undefined
    detail.replaceChildren()
    // Keeps the row of the trigger rendered, so that it can take focus back.
    if (previous) activate(previous.row, previous.column)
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
    const extra = expanded ? previewHeight : 0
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
    plane.style.width = columnStart(columns.length) + 'px'
    if (!held) {
      active.row = Math.max(0, Math.min(rows.length - 1, Math.ceil(scroll / height)))
      let column = 0
      for (let x = 0; column < columns.length - 1 && x < view.scrollLeft; column++)
        x += widths[column]
      active.column = column
    }
    const result = document.createDocumentFragment()
    function row(i: number) {
      const header = i === -1,
        r = el('div', '', 'row' + (header ? ' header' : ''))
      r.setAttribute('role', 'row')
      r.setAttribute('aria-rowindex', String(i + 2))
      if (!header)
        r.style.top = (i + 1) * height + (expanded && i > expanded.row ? extra : 0) + 'px'
      const rowNumber = header ? '#' : number(i + 1)
      const start = el('span', options.select ? '' : rowNumber, 'num')
      start.style.width = gutter + 'px'
      if (options.select) {
        const check = el('input')
        check.type = 'checkbox'
        check.dataset.row = String(i)
        if (!header) check.onfocus = () => activate(i)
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
          lines.querySelector<HTMLElement>(`[data-row="${i}"]`)?.focus({ preventScroll: true })
        }
        start.append(check)
        r.classList.toggle('selected', !header && check.checked)
      }
      r.append(start)
      let x = gutter
      for (let j = 0; j < columns.length; j++) {
        const width = widths[j]
        x += width
        // The active cell stays in the document, so that it keeps focus and its Tab stop.
        const kept = i === active.row && j === active.column
        const hidden = x < view.scrollLeft || x - width > view.scrollLeft + view.clientWidth + 180
        if (hidden && !kept) {
          // Past the right edge, only the active column of its row is still to come.
          const pending = i === active.row && j < active.column
          if (x - width > view.scrollLeft + view.clientWidth + 180 && !pending) break
          continue
        }
        const draft = header ? undefined : options.draft?.(i, j)
        const value = header ? columns[j] : draft === undefined ? rows[i][j] : draft
        const cell = el('div', '', 'cell' + (value === null ? ' null' : ''))
        cell.style.left = x - width + 'px'
        cell.style.width = width + 'px'
        cell.setAttribute('role', header ? 'columnheader' : 'gridcell')
        cell.setAttribute('aria-colindex', String(j + 1))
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
          cell.dataset.at = `${i}:${j}`
          cell.addEventListener('focusin', () => activate(i, j))
          cell.onfocus = () => {
            if (clipboard) offer(i, j, cell)
            // Tab can reach a cell that is out of view. Repaints and clicks do not scroll.
            if (!painting && cell.matches(':focus-visible')) reveal(i, j)
          }
          if (clipboard) {
            // A scroll under a resting pointer must not take a button from the keyboard.
            cell.onpointerenter = () => {
              if (!tools.querySelector(':focus-visible')) offer(i, j, cell)
            }
            cell.oncontextmenu = (event) => {
              if (event.target !== cell) return
              event.preventDefault()
              cell.focus({ preventScroll: true })
              clipboard(i, j, cell, 'menu')
            }
          }
          cell.onkeydown = (event) => {
            if (event.target !== cell) return
            // The pointer may have taken the buttons to another cell.
            if (event.key === 'Tab' && clipboard) return offer(i, j, cell)
            const mod = event.ctrlKey || event.metaKey
            const key = event.key.toLowerCase()
            if (
              clipboard &&
              mod &&
              !event.altKey &&
              !event.shiftKey &&
              (key === 'c' || key === 'v')
            ) {
              event.preventDefault()
              if (!event.repeat) clipboard(i, j, cell, key === 'c' ? 'copy' : 'paste')
            } else if (
              options.edit &&
              (key === 'enter' || key === 'f2') &&
              !(mod || event.altKey || event.shiftKey)
            ) {
              event.preventDefault()
              if (!event.repeat) options.edit(i, j, cell)
            } else navigate(event, i, j)
          }
          cell.ondblclick = () => options.edit?.(i, j, cell)
        }
        r.append(cell)
      }
      return r
    }
    result.append(row(-1))
    if (rows.length && active.row < top) result.append(row(active.row))
    for (let i = top; i < end; i++) result.append(row(i))
    if (rows.length && active.row >= end) result.append(row(active.row))
    // Repainting replaces the rows, so keyboard focus moves to the new copy.
    const focused = lines.querySelector<HTMLElement>(':focus')
    const at = focused?.closest<HTMLElement>('[data-at]')?.dataset.at
    const check = focused?.dataset.row
    const tool = focused?.dataset.tool
    const child = tool ? `[data-tool="${tool}"]` : focused?.matches('.resolve') ? '.resolve' : ''
    painting = true
    lines.replaceChildren(result)
    rove()
    if (check !== undefined)
      lines.querySelector<HTMLElement>(`[data-row="${check}"]`)?.focus({ preventScroll: true })
    if (at) {
      const cell = lines.querySelector<HTMLElement>(`[data-at="${at}"]`)
      cell?.focus({ preventScroll: true })
      // Focusing the cell brought its buttons back.
      if (child) cell?.querySelector<HTMLElement>(child)?.focus({ preventScroll: true })
    }
    if (restore) focus.focus({ preventScroll: true })
    painting = false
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
