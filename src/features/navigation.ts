import type { Catalog, Relation } from '../core/catalog'
import { decorate, icon, tool } from '../core/icons'
import { appendRows, listingNote, redraw } from '../core/table-list'
import { bar, button, type Context, dialog, el, input, select } from '../core/ui'
import type { Table } from '../dialects/sql'
import { format, labels } from '../messages'
import { sqlLabels } from '../messages/sql'

export function navigation(
  ctx: Context,
  catalog: Catalog,
  initial: Relation | undefined,
  label: (t: Table) => string,
  extras: HTMLElement[],
  change: (table: Relation) => void,
  create?: HTMLButtonElement,
) {
  const {
    side,
    state,
    config,
    i18n: { count, locale },
  } = ctx
  const l = labels(config, sqlLabels)
  const { tables } = catalog
  // May be listed later than it opens.
  let current: Relation | undefined
  let unlisted = false
  // The latest requested table, which may still be waiting for the list.
  let request = 0
  const trail: string[] = JSON.parse(state.get('trail') ?? '[]')
  let index = Number(state.get('position') ?? -1)
  let active = ''
  function record(table: Relation, pos?: number) {
    const name = label(table)
    current = table
    active = name
    catalog.remember(table)
    unlisted = !tables.includes(table)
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
  if (initial) record(initial)
  function choose(table: Relation, pos?: number) {
    request++
    record(table, pos)
    for (const entry of list.querySelectorAll('button[data-table]')) {
      entry.classList.toggle('active', entry.getAttribute('data-table') === active)
    }
    updateHeader()
  }
  function open(name: string, pos?: number) {
    const table = tables.find((t) => label(t) === name) ?? (name === active ? current : undefined)
    if (!table) {
      if (catalog.status === 'complete') return
      const token = ++request
      void catalog.whole().then((listed) => {
        // A later choice wins, and work started in the meantime must not disappear.
        if (!listed || token !== request) return
        if (ctx.root.matches('[data-dirty]') || ctx.root.querySelector('dialog[open]')) return
        open(name, pos)
      })
      return
    }
    choose(table, pos)
    change(table)
  }
  const top = bar(
    el('span', config.databaseId || config.dialect, 'mono grow'),
    tool('refresh', l.refreshSchema, () => {
      state.forget(true)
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
  const selected = new Set<Table>()
  const selection = el('div')
  async function updateSelection() {
    selection.hidden = !selected.size
    if (selected.size) {
      const { selectionBar } = await import('./selection')
      selection.replaceChildren(selectionBar(ctx, catalog, selected, label, () => draw()))
    }
  }
  side.append(top, toolbar, selection, ...listingNote(ctx, catalog), list)
  function draw(keep: string[] = []) {
    const term = search.value.toLocaleLowerCase(locale)
    const type = Number(state.get('kind') ?? 0)
    filter.classList.toggle('active', !!type)
    const { scrollTop } = list
    list.replaceChildren()
    const groups = new Map<string, Relation[]>()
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
        const row = (t: Relation) => {
          const name = label(t)
          const b = tool(
            'table',
            flat && config.dialect === 'postgresql' ? name : t.name,
            () => open(name),
            true,
          )
          b.title = name
          if (t.size) {
            b.append(el('small', ' ' + t.size))
            b.title += ' · ' + t.size
          }
          b.dataset.table = name
          b.classList.toggle('active', name === active)
          if (create && t.base) {
            const box = input(format(l.selectTable, { table: name }))
            box.type = 'checkbox'
            box.checked = selected.has(t)
            box.onchange = () => {
              if (box.checked) selected.add(t)
              else selected.delete(t)
              void updateSelection()
            }
            const line = el('div', '', 'relation')
            line.append(box, b)
            return line
          }
          return b
        }
        appendRows(list, objects, row, (t) => label(t) === active || keep.includes(label(t)))
      }
    }
    if (!term && !type) list.append(...extras)
    // An incomplete list cannot tell that nothing matches.
    if (!groups.size && tables.length && catalog.status === 'complete')
      list.append(el('p', l.noMatches))
    list.scrollTop = scrollTop
  }
  search.oninput = () => {
    state.set('search', search.value)
    draw()
  }
  draw()
  const reveal = () => list.querySelector('.active')?.scrollIntoView({ block: 'nearest' })
  reveal()
  catalog.listen((grown) => {
    if (!grown) return
    // A stored list may have held tables that are gone or views by now.
    if (selected.size) {
      const listed = new Set<Table>(tables.filter((t) => t.base))
      for (const table of selected) if (!listed.has(table)) selected.delete(table)
      void updateSelection()
    }
    redraw(list, draw)
    if (!unlisted || !current || !tables.includes(current)) return
    unlisted = false
    // Shows the open table once it is listed, unless the list is in use.
    if (!list.scrollTop && !list.matches(':hover, :focus-within')) reveal()
  })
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
  // Kept together so they wrap to a second row as one group.
  const actions = el('div', '', 'actions')
  const head = bar(back, forward, history, title, tabs, space, actions)
  head.classList.add('toolbar')
  function updateHeader() {
    back.disabled = index <= 0
    forward.disabled = index >= trail.length - 1
    title.textContent = current?.name ?? ''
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
    actions.replaceChildren()
    return actions
  }
  return { head, header, open, choose }
}
