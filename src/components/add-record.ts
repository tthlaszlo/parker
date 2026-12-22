import { icon, tool } from '../core/icons'
import { button, type Context, el, select, show } from '../core/ui'
import { fieldFromColumn } from '../dialects/fields'
import { format, labels } from '../messages'
import { inlineLabels } from '../messages/inline'
import { sqlLabels } from '../messages/sql'
import { affectedRows } from '../transport'
import css from './add-record.css?inline'
import { fieldEditor } from './field-editor'
import editorCss from './field-editor.css?inline'

export function recordDialog(
  ctx: Context,
  table: string,
  metadata: unknown[][],
  initial: ReadonlyMap<string, unknown>,
  editing: boolean,
  write: (values: Record<string, string | null>) => Promise<unknown>,
  refresh: () => Promise<void>,
) {
  if (ctx.signal.aborted) return
  const l = labels(ctx.config, sqlLabels)
  const dialog = el('dialog', '', 'add-record')
  const title = editing ? l.editRecord : l.addRecord
  const lifetime = new AbortController()
  const signal = AbortSignal.any([ctx.signal, lifetime.signal])
  dialog.setAttribute('aria-label', title)
  const heading = el('header')
  const target = el('span', table, 'mono')
  target.prepend(icon('table'))
  heading.append(el('h3', title), target)
  const fields = el('fieldset')
  const body = el('div', '', 'record-body')
  body.append(fields)
  const error = el('div', '', 'record-error')
  error.setAttribute('role', 'alert')
  const cancel = button(l.cancel, () => dialog.close())
  const save = tool('save', l.save, submit, true)
  save.classList.add('primary')
  save.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter')
  const footer = el('footer')
  footer.append(el('kbd', 'Ctrl / ⌘ + Enter'), cancel, save)
  const entries = metadata.map(fieldFromColumn).map((field, index) => {
    const { name, primary, automatic, type, nullable, fallback } = field
    const value = !editing && (primary || automatic) ? undefined : initial.get(name)
    const row = el('div', '', 'record-field')
    const label = el('label', name, 'mono')
    if (primary) {
      const key = el('span')
      key.title = l.primaryKey
      key.append(icon('key'), el('span', l.primaryKey, 'sr'))
      label.prepend(key)
    }
    const detail = el(
      'small',
      [type, nullable ? l.nullable : '', automatic ? l.automatic : ''].filter(Boolean).join(' · '),
    )
    detail.id = `record-type-${index}`
    label.append(detail)
    const mode = select(['Skip', 'Value', 'NULL'], format(l.fieldMode, { field: name }), [
      l.skip,
      l.value,
      l.nullValue,
    ])
    mode.value = editing || value === undefined ? 'Skip' : value === null ? 'NULL' : 'Value'
    const editor = fieldEditor(field, value, l, ctx.config, signal, () => {
      mode.value = 'Value'
      update()
      updateSave()
    })
    const { control, root } = editor
    control.id = `record-value-${index}`
    control.setAttribute('aria-describedby', detail.id)
    label.htmlFor = control.id
    mode.disabled = automatic
    function update() {
      const disabled = automatic || mode.value === 'NULL'
      root.inert = disabled
      control.disabled = disabled
      if (control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement)
        control.placeholder = automatic
          ? l.automatic
          : mode.value === 'NULL'
            ? l.nullValue
            : mode.value === 'Skip' && fallback != null
              ? `${l.defaultValue} · ${show(fallback)}`
              : l.value
      row.dataset.mode = mode.value
    }
    mode.onchange = () => {
      update()
      updateSave()
      if (mode.value === 'Value') control.focus()
    }
    row.append(label, root, mode)
    fields.append(row)
    update()
    return { name, mode, ...editor }
  })
  function updateSave() {
    error.textContent = ''
    save.disabled = entries.every(({ mode }) => mode.value === 'Skip')
  }
  updateSave()
  function submit() {
    if (save.disabled || !dialog.open) return
    const values: Record<string, string | null> = Object.create(null)
    for (const { mode, name, read, control } of entries) {
      if (mode.value === 'Skip') continue
      try {
        values[name] = mode.value === 'NULL' ? null : read()
      } catch {
        error.textContent = format(l.invalidField, { field: name })
        control.focus()
        return
      }
    }
    save.disabled = cancel.disabled = fields.disabled = true
    dialog.setAttribute('aria-busy', 'true')
    error.textContent = ''
    ctx.run(async () => {
      try {
        const result = await write(values)
        if (editing && affectedRows(result) === 0)
          throw Error(labels(ctx.config, inlineLabels).noRowChanged)
      } catch (reason) {
        if (ctx.signal.aborted) return
        save.disabled = cancel.disabled = fields.disabled = false
        dialog.removeAttribute('aria-busy')
        error.textContent = reason instanceof Error ? reason.message : l.requestFailed
        ctx.config.onError?.(reason instanceof Error ? reason : new Error(l.requestFailed), {
          operation: 'studio',
        })
        return
      }
      if (ctx.signal.aborted) return
      dialog.close()
      ctx.config.onEvent?.('saved', { count: 1 })
      await refresh()
    })
  }
  dialog.onkeydown = (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      if (!event.repeat) save.click()
    }
  }
  dialog.oncancel = (event) => {
    if (fields.disabled) event.preventDefault()
  }
  const remove = () => dialog.remove()
  ctx.signal.addEventListener('abort', remove, { once: true })
  dialog.onclose = () => {
    lifetime.abort()
    ctx.signal.removeEventListener('abort', remove)
    remove()
  }
  dialog.append(el('style', css + editorCss), heading, body, error, footer)
  ctx.root.append(dialog)
  dialog.showModal()
  entries.find(({ control }) => !control.disabled)?.control.focus()
}
