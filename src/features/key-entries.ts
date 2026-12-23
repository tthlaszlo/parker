import type { grid } from '../components/grid'
import { bar, button, type Context, dialog, el, input } from '../core/ui'
import { format, labels } from '../messages'
import { keyLabels } from '../messages/keys'
import * as scripts from './key-scripts'

export type Collection = 'hash' | 'list' | 'set' | 'zset' | 'stream'
type Part = { label: string; text: string; editable?: boolean; line?: boolean }
export type Entry = {
  /** Grid cells, one per column. */
  cells: string[]
  parts: Part[]
  /** Identifies the entry in the delete confirmation. */
  name: string[]
  /** The command that saves new part texts. Absent when the entry cannot be edited. */
  update?: (next: string[]) => string[]
  remove?: () => string[]
  note?: string
}

const isText = (value: unknown): value is string | number =>
  typeof value === 'string' || typeof value === 'number'
const texts = (value: unknown) =>
  Array.isArray(value) && value.every(isText) ? value.map(String) : undefined

/** Reads the flat replies of RESP2 and the nested pairs of RESP3. */
function pairs(value: unknown): [string, string][] | undefined {
  if (!Array.isArray(value)) return
  const flat = texts(Array.isArray(value[0]) ? value.flat() : value)
  if (!flat || flat.length % 2) return
  return Array.from({ length: flat.length / 2 }, (_, i) => [flat[i * 2], flat[i * 2 + 1]])
}

// Bytes that are not UTF-8 reach the browser as U+FFFD and cannot be written back.
const lossy = (...values: string[]) => values.some((value) => value.includes('\ufffd'))
/** A textarea turns every line break into LF. */
const lines = (value: string) => value.replace(/\r\n?/g, '\n')
const editable = (value: string) =>
  !value.includes('\r') || lines(value).replace(/\n/g, '\r\n') === value
/** The text to write for a box, keeping the line breaks of the original. */
function typed(box: string, original: string) {
  if (box === lines(original)) return original
  return original.includes('\r\n') ? box.replace(/\n/g, '\r\n') : box
}

type Read = {
  key: string
  /** Index of the first list element of the batch. */
  position: number
  /** Length of the list, read before its elements. */
  length: number
}

/** Returns undefined for a reply with an unexpected shape. */
export function parse(
  { config }: Context,
  kind: Collection,
  reply: unknown,
  { key, position, length }: Read,
): Entry[] | undefined {
  const l = labels(config, keyLabels)
  function entry(
    cells: string[],
    parts: Part[],
    name: string[],
    update: (next: string[]) => string[],
    remove: () => string[],
    compared: string[] = [],
  ): Entry {
    if (lossy(...compared, ...parts.map((part) => part.text)))
      return { cells, parts, name, note: l.lossyEntry }
    const kept = parts.every((part) => !part.editable || editable(part.text))
    return {
      cells,
      parts,
      name,
      remove,
      ...(kept ? { update } : { note: l.lineBreaks }),
    }
  }
  if (kind === 'hash') {
    const found = pairs((reply as unknown[])?.[1])
    // SCAN may return an entry twice.
    return (
      found &&
      [...new Map(found)].map(([field, value]) =>
        entry(
          [field, value],
          [
            { label: l.field, text: field },
            { label: l.value, text: value, editable: true },
          ],
          [`${l.field}: ${field}`],
          ([, next]) => script(scripts.hashSet, key, field, value, next),
          () => script(scripts.hashDelete, key, field, value),
        ),
      )
    )
  }
  if (kind === 'set') {
    const found = texts((reply as unknown[])?.[1])
    return (
      found &&
      [...new Set(found)].map((member) =>
        entry(
          [member],
          [{ label: l.member, text: member, editable: true }],
          [`${l.member}: ${member}`],
          ([next]) => script(scripts.setReplace, key, member, next),
          () => ['SREM', key, member],
        ),
      )
    )
  }
  if (kind === 'zset')
    return pairs(reply)?.map(([member, score]) =>
      entry(
        [member, score],
        [
          { label: l.member, text: member, editable: true },
          { label: l.score, text: score, editable: true, line: true },
        ],
        [`${l.member}: ${member}`, `${l.score}: ${score}`],
        ([next, nextScore]) => script(scripts.zsetSet, key, member, score, next, nextScore),
        () => script(scripts.zsetDelete, key, member, score),
      ),
    )
  if (kind === 'list') {
    // The batch is read with one extra element on each side, for comparing neighbors.
    const found = texts(reply)
    const before = position ? 1 : 0
    return found?.slice(before, before + 100).map((value, i) => {
      const index = String(position + i)
      const read = [
        index,
        String(length),
        value,
        found[before + i - 1] ?? '',
        found[before + i + 1] ?? '',
      ]
      return entry(
        [index, value],
        [
          { label: l.entryIndex, text: index, line: true },
          { label: l.value, text: value, editable: true },
        ],
        [`${l.entryIndex}: ${index}`, `${l.value}: ${value}`],
        ([, next]) => script(scripts.listSet, key, ...read, next),
        () => {
          const marker = crypto.getRandomValues(new Uint32Array(4)).join('-')
          return script(scripts.listDelete, key, ...read, 'parker:deleted:' + marker)
        },
        read,
      )
    })
  }
  if (!Array.isArray(reply)) return
  const found = reply.map((item): Entry | undefined => {
    const id = item?.[0],
      fields = pairs(item?.[1])
    if (!isText(id) || !fields) return undefined
    return {
      cells: [String(id), fields.map(([field, value]) => `${field}: ${value}`).join(' · ')],
      parts: [
        { label: l.entryId, text: String(id), line: true },
        ...fields.map(([label, text]) => ({ label, text })),
      ],
      name: [`${l.entryId}: ${id}`],
      remove: () => ['XDEL', key, String(id)],
    }
  })
  return found.every((item) => item !== undefined) ? found : undefined
}

