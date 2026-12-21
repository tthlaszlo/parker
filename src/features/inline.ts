import { bar, button, type Context, dialog, el, show } from '../core/ui'
import type { Field } from '../dialects/fields'
import { format, labels } from '../messages'
import { inlineLabels } from '../messages/inline'
import { Drafts } from './drafts'

export function inline(
  ctx: Context,
  view: HTMLElement,
  fields: Field[],
  displayed: unknown[][],
  source: { columns: string[]; data: unknown[][] },
  write: (row: number, values: Record<string, unknown>) => Promise<unknown>,
  refresh: () => Promise<void>,
  writable: (row: number, column: number) => boolean,
) {
  const { root, signal } = ctx
  const l = labels(ctx.config, inlineLabels)
  const drafts = new Drafts()
  const failed = new Set<number>()
  let saving = false
  let revision = 0
  const menu = el('div', '', 'cell-menu')
  menu.popover = 'auto'
  view.append(menu)
  const status = el('span', '', 'grow')
  status.setAttribute('role', 'status')
  const save = button(
    l.saveChanges,
    () => {
      if (saving || !drafts.rows.size) return
      saving = true
      paint()
      ctx.run(async () => {
        let saved = 0
        try {
          for (const [row, changes] of drafts.rows) {
            signal.throwIfAborted()
            try {
              const result = await write(row, Object.fromEntries(changes))
              if (
                result &&
                typeof result === 'object' &&
                'rowCount' in result &&
                result.rowCount !== undefined &&
                result.rowCount !== 1
              )
                throw Error(l.noRows)
            } catch {
              signal.throwIfAborted()
              failed.add(row)
              continue
            }
            signal.throwIfAborted()
            for (const [name, value] of changes) {
              displayed[row][fields.findIndex((f) => f.name === name)] = value
              source.data[row][source.columns.indexOf(name)] = value
            }
            drafts.rows.delete(row)
            failed.delete(row)
            saved++
          }
        } finally {
          saving = false
          if (!signal.aborted) paint()
        }
        if (saved) ctx.config.onEvent?.('saved', { count: saved })
        if (!drafts.rows.size) await refresh()
      })
    },
    'primary',
  )
  const controls = bar(
    status,
    button(l.discard, () => {
      drafts.rows.clear()
      failed.clear()
      paint()
    }),
    save,
  )
  controls.hidden = true
  view.before(controls)
  let guard: AbortController | undefined
  function guardNavigation(event: Event) {
    const target = event.target
    if (
      !(target instanceof Element) ||
      controls.contains(target) ||
      menu.contains(target) ||
      target.closest('dialog')
    )
      return
    if (
      !saving &&
      (event instanceof KeyboardEvent ? event.key !== 'Enter' : !target.closest('button'))
    )
      return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!saving) status.textContent = l.unsaved
  }
  function paint() {
    revision++
    controls.hidden = !drafts.rows.size
    controls.inert = saving
    status.textContent = failed.size
      ? format(l.failedRows, { rows: [...failed].map((i) => ctx.i18n.number(i + 1)).join(', ') })
      : format(l.changedRows, { rows: ctx.i18n.number(drafts.rows.size) })
    if (controls.hidden) {
      guard?.abort()
      guard = undefined
      delete root.dataset.dirty
    } else if (!guard) {
      root.dataset.dirty = 'true'
      guard = new AbortController()
      const options = { capture: true, signal: AbortSignal.any([signal, guard.signal]) }
      root.addEventListener('click', guardNavigation, options)
      root.addEventListener('keydown', guardNavigation, options)
      window.addEventListener(
        'beforeunload',
        (event) => {
          event.preventDefault()
          event.returnValue = true
        },
        options,
      )
    }
    view.dispatchEvent(new Event('scroll'))
  }
  function edit(row: number, column: number, anchor: HTMLElement) {
    if (saving) return
    const field = fields[column]
    const original = displayed[row][column]
    const changes = drafts.rows.get(row)
    const value = changes?.has(field.name) ? changes.get(field.name) : original
    const text = el('textarea')
    text.className = 'inline-editor'
    text.rows = 3
    text.setAttribute('aria-label', field.name)
    text.value = value === null ? '' : show(value)
    const content = el('div', '', 'stack')
    content.append(text)
    const nil = el('input')
    nil.type = 'checkbox'
    nil.checked = value === null && field.nullable
    text.oninput = () => {
      nil.checked = false
    }
    if (field.nullable) {
      const label = el('label', ctx.i18n.l.nullValue)
      label.prepend(nil)
      content.append(label)
    }
    dialog(
      ctx,
      field.name,
      content,
      () => {
        drafts.stage(row, field.name, original, nil.checked ? null : text.value)
        if (!drafts.rows.has(row)) failed.delete(row)
        paint()
      },
      l.stage,
      anchor,
    )
    text.onkeydown = (event) => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault()
        text.closest('dialog')?.querySelector<HTMLButtonElement>('.primary')?.click()
      }
    }
    text.focus()
    text.select()
  }
  function clipboard(
    row: number,
    column: number,
    anchor: HTMLElement,
    action: 'copy' | 'paste' | 'menu',
  ) {
    if (saving) return
    const name = fields[column].name
    const changes = drafts.rows.get(row)
    const value = changes?.has(name) ? changes.get(name) : displayed[row][column]
    function transfer(kind: 'copy' | 'paste') {
      menu.hidePopover()
      const current = ++revision
      ctx.run(async () => {
        if (saving || !view.isConnected || current !== revision) return
        let text: string
        try {
          if (kind === 'copy') {
            await navigator.clipboard.writeText(show(value))
            return
          }
          text = await navigator.clipboard.readText()
        } catch {
          if (view.isConnected && current === revision) throw Error(l.clipboardError)
          return
        }
        if (
          signal.aborted ||
          !view.isConnected ||
          current !== revision ||
          root.querySelector('dialog[open]')
        )
          return
        const rows = text
          .replace(/\r\n?/g, '\n')
          .replace(/\n$/, '')
          .split('\n')
          .map((line) => line.split('\t'))
        if (
          rows.some(
            (cells, i) =>
              cells.length !== rows[0].length ||
              cells.some((_, j) => !writable(row + i, column + j)),
          )
        )
          throw Error(l.invalidRange)
        rows.forEach((cells, i) => {
          const index = row + i
          cells.forEach((cell, j) => {
            drafts.stage(index, fields[column + j].name, displayed[index][column + j], cell)
          })
          if (!drafts.rows.has(index)) failed.delete(index)
        })
        paint()
      })
    }
    if (action !== 'menu') {
      transfer(action)
      return
    }
    const copy = button(l.copyCell, () => transfer('copy'))
    const paste = button(l.pasteCell, () => transfer('paste'))
    paste.disabled = !writable(row, column)
    menu.replaceChildren(copy, paste)
    menu.showPopover()
    const rect = anchor.getBoundingClientRect()
    menu.style.left = Math.max(0, Math.min(rect.left, innerWidth - menu.offsetWidth)) + 'px'
    menu.style.top = Math.max(0, Math.min(rect.bottom, innerHeight - menu.offsetHeight)) + 'px'
    copy.focus()
  }
  return { edit, drafts, clipboard }
}
