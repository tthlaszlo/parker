import { decorate, pathIcon, tool } from '../core/icons'
import { bar, button, type Context, el, input, select } from '../core/ui'
import { type Filter, operators } from '../dialects/sql'
import { labels } from '../messages'
import { sqlLabels } from '../messages/sql'

const match = 'M3 5h18M3 12h6M3 19h6M19 15a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0m-1 2.5 3 3'
const circle = 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0'
const square = 'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2Z'
const symbols: Record<keyof typeof operators, [string, string]> = {
  '=': ['=', 'M5 9h14M5 15h14'],
  '<>': ['≠', 'M5 9h14M5 15h14M6 20 18 4'],
  '>': ['›', 'M9 6l6 6-6 6'],
  '>=': ['»', 'M5 7l5 5-5 5M13 7l5 5-5 5'],
  '<': ['‹', 'M15 6l-6 6 6 6'],
  '<=': ['«', 'M11 7l-5 5 5 5M19 7l-5 5 5 5'],
  LIKE: ['⌕', match],
  ILIKE: ['⌕', match],
  'NOT LIKE': ['⌕', match],
  IN: ['☷', 'M3 5h1M3 12h1M3 19h1M8 5h13M8 12h13M8 19h13'],
  'IS NULL': ['∅', circle + 'M2 2l20 20'],
  'IS NOT NULL': ['○', circle],
  'IS EMPTY': ['⬚', square],
  'IS NOT EMPTY': ['□', square],
}

function operatorSelect(label: string, captions: string[]) {
  const keys = Object.keys(operators) as (keyof typeof operators)[]
  const operator = select(keys, label, captions)
  operator.className = 'operator'
  const rich = CSS.supports('appearance', 'base-select') && 'HTMLSelectedContentElement' in window
  for (const [i, key] of keys.entries()) {
    const [glyph, path] = symbols[key]
    const option = operator.options[i]
    if (rich) {
      const icon = pathIcon(path)
      if (key === 'IS EMPTY') icon.setAttribute('stroke-dasharray', '2 4')
      option.prepend(icon)
    } else {
      option.text = glyph + '  ' + captions[i]
      option.setAttribute('aria-label', captions[i])
    }
  }
  if (rich) {
    const face = el('button')
    face.type = 'button'
    face.append(document.createElement('selectedcontent'))
    operator.prepend(face)
  }
  return operator
}

export function filterPanel(
  ctx: Context,
  fields: string[],
  types: string[],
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
  const captions = Object.values(operators).map((key) => l[key])
  function updateRows() {
    for (const [i, row] of Array.from(form.children).entries()) {
      if (i === 0) row.firstElementChild?.replaceChildren(l.where)
      const remove = row.querySelector<HTMLButtonElement>('button.icon')
      if (remove) remove.disabled = form.childElementCount === 1
    }
  }
  function add(f?: Filter) {
    const connection = el('span', l.where, 'filter-join')
    if (form.childElementCount) {
      const join = select(['AND', 'OR'], l.filterJoin, [l.and, l.or])
      join.value = f?.join ?? 'AND'
      connection.replaceChildren(join)
    }
    const name = f?.column ?? fields[0]
    const col = button(
      name,
      () =>
        ctx.run(async () => {
          const { openColumnPicker } = await import('./column-picker')
          openColumnPicker(ctx, col, fields, types)
        }),
      'filter-column mono',
      l.column,
    )
    col.value = col.title = name
    col.ariaHasPopup = 'listbox'
    col.ariaExpanded = 'false'
    const op = operatorSelect(l.operator, captions)
    const value = input(l.value, f?.value)
    if (f) {
      op.value = f.op
    }
    function change() {
      value.hidden = op.value.startsWith('IS ')
      value.placeholder = op.value === 'IN' ? l.inValues : l.value
    }
    op.onchange = change
    change()
    const row = bar(
      connection,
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
    return Array.from(form.querySelectorAll('.bar'), (row): Filter => {
      const column = row.querySelector<HTMLButtonElement>('.filter-column')
      const op = row.querySelector<HTMLSelectElement>('.operator')
      const join = row.querySelector<HTMLSelectElement>('.filter-join select')
      return {
        join: join?.value === 'OR' ? 'OR' : 'AND',
        column: column?.value ?? fields[0],
        op: op?.value ?? '=',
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
      if (CSS.supports('selector(select:open)') && panel.querySelector('select:open')) return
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