const script = (source: string, key: string, ...args: string[]) => [
  'EVAL',
  source,
  '1',
  key,
  ...args,
]

/** Sends a change, and explains a failed script. */
async function request({ send, config }: Context, args: string[]): Promise<unknown> {
  try {
    return await send({ type: 'command', args })
  } catch (error) {
    if (args[0] !== 'EVAL') throw error
    const message = error instanceof Error ? error.message : String(error)
    throw Error(format(labels(config, keyLabels).scriptFailed, { error: message }))
  }
}

/** Adds an entry to a key that still exists, without replacing one that is there. */
export function addEntry(
  ctx: Context,
  { key, kind, reload }: { key: string; kind: Collection; reload: () => Promise<void> },
  draft: string[] = [],
  problem = '',
) {
  const l = labels(ctx.config, keyLabels)
  const names = {
    list: [l.value],
    hash: [l.field, l.value],
    set: [l.member],
    zset: [l.score, l.member],
    stream: [l.field, l.value],
  }[kind]
  const form = el('div')
  const boxes = names.map((name, i) => input(name, draft[i]))
  form.append(...boxes)
  if (problem) {
    const alert = el('p', problem)
    alert.setAttribute('role', 'alert')
    form.append(alert)
  }
  dialog(ctx, format(l.entryTitle, { type: l[kind] }), form, async () => {
    const values = boxes.map((box) => box.value)
    const [first, second] = values
    const args = {
      list: ['RPUSHX', key, first],
      hash: script(scripts.hashAdd, key, first, second),
      set: script(scripts.setAdd, key, first),
      zset: script(scripts.zsetAdd, key, second, first),
      stream: ['XADD', key, 'NOMKSTREAM', '*', first, second],
    }[kind]
    try {
      const reply = await request(ctx, args)
      // RPUSHX replies with 0 and XADD with null when there is no key.
      if (kind === 'list' || kind === 'stream') {
        if (reply == null || reply === 0 || reply === '0') throw Error(l.keyGone)
      } else if (reply === 'missing') throw Error(l.keyGone)
      else if (reply === 'exists') throw Error(kind === 'hash' ? l.fieldExists : l.memberExists)
      else if (reply === 'score') throw Error(l.invalidScore)
      else if (reply !== 'ok') throw Error(format(l.scriptFailed, { error: String(reply) }))
    } catch (error) {
      // The dialog closes before the request, so offer the draft again.
      const message = error instanceof Error ? error.message : String(error)
      addEntry(ctx, { key, kind, reload }, values, message)
      await reload()
      ctx.fail(error)
      return
    }
    await reload()
  })
}

