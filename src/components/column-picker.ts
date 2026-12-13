import { icon, pathIcon } from '../core/icons'
import { type Context, el, input } from '../core/ui'
import { labels } from '../messages'
import { sqlLabels } from '../messages/sql'

export function openColumnPicker(
  ctx: Context,
  trigger: HTMLButtonElement,
  fields: string[],
  types: string[],
) {
  const panel = trigger.closest('.filters')
  if (!panel || !trigger.isConnected || ctx.signal.aborted) return
  panel.querySelector('.column-picker')?.remove()
  const l = labels(ctx.config, sqlLabels)
  const popup = el('div', '', 'column-picker')
  popup.popover = 'auto'
  const head = el('div')
  const search = input(l.searchColumns)
  search.role = 'combobox'
  search.ariaExpanded = 'true'
  search.setAttribute('aria-autocomplete', 'list')
  const list = el('div')
  list.role = 'listbox'
  list.id = 'filter-columns'
  list.ariaLabel = l.column
  search.setAttribute('aria-controls', list.id)
  const empty = el('div', l.noMatchingColumns)
  empty.role = 'status'
  head.append(icon('search'), search)
  popup.append(head, list, empty)
  panel.append(popup)

  let active = -1
  let rows: HTMLElement[] = []
  function highlight(index: number) {
    list.children[active]?.classList.remove('active')
    active = index
    const option = list.children[index]
    if (!option) {
      search.removeAttribute('aria-activedescendant')
      return
    }
    option.classList.add('active')
    search.setAttribute('aria-activedescendant', option.id)
    option.scrollIntoView({ block: 'nearest' })
  }
  function render() {
    const term = search.value.toLowerCase()
    rows = []
    let current = 0
    fields.forEach((name, i) => {
      if (!name.toLowerCase().includes(term)) return
      const row = el('div', '', 'mono')
      row.role = 'option'
      row.id = 'filter-column-' + i
      row.title = name + ' · ' + types[i]
      row.append(el('span', name), el('small', types[i]))
      row.ariaSelected = String(name === trigger.value)
      if (name === trigger.value) {
        row.append(pathIcon('M4 12l5 5L20 6'))
        if (!term) current = rows.length
      }
      const index = rows.length
      row.onpointerenter = () => highlight(index)
      row.onclick = () => {
        const changed = trigger.value !== name
        trigger.value = name
        trigger.textContent = name
        trigger.title = name
        if (changed) trigger.dispatchEvent(new Event('change'))
        popup.hidePopover()
        trigger.focus()
      }
      rows.push(row)
    })
    list.replaceChildren(...rows)
    empty.hidden = !!rows.length
    highlight(rows.length ? current : -1)
  }
  search.oninput = render
  search.onkeydown = (e) => {
    e.stopPropagation()
    if (e.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      rows[active]?.click()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const n = list.childElementCount
      if (n) highlight((active + (e.key === 'ArrowDown' ? 1 : -1) + n) % n)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      popup.hidePopover()
      trigger.focus()
    }
  }
  search.onblur = () => {
    if (popup.matches(':popover-open')) popup.hidePopover()
  }
  list.onmousedown = (e) => e.preventDefault()
  popup.onbeforetoggle = (e) => {
    if (e.newState === 'closed') trigger.ariaExpanded = 'false'
  }
  popup.ontoggle = () => {
    if (!popup.matches(':popover-open')) popup.remove()
  }
  const rect = trigger.getBoundingClientRect()
  const below = window.innerHeight - rect.bottom
  const above = below < 370 && rect.top > below
  popup.style.maxHeight = Math.max(0, (above ? rect.top : below) - 12) + 'px'
  popup.style[above ? 'bottom' : 'top'] =
    (above ? window.innerHeight - rect.top : rect.bottom) + 4 + 'px'
  popup.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 264)) + 'px'
  popup.showPopover()
  trigger.ariaExpanded = 'true'
  search.focus({ preventScroll: true })
  render()
}
