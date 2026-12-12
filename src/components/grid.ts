import { button, el, show } from '../core/ui'
import { format, type Localization } from '../messages'
export function grid(
  { l, number }: Localization,
  columns: string[],
  rows: unknown[][],
  options: {
    types?: string[]
    sort?: (i: number) => void
    edit?: (i: number) => void
    select?: (i: number, on: boolean) => void
    selected?: Set<number>
  } = {},
) {
  const view = el('div', '', 'viewport'),
    plane = el('div', '', 'plane'),
    widths = columns.map(() => 180),
    gutter = Math.max(56, number(rows.length).length * 10 + (options.select ? 32 : 12)),
    height = 38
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
      const start = el('span', rowNumber, 'num')
      start.style.width = `${gutter}px`
      if (!header && options.select) {
        const check = el('input')
        check.type = 'checkbox'
        check.checked = options.selected?.has(i) ?? false
        check.setAttribute('aria-label', format(l.selectRow, { row: rowNumber }))
        check.onchange = () => options.select?.(i, check.checked)
        start.prepend(check)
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