type View = {
  key: string
  kind: Collection
  entries: Entry[]
  draw: typeof grid
  /** Reads the current batch again, returning to the grid cell `at`. */
  reload: (at: string) => Promise<void>
  /** Called instead of reload after a deletion, which removes a key with its last entry. */
  removed: (at: string) => Promise<void>
  /** Returns focus to a cell of this key if it was lost. */
  focus: (at: string) => void
}

export function entryView(
  ctx: Context,
  { key, kind, entries, draw, reload, removed, focus }: View,
): HTMLElement[] {
  const { config, run } = ctx
  const l = labels(config, keyLabels)
  const writable = !config.features?.readOnly
  if (!entries.length) return [el('p', l.noBatchEntries)]

  async function write(args: string[]) {
    const reply = await request(ctx, args)
    if (args[0] !== 'EVAL') {
      if (!Number(reply)) throw Error(l.entryGone)
    } else if (reply === 'missing') throw Error(l.entryGone)
    else if (reply === 'changed') throw Error(l.entryChanged)
    else if (reply === 'exists') throw Error(l.memberExists)
    else if (reply !== 'ok') throw Error(format(l.scriptFailed, { error: String(reply) }))
  }

  function confirmRemove(entry: Entry, remove: () => string[], at: string) {
    const content = el('div')
    content.append(el('p', key), ...entry.name.map((line) => el('p', line)))
    dialog(
      ctx,
      l.deleteEntry,
      content,
      async () => {
        try {
          await write(remove())
        } catch (error) {
          await reload(at)
          // Thrown errors would take the loading indicator of a key selected meanwhile.
          ctx.fail(error)
          return
        }
        await removed(at)
      },
      l.delete,
    )
  }

  function open(
    entry: Entry,
    at: string,
    draft = entry.parts.map((part) => part.text),
    problem = '',
  ) {
    // The browser cannot return focus to a cell that was read again while the dialog was open.
    const show = (title: string, action: () => void | Promise<void>, submit?: string) => {
      dialog(ctx, title, form, action, submit)
      form.closest('dialog')?.addEventListener('close', () => focus(at))
    }
    const { update, remove, parts, note } = entry
    const edit = writable && !!update
    const form = el('div', '', 'stack')
    form.append(el('p', key))
    const boxes = parts.map((part, i) => {
      const box = part.line ? input(part.label) : el('textarea')
      box.setAttribute('aria-label', part.label)
      box.value = draft[i]
      box.readOnly = !(edit && part.editable)
      form.append(el('strong', part.label), box)
      return box
    })
    if (writable && note) form.append(el('p', note))
    if (problem) {
      const alert = el('p', problem)
      alert.setAttribute('role', 'alert')
      form.append(alert)
    }
    if (writable && remove)
      form.append(
        bar(
          button(l.delete, () => {
            form.closest('dialog')?.close()
            confirmRemove(entry, remove, at)
          }),
        ),
      )
    const title = format(edit ? l.editEntry : l.viewEntry, { type: l[kind] })
    if (!edit || !update) return show(title, () => {}, ctx.i18n.l.close)
    show(title, async () => {
      const next = parts.map((part, i) =>
        part.editable ? typed(boxes[i].value, part.text) : part.text,
      )
      if (next.every((text, i) => text === parts[i].text)) return
      try {
        await write(update(next))
      } catch (error) {
        // The dialog closes before the request, so offer the draft again.
        open(entry, at, next, error instanceof Error ? error.message : String(error))
        await reload(at)
        ctx.fail(error)
        return
      }
      await reload(at)
    })
  }

  const columns = {
    hash: [l.field, l.value],
    list: [l.entryIndex, l.value],
    set: [l.member],
    zset: [l.member, l.score],
    stream: [l.entryId, l.entryFields],
  }[kind]
  const widths = {
    hash: [220, 420],
    list: [140, 500],
    set: [500],
    zset: [420, 220],
    stream: [220, 500],
  }[kind]
  return [
    el('p', l.entryHint),
    draw(
      ctx.i18n,
      columns,
      entries.map((entry) => entry.cells),
      {
        widths,
        editable: (i, j) => writable && !!entries[i].update && !!entries[i].parts[j]?.editable,
        edit: (i, j) => open(entries[i], `${i}:${j}`),
        clipboard: (i, j, _cell, action) => {
          if (action === 'menu') open(entries[i], `${i}:${j}`)
          if (action === 'copy') run(() => navigator.clipboard.writeText(entries[i].cells[j]))
        },
      },
    ),
  ]
}
