import { decorate, tool } from '../core/icons'
import { bar, button, type Context, el, input, select } from '../core/ui'
import { type Filter, operators } from '../dialects/sql'
import { labels } from '../messages'
import { sqlLabels } from '../messages/sql'

export function filterPanel(
  ctx: Context,
  fields: string[],
  initial: Filter[],
  apply: (next: Filter[]) => void,
  openSql?: (draft: Filter[]) => void,
) {
  const l = labels(ctx.config, sqlLabels)
  const { count, number } = ctx.i18n
  const filterButton = tool('filter', l.filter, toggleFilters)
  const panel = el('section', '', 'filters')
  panel.setAttribute('aria-label', l.filters)
  const form = el('div')
  const options = Object.keys(operators)
  const captions = Object.values(operators).map((key) => l[key])
  function updateRows() {
    for (const [i, row] of Array.from(form.children).entries()) {
      const label = row.querySelector('span')
      if (label) label.textContent = i ? l.and : l.where
      const remove = row.querySelector('button')
      if (remove) remove.disabled = form.childElementCount === 1
    }
  }
  function add(f?: Filter) {
    const col = select(fields, l.column)
    const op = select(options, l.operator, captions)
    const value = input(l.value, f?.value)
    if (f) {
      col.value = f.column
      op.value = f.op
    }
    function change() {
      value.hidden = op.value.startsWith('IS ')
      value.placeholder = op.value === 'IN' ? l.inValues : l.value
    }
    op.onchange = change
    change()
    const row = bar(
      el('span'),
      col,
      op,
      value,
      tool('trash', l.removeFilter, () => {
        row.remove()
        updateRows()
      }),
    )
    form.append(row)
    updateRows()
    return value
  }
  function readFilters() {
    return Array.from(form.querySelectorAll('.bar'), (row) => {
      const [column, op] = row.querySelectorAll('select')
      return {
        column: column.value,
        op: op.value,
        value: row.querySelector<HTMLInputElement>('input:not([hidden])')?.value ?? '',
      }
    }).filter((f) => f.op.startsWith('IS ') || f.value !== '')
  }
  function toggleFilters() {
    if (panel.isConnected) panel.remove()
    else {
      if (!form.childElementCount) {
        if (initial.length) initial.forEach(add)
        else add()
      }
      filterButton.closest('.toolbar')?.after(panel)
      form.querySelector<HTMLInputElement>('input:not([hidden])')?.focus()
    }
    filterButton.setAttribute('aria-expanded', String(panel.isConnected))
  }
  function clear() {
    form.replaceChildren()
    add()
    apply([])
  }
  const controls = bar(
    tool('plus', l.addCondition, () => add().focus(), true),
    el('span', '', 'grow'),
  )
  if (openSql)
    controls.append(tool('terminal', l.openSql, () => ctx.run(() => openSql(readFilters())), true))
  controls.append(
    button(l.clearFilters, clear),
    button(l.applyFilters, () => apply(readFilters()), 'primary'),
  )
  panel.append(form, controls)
  panel.onkeydown = (e) => {
    if (e.key === 'Escape') {
      toggleFilters()
      filterButton.focus()
    }
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement) apply(readFilters())
  }

  function update(active: number) {
    filterButton.textContent = active ? count('activeFilters', active) : l.filter
    decorate(filterButton, 'filter')
    filterButton.setAttribute('aria-expanded', String(panel.isConnected))
    if (active) {
      const badge = el('span', number(active), 'filter-count')
      badge.setAttribute('aria-hidden', 'true')
      filterButton.append(badge)
    }

    filterButton.classList.toggle('active', !!active)
  }
  return { filterButton, clear, update }
}
