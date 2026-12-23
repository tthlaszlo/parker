import { setDiskUsage } from './catalog'
import { icon, tool } from './icons'
import { bar, button, type Context, dialog, el, input } from './ui'

export function progress(ctx: Pick<Context, 'config' | 'root' | 'i18n'>, kv: boolean) {
  const {
    root,
    config,
    i18n: { l },
  } = ctx
  const overlay = el('div', '', 'startup'),
    card = el('div', '', 'progress')
  overlay.setAttribute('role', 'status')
  const lines = (
    kv
      ? [l.connecting, l.loadingKeys]
      : [l.connecting, l.loadingTables, l.loadingColumns, l.loadingRows]
  ).map((text) => el('div', text))
  card.append(el('strong', l.loading + ' ' + (config.databaseId || config.dialect)), ...lines)
  overlay.append(card)
  root.append(overlay)
  return (step: number) => {
    for (const [i, line] of lines.entries())
      line.className = i < step ? 'done' : i === step ? 'current' : ''
  }
}
export function shell(ctx: Context, kv: boolean, consoleMode: boolean, reload: () => void) {
  const {
    state,
    root,
    side,
    main,
    i18n: { l },
    config,
  } = ctx
  const rail = el('div', '', 'rail'),
    split = el('div', '', 'split')
  rail.style.width = state.get('width') ?? ''
  function collapse(hide: boolean) {
    state.set('collapsed', String(hide))
    rail.hidden = split.hidden = hide
    restore.hidden = !hide
  }
  const restore = tool('panel', l.toggleSidebar, () => collapse(false))
  restore.classList.add('restore')
  collapse(state.get('collapsed') === 'true')
  split.onpointerdown = (e) => {
    split.setPointerCapture(e.pointerId)
    split.onpointermove = (ev) => {
      rail.style.width =
        Math.max(
          150,
          Math.min(root.clientWidth * 0.6, ev.clientX - root.getBoundingClientRect().left),
        ) + 'px'
      state.set('width', rail.style.width)
    }
    split.onlostpointercapture = () => {
      split.onpointermove = null
    }
  }
  const browse = tool(
    'table',
    kv ? (config.labels?.browse ?? l.keyBrowser) : l.browse,
    ctx.refresh,
    true,
  )
  const tabs = bar(browse)
  tabs.className = 'segments'
  if (
    config.features?.console !== false &&
    !config.features?.readOnly &&
    !config.features?.schemaReadOnly
  ) {
    const consoleTab = tool(
      'terminal',
      kv ? (config.labels?.console ?? l.keyConsole) : l.console,
      () => ctx.console(),
      true,
    )
    consoleTab.classList.toggle('active', consoleMode)
    consoleTab.disabled = consoleMode
    tabs.append(consoleTab)
  }
  browse.classList.toggle('active', !consoleMode)
  const host = (root.getRootNode() as ShadowRoot).host
  const expand = tool(host.matches(':fullscreen') ? 'shrink' : 'expand', l.fullscreen, () => {
    if (host.matches(':fullscreen')) return document.exitFullscreen()
    ctx.run(() => host.requestFullscreen())
  })
  host.addEventListener(
    'fullscreenchange',
    () =>
      expand
        .querySelector('svg')
        ?.replaceWith(icon(host.matches(':fullscreen') ? 'shrink' : 'expand')),
    { signal: ctx.signal },
  )
  const head = bar(
    tabs,
    el('span', '', 'grow'),
    tool('panel', l.toggleSidebar, () => collapse(true)),
    expand,
  )
  head.classList.add('rail-head')
  const settings = () => {
    const form = el('div')
    const options = (
      kv
        ? []
        : [
            ['countRows', l.countRows],
            ['diskUsage', l.diskUsage],
            ['compact', l.compact],
            ['flat', l.flat],
          ]
    ).map(([key, title]) => {
      const check = input(title)
      check.type = 'checkbox'
      check.checked = state.get(key) === 'true'
      const row = el('label', title)
      row.prepend(check)
      form.append(row)
      return { key, check }
    })
    dialog(
      ctx,
      l.settings,
      form,
      () => {
        for (const { key, check } of options) {
          if (key === 'diskUsage') setDiskUsage(state, check.checked)
          else state.set(key, String(check.checked))
        }
        if (!consoleMode) ctx.refresh()
      },
      l.save,
      settingsButton,
    )
  }
  const tools = () => {
    const list = el('div', '', 'stack')
    const summary = ctx.schemaSummary
    if (summary) {
      const open = button(l.openSchema, () =>
        ctx.run(async () => {
          open.disabled = true
          try {
            const text = await summary()
            if (text === undefined || !list.isConnected || ctx.signal.aborted) return
            const content = el('div')
            const copy = button(l.copySchema, () =>
              ctx.run(async () => {
                await navigator.clipboard.writeText(text)
                copy.textContent = l.copied
              }),
            )
            content.append(copy, el('pre', text))
            list.closest('dialog')?.close()
            dialog(ctx, l.openSchema, content, () => {}, l.close)
          } finally {
            open.disabled = false
          }
        }),
      )
      list.append(open)
      const sql = ctx.schemaSql
      if (sql) {
        const copy = button(l.schemaSql, () =>
          ctx.run(async () => {
            copy.disabled = true
            try {
              await sql(list)
            } finally {
              copy.disabled = false
            }
          }),
        )
        list.append(copy)
      }
    }
    list.append(
      button(l.reload, reload),
      button(l.reset, () =>
        dialog(
          ctx,
          l.reset,
          el('p', l.confirmReset),
          () => {
            state.clear()
            // Unlike a reload, this may show the host's stored catalog again.
            ctx.refresh()
          },
          l.reset,
        ),
      ),
    )
    dialog(ctx, l.tools, list, () => {}, l.close, toolsButton)
  }
  const shortcuts = () => {
    const list = el('div')
    list.append(
      bar(el('kbd', 'Esc'), el('span', l.escape)),
      bar(el('kbd', 'Ctrl / ⌘ + K'), el('span', l.search)),
    )
    if (consoleMode)
      list.append(bar(el('kbd', 'Ctrl / ⌘ + Enter'), el('span', ctx.config.labels?.run ?? 'Run')))
    dialog(ctx, l.shortcuts, list, () => {}, l.close)
  }
  root.onkeydown = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !root.querySelector('dialog')) {
      e.preventDefault()
      collapse(false)
      side.querySelector('input')?.focus()
    }
  }
  const foot = bar()
  const settingsButton = tool('settings', l.settings, settings, true)
  const toolsButton = tool('tools', l.tools, tools, true)
  if (!kv) foot.append(settingsButton)
  foot.append(toolsButton, el('span', '', 'grow'), tool('keys', l.shortcuts, shortcuts))
  foot.classList.add('rail-foot')
  rail.append(head, side, foot)
  const body = el('div', '', 'body')
  body.append(restore, rail, split, main)
  root.append(body)
}
