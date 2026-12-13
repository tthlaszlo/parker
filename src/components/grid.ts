import { icon } from '../core/icons'
import { button, el, show } from '../core/ui'
import { format, type Localization } from '../messages'
export function grid(
  { l, number }: Localization,
  columns: string[],
  rows: unknown[][],
  options: {
    keys?: string[]
    compact?: boolean
    sortOrder?: { column: string; desc: boolean }[]
    types?: string[]
    sort?: (i: number) => void
    edit?: (i: number) => void
    select?: (i: number, on: boolean) => void
    selected?: Set<number>
  } = {},
) {
  const view = el('div', '', 'viewport'),
    plane = el('div', '', 'plane'),
    widths = columns.map((name, i) =>
      Math.min(320, Math.max(140, 46 + name.length * 8 + (options.types?.[i]?.length ?? 0) * 7)),
    ),
    gutter = 48,
    height = options.compact ? 28 : 36
  view.style.setProperty('--row', height + 'px')
  view.setAttribute('role', 'grid')
  view.setAttribute('aria-label', l.grid)
  view.tabIndex = 0
  view.append(plane)
  function paint() {
    const top = Math.max(0, Math.floor(view.scrollTop / height) - 3),
      end = Math.min(rows.length, top + Math.ceil(view.clientHeight / height) + 8)
    plane.style.height = (rows.length + 1) * height + 'px'
    plane.style.width = widths.reduce((a, b) => a + b, gutter) + 'px'
    const result = document.createDocumentFragment()
    function row(i: number) {
      const header = i === -1,
        r = el('div', '', 'row' + (header ? ' header' : ''))
      r.setAttribute('role', 'row')
      if (!header) r.style.top = (i + 1) * height + 'px'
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
        const value = header ? columns[j] : rows[i][j]
        const cell = el('div', '', 'cell' + (value === null ? ' null' : ''))
        cell.style.left = x - width + 'px'
        cell.style.width = width + 'px'
        cell.setAttribute('role', header ? 'columnheader' : 'gridcell')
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
          const order = options.sortOrder?.find((s) => s.column === columns[j])
          if (order) cell.setAttribute('aria-sort', order.desc ? 'descending' : 'ascending')
          cell.append(name, el('small', options.types?.[j] ?? ''), handle)
        } else {
          const text = value === null ? l.nullValue : show(value)
          cell.textContent = text.slice(0, 500)
          cell.title = text.slice(0, 1000)
          cell.ondblclick = () => options.edit?.(i)
        }
        r.append(cell)
      }
      return r
    }
    result.append(row(-1))
    for (let i = top; i < end; i++) result.append(row(i))
    plane.replaceChildren(result)
  }
  view.onscroll = paint
  const observer = new ResizeObserver(() => {
    if (view.isConnected) paint()
    else observer.disconnect()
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
  const skeleton = el('div', '', 'skeleton')
  skeleton.setAttribute('aria-hidden', 'true')
  skeleton.style.setProperty('--step', compact ? '28px' : '36px')
  const rows = Math.ceil(height / 28) + 1
  const cols = Math.ceil(width / 145) + 1
  for (let i = 0; i < rows; i++) {
    const row = el('div')
    for (let j = 0; j < cols; j++) {
      const cell = el('span')
      cell.style.setProperty('--length', 48 + ((j * 37 + i * 13) % 65) + 'px')
      row.append(cell)
    }
    skeleton.append(row)
  }
  const badge = el('div', '', 'loading-badge')
  badge.append(el('span', '', 'spinner'), el('span', l.loading + ' ' + name, 'mono'))
  panel.append(skeleton, badge)
  return panel
}
