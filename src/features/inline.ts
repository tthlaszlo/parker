import { arrayItems, fieldEditor } from '../components/field-editor'
import css from '../components/field-editor.css?inline'
import { bar, button, type Context, dialog, el, show } from '../core/ui'
import type { Field } from '../dialects/fields'
import { format, labels } from '../messages'
import { inlineLabels } from '../messages/inline'
import { sqlLabels } from '../messages/sql'
import { affectedRows } from '../transport'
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
  const editorLabels = labels(ctx.config, sqlLabels)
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
              if ((affectedRows(result) ?? 1) !== 1) throw Error(l.noRows)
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
      target.closest('dialog, .cell-tools') ||
      // Enter on a cell opens its editor, also while other drafts are pending.
      (!saving && view.contains(target) && target.matches('[role="gridcell"]'))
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
    const lifetime = new AbortController()
    const active = AbortSignal.any([signal, lifetime.signal])
    const nil = el('input')
    nil.type = 'checkbox'
    nil.checked = value === null && field.nullable
    const create = (initial: unknown) =>
      fieldEditor(
        field,
        initial,
        editorLabels,
        ctx.config,
        active,
        () => {
          nil.checked = false
          validate()
        },
        true,
      )
    // Controls normalize values, so compare against the original as the control reads it.
    let baseline: string | undefined
    if (original !== null) {
      try {
        baseline = create(original).read()
      } catch {
        // The original does not fit its control, so any valid value is a change.
      }
    }
    const array = field.type === 'array' || field.type.endsWith('[]')
    const editor = create(array && typeof value === 'string' ? (arrayItems(value) ?? value) : value)
    const { control } = editor
    const read = () => (nil.checked ? null : editor.read())
    let save: HTMLButtonElement | null | undefined
    let opened: string | null | undefined
    function validate() {
      let message = ''
      let next: string | null | undefined
      try {
        next = read()
      } catch {
        message = format(editorLabels.invalidField, { field: field.name })
      }
      control.setCustomValidity(message)
      // Keep invalid input submittable so the browser can explain the problem.
      if (save) save.disabled = !message && next === opened
      return next
    }
    const content = el('form', '', 'stack inline-editor')
    content.onsubmit = (event) => event.preventDefault()
    content.append(el('style', css), editor.root)
    if (field.nullable) {
      const label = el('label', ctx.i18n.l.nullValue)
      label.prepend(nil)
      content.append(label)
      nil.onchange = () => {
        // A partly typed date would otherwise block staging NULL.
        if (nil.checked && control.validity.badInput) control.value = ''
        validate()
      }
    }
    opened = validate()
    dialog(
      ctx,
      field.name,
      content,
      () => {
        const next = read()
        drafts.stage(
          row,
          field.name,
          original,
          next !== null && next === baseline ? show(original) : next,
        )
        if (!drafts.rows.has(row)) failed.delete(row)
        paint()
      },
      l.stage,
      anchor,
    )
    const popup = content.closest('dialog')
    popup?.addEventListener('close', () => {
      lifetime.abort()
      // A repaint may have replaced the cell, so keyboard navigation returns to its new copy.
      view
        .querySelector<HTMLElement>(`[data-at="${row}:${column}"]`)
        ?.focus({ preventScroll: true })
    })
    save = popup?.querySelector<HTMLButtonElement>('.primary')
    if (save) save.disabled = true
    content.onkeydown = (event) => {
      const target = event.target
      if (
        event.key !== 'Enter' ||
        event.shiftKey ||
        event.isComposing ||
        !(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)
      )
        return
      event.preventDefault()
      if (!target.closest('.ref-picker')) save?.click()
    }
    control.focus()
    if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement)
      control.select()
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
            anchor.animate(
              {
                backgroundColor: [
                  'color-mix(in srgb, var(--accent) 30%, var(--bg))',
                  'transparent',
                ],
              },
              700,
            )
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
