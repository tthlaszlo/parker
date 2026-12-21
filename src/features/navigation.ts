import { decorate, icon, tool } from '../core/icons'
import { bar, button, type Context, dialog, el, input, select } from '../core/ui'
import type { Table } from '../dialects/sql'
import { labels } from '../messages'
import { sqlLabels } from '../messages/sql'

export function navigation(
  ctx: Context,
  tables: (Table & { view: boolean })[],
  current: Table | undefined,
  label: (t: Table) => string,
  extras: HTMLElement[],
  change: (table: Table & { view: boolean }) => void,
  create?: HTMLButtonElement,
) {
  const {
    side,
    state,
    config,
    i18n: { count, locale },
  } = ctx
  const l = labels(config, sqlLabels)
  const trail: string[] = JSON.parse(state.get('trail') ?? '[]')
  let index = Number(state.get('position') ?? -1)
  let active = ''
  function record(name: string, pos?: number) {
    active = name
    if (pos !== undefined) index = pos
    if (trail[index] !== name) {
      trail.splice(index + 1, trail.length, name)
      if (trail.length > 25) trail.shift()
      index = trail.length - 1
      state.set('trail', JSON.stringify(trail))
    }
    state.set('position', String(index))
    state.set('table', name)
  }
  if (current) record(label(current))
  function open(name: string, pos?: number) {
    const table = tables.find((t) => label(t) === name)
    if (!table) return
    record(name, pos)
    for (const entry of list.querySelectorAll('button[data-table]')) {
      entry.classList.toggle('active', entry.getAttribute('data-table') === name)
    }
    updateHeader()
    change(table)
  }
  const top = bar(
    el('span', config.databaseId || config.dialect, 'mono grow'),
    tool('refresh', l.refreshSchema, () => {
      state.delete('catalog')
      ctx.refresh()
    }),
  )
  if (create) top.append(decorate(create, 'plus'))
  const search = input(l.searchTables, state.get('search'))
  const searchBox = el('div', '', 'search')
  searchBox.append(icon('search'), search)
  const list = el('div', '', 'list')
  const kinds = [l.allObjects, l.browse, l.views]
  const kind = select(kinds, l.objectType)
  kind.selectedIndex = Number(state.get('kind') ?? 0)
  const filter = tool('filter', l.objectType, () => {
    kind.selectedIndex = Number(state.get('kind') ?? 0)
    dialog(
      ctx,
      l.objectType,
      kind,
      () => {
        state.set('kind', String(kind.selectedIndex))
        draw()
      },
      l.apply,
    )
  })
  const toolbar = bar(searchBox, filter)
  top.classList.add('database')
  toolbar.classList.add('searchbar')
  side.append(top, toolbar, list)
  function draw() {
    const term = search.value.toLocaleLowerCase(locale)
    const type = Number(state.get('kind') ?? 0)
    filter.classList.toggle('active', !!type)
    list.replaceChildren()
    const groups = new Map<string, typeof tables>()
    const flat = state.get('flat') === 'true'
    for (const table of tables) {
      if (
        !label(table).toLocaleLowerCase(locale).includes(term) ||
        (type && table.view !== (type === 2))
      )
        continue
      const group = flat ? '' : table.schema
      if (!groups.has(group)) groups.set(group, [])
      groups.get(group)?.push(table)
    }
    for (const [schema, items] of groups) {
      if (schema && config.dialect === 'postgresql' && (schema !== 'public' || groups.size > 1))
        list.append(el('strong', schema))
      for (const view of [false, true]) {
        const objects = items.filter((t) => t.view === view)
        if (!objects.length) continue
        list.append(el('div', count(view ? 'viewsCount' : 'tables', objects.length), 'group'))
        for (const t of objects) {
          const name = label(t)
          const b = tool(
            'table',
            flat && config.dialect === 'postgresql' ? name : t.name,
            () => open(name),
            true,
          )
          b.title = name
          b.dataset.table = name
          b.classList.toggle('active', name === active)
          list.append(b)
        }
      }
    }
    if (!term && !type) list.append(...extras)
    if (!groups.size && tables.length) list.append(el('p', l.noMatches))
  }
  search.oninput = () => {
    state.set('search', search.value)
    draw()
  }
  draw()
  list.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
  const back = tool('left', l.back, () => open(trail[index - 1], index - 1))
  const forward = tool('right', l.forward, () => open(trail[index + 1], index + 1))
  const history = tool('history', l.recent, () => {
    const links = el('div', '', 'stack')
    for (const [pos, name] of trail.entries())
      links.prepend(
        button(
          name,
          () => {
            links.closest('dialog')?.close()
            open(name, pos)
          },
          pos === index ? 'active' : '',
        ),
      )
    dialog(ctx, l.recent, links, () => {}, l.close)
  })
  const tabs = bar()
  tabs.className = 'segments'
  const title = el('strong', '', 'mono')
  const space = el('span', '', 'grow')
  const head = bar(back, forward, history, title, tabs, space)
  head.classList.add('toolbar')
  function updateHeader() {
    back.disabled = index <= 0
    forward.disabled = index >= trail.length - 1
    title.textContent = tables.find((t) => label(t) === active)?.name ?? ''
    title.title = active
    for (const control of head.querySelectorAll('button')) {
      if (control !== back && control !== forward && control !== history) control.disabled = true
    }
  }
  updateHeader()
  function header(structure: boolean, data: () => void, details: () => void) {
    tabs.replaceChildren(
      button(l.data, data, structure ? '' : 'active'),
      button(l.structure, details, structure ? 'active' : ''),
    )
    while (space.nextSibling) space.nextSibling.remove()
    return head
  }
  return { header, open }
}
