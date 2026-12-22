import { button, el, input, show } from '../core/ui'
import { arrayParameter, type Field } from '../dialects/fields'
import { format, type labels } from '../messages'
import type { sqlLabels } from '../messages/sql'
import type { Config } from '../types'
import { referencePicker } from './reference'

export type EditorLabels = ReturnType<typeof labels<typeof sqlLabels>>

// Preserve numeric tokens and duplicate object keys when indenting JSON.
export function prettyJson(source: string) {
  JSON.parse(source)
  let depth = 0
  let output = ''
  const line = () => '\n' + '  '.repeat(Math.min(depth, 64))
  for (const [token] of source.matchAll(/"(?:[^"\\]|\\.)*"|[^\s",:{}[\]]+|[,:{}[\]]/g)) {
    if (token === '{' || token === '[') {
      depth++
      output += token + line()
    } else if (token === '}' || token === ']') {
      depth--
      output += line() + token
    } else if (token === ',') output += ',' + line()
    else output += token === ':' ? ': ' : token
  }
  return output
}

// Read back a literal written by arrayParameter. Other array syntax returns undefined.
export function arrayItems(literal: string) {
  const items = Array.from(literal.matchAll(/"((?:\\[\s\S]|[^"\\])*)"|NULL/g), ([, item]) =>
    item === undefined ? null : item.replace(/\\([\s\S])/g, '$1'),
  )
  return arrayParameter(items) === literal ? items : undefined
}

export function fieldEditor(
  field: Field,
  value: unknown,
  l: EditorLabels,
  config: Config,
  signal: AbortSignal,
  changed: () => void,
  // Keep line breaks in types without a dedicated control.
  multiline = false,
) {
  const { name, type, choices, reference } = field
  const root = el('div', '', 'field-editor')
  const initial = value == null ? '' : value instanceof Date ? value.toISOString() : show(value)
  const box = input(name, initial)
  let control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement = box
  const invalid = () => {
    throw Error(format(l.invalidField, { field: name }))
  }
  let read = () => box.value
  if (reference) {
    root.append(referencePicker(config, signal, l, reference, box))
  } else if (choices) {
    const menu = el('select')
    menu.add(new Option(l.chooseValue, ''))
    menu.options[0].disabled = true
    for (const [index, choice] of choices.entries())
      menu.add(new Option(choice || '""', String(index + 1)))
    menu.selectedIndex = value == null ? 0 : Math.max(0, choices.indexOf(initial) + 1)
    control = menu
    read = () => choices[menu.selectedIndex - 1] ?? invalid()
  } else if (
    (type === 'boolean' || type === 'bool') &&
    // A tinyint(1) can hold other numbers, which a switch would misreport.
    (value == null || /^(true|false|t|f|1|0)$/i.test(initial))
  ) {
    box.type = 'checkbox'
    box.setAttribute('role', 'switch')
    box.checked = /^(true|t|1)$/i.test(initial)
    read = () => (box.checked ? '1' : '0')
  } else if (type === 'uuid') {
    root.append(
      button(l.generateUuid, () => {
        box.value = crypto.randomUUID()
        changed()
      }),
    )
    read = () =>
      /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(box.value) ? box.value : invalid()
  } else if (
    type === 'date' ||
    /^(datetime|timestamp|timestamp without time zone|timestamp with time zone|timestamptz)$/.test(
      type,
    )
  ) {
    const utc = /with time zone|timestamptz/.test(type)
    const raw =
      utc && initial && !/\.\d{4}/.test(initial) && Number.isFinite(Date.parse(initial))
        ? new Date(initial).toISOString().slice(0, -1)
        : initial.replace(' ', 'T')
    box.type = type === 'date' ? 'date' : 'datetime-local'
    box.step = 'any'
    box.value = raw
    if (initial && (!box.value || /\.\d{4}/.test(initial))) {
      box.type = 'text'
      box.value = initial
    } else if (utc) root.append(el('small', 'UTC'))
    read = () => (box.value ? box.value + (utc && box.type !== 'text' ? 'Z' : '') : invalid())
  } else if (
    /^(tinyint|smallint|mediumint|int|integer|bigint|int2|int4|int8|decimal|numeric|real|float|double|double precision)$/.test(
      type,
    )
  ) {
    const integer = type.includes('int')
    box.inputMode = integer ? 'numeric' : 'decimal'
    const valid = integer ? /^[+-]?\d+$/ : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
    read = () => (valid.test(box.value.trim()) ? box.value.trim() : invalid())
  } else if (
    (type === 'array' || type.endsWith('[]')) &&
    (value == null ||
      (Array.isArray(value) && !value.some((item) => typeof item === 'object' && item !== null)))
  ) {
    const list = el('div', '', 'array-items')
    const add = button(l.addItem, () => {
      append('')
      changed()
    })
    function append(item: unknown) {
      const row = el('div')
      const entry = input(name, item == null ? '' : String(item))
      entry.oninput = changed
      entry.disabled = item === null
      if (item === null) entry.placeholder = l.nullValue
      row.append(
        entry,
        button(l.remove, () => {
          row.remove()
          changed()
        }),
      )
      list.append(row)
      if (list.isConnected) entry.focus()
    }
    if (Array.isArray(value)) value.forEach(append)
    root.append(list, add)
    add.setAttribute('aria-label', format(l.addFieldItem, { field: name }))
    return {
      root,
      control: add,
      read: () =>
        arrayParameter(
          Array.from(list.querySelectorAll('input'), (item) => (item.disabled ? null : item.value)),
        ),
    }
  } else if (multiline || /^(tinytext|text|mediumtext|longtext|jsonb?)$/.test(type)) {
    const area = el('textarea')
    area.rows = 3
    area.value = initial
    control = area
    read = () => area.value
    if (type.startsWith('json')) {
      area.rows = 5
      area.className = 'mono'
      area.spellcheck = false
      const indent = () => {
        try {
          area.value = prettyJson(area.value)
          area.setCustomValidity('')
        } catch {
          area.setCustomValidity(l.invalidJson)
        }
      }
      if (initial) indent()
      root.append(
        button(l.formatJson, () => {
          indent()
          if (!area.reportValidity()) area.focus()
        }),
      )
      read = () => {
        try {
          JSON.parse(area.value)
        } catch {
          return invalid()
        }
        return area.value
      }
    }
  }
  control.setAttribute('aria-label', name)
  control.oninput = () => {
    control.setCustomValidity('')
    changed()
  }
  root.prepend(control)
  return { root, control, read }
}
