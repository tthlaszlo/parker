import {
  bar,
  button,
  type Context,
  dialog,
  el,
  explorer,
  input,
  loading,
  refocus,
  show,
} from '../core/ui'
import { format, labels } from '../messages'
import { keyLabels } from '../messages/keys'
import { type Collection, entryView, parse } from './key-entries'
export const commands = {
  string: ['GET'],
  list: ['LRANGE', '0', '99'],
  hash: ['HSCAN', '0', 'COUNT', '100'],
  set: ['SSCAN', '0', 'COUNT', '100'],
  zset: ['ZRANGE', '0', '99', 'WITHSCORES'],
  stream: ['XRANGE', '-', '+', 'COUNT', '100'],
}
export async function mount(ctx: Context) {
  const { main, side, send, run, state, config } = ctx
  const l = labels(config, keyLabels)
  const { count } = ctx.i18n
  const cmd = (...args: string[]) => send({ type: 'command', args })
  const writable = !config.features?.readOnly
  const pattern = input(l.pattern, state.get('pattern') ?? '*')
  let cursor = '0',
    keys: string[] = []
  async function scan() {
    const [next, batch] = await cmd('SCAN', cursor, 'MATCH', pattern.value, 'COUNT', '100')
    cursor = String(next)
    keys = [...new Set<string>(keys.concat(batch))]
    draw()
  }
  let prefix = ''
  const separator = config.keySeparator ?? ':'
  function draw() {
    const here = keys.filter((k) => k.startsWith(prefix))
    const folders = new Set<string>()
    const leaves = here.filter((k) => {
      const pos = separator ? k.indexOf(separator, prefix.length) : -1
      if (pos === -1 || pos + separator.length === k.length) return true
      folders.add(k.slice(0, pos + separator.length))
      return false
    })
    const nav = [...folders].reverse().map((folder) =>
      button(
        '▸ ' + folder,
        () => {
          prefix = folder
          draw()
        },
        '',
        format(l.openPrefix, { prefix: folder }),
      ),
    )
    if (prefix)
      nav.unshift(
        button(l.allKeys, () => {
          prefix = ''
          draw()
        }),
      )
    explorer(
      ctx,
      count('keys', here.length),
      l.searchKeys,
      leaves,
      state.get('key') ?? '',
      (name) => {
        state.set('key', name)
        run(() => open(name))
      },
      nav,
    )
    side.prepend(
      bar(
        pattern,
        button(l.scan, () => {
          state.set('pattern', pattern.value)
          state.delete('key')
          ctx.refresh()
        }),
      ),
    )
    if (cursor !== '0') side.append(button(l.loadMore, () => run(scan)))
    if (writable)
      side.append(
        button(l.newString, () => {
          const name = input(l.key),
            value = input(l.value),
            form = bar(name, value)
          dialog(ctx, l.createString, form, async () => {
            if (!(await cmd('SET', name.value, value.value, 'NX'))) throw Error(l.keyExists)
            state.set('key', name.value)
            ctx.refresh()
          })
        }),
      )
  }
  // The batch on screen, which a write reads again unless another key was selected meanwhile.
  let shown: { key: string; position: string; kind?: string; entries?: number } = {
    key: '',
    position: '0',
  }
  const grid = () => main.querySelector<HTMLElement>('[role="grid"]')
  const cell = (at: string) => grid()?.querySelector<HTMLElement>(`[data-at="${at}"]`) ?? null
  /** Reads the batch again, keeping the scroll position and the grid cell `at`. */
  async function update(key: string, at?: string) {
    if (shown.key !== key || ctx.signal.aborted) return
    const { position } = shown
    const view = grid()
    const scroll = view && ([view.scrollLeft, view.scrollTop] as const)
    // Focus that has moved to another control of this view stays lost with it.
    const moved = main.querySelector(':focus') && !view?.querySelector(':focus')
    await open(key, position)
    const { kind, entries } = shown
    if (shown.key !== key) return
    if (entries === 0 && position !== '0') {
      // Index ranges can run out after a deletion. An empty SCAN batch is ordinary.
      if (kind === 'list' || kind === 'zset') {
        const previous = String(Math.max(0, Number(position) - 100))
        await open(key, previous)
        if (shown.key === key && shown.entries === 0 && previous !== '0') await open(key)
      } else if (kind === 'stream') await open(key)
      if (kind !== 'set' && kind !== 'hash') return
    }
    const next = grid()
    if (!next || !scroll) return
    next.scrollTo(...scroll)
    // Renders the rows at this position before one of them takes focus.
    next.dispatchEvent(new Event('scroll'))
    if (!at || moved) return
    const [row, column] = at.split(':').map(Number)
    // The last row moves up when it is deleted.
    const last = Number(next.getAttribute('aria-rowcount')) - 2
    refocus(() => cell(`${Math.min(row, last)}:${column}`))
  }
  async function open(key: string, position = '0') {
    shown = { key, position }
    function editString(draft: string, problem = '') {
      const form = el('div', '', 'stack')
      const box = el('textarea')
      box.setAttribute('aria-label', l.value)
      box.value = draft
      form.append(box)
      if (problem) {
        const note = el('p', problem)
        note.setAttribute('role', 'alert')
        form.append(note)
      }
      dialog(ctx, l.editString, form, async () => {
        try {
          // SET with XX replies with null when the key has expired.
          if (!(await cmd('SET', key, box.value, 'XX', 'KEEPTTL'))) throw Error(l.keyGone)
        } catch (error) {
          // The dialog closes before the request, so offer the text again.
          editString(box.value, error instanceof Error ? error.message : String(error))
          // A thrown error would take the loading indicator of a key selected meanwhile.
          ctx.fail(error)
          return
        }
        await update(key)
      })
    }
    const pending = loading(ctx.i18n)
    main.replaceChildren(pending)
    async function read() {
      const type = String(await cmd('TYPE', key))
      if (!Object.hasOwn(commands, type)) return { type }
      const kind = type as keyof typeof commands
      const spec = commands[kind]
      const args = spec.slice(1)
      if (kind === 'hash' || kind === 'set') args[0] = position
      if (kind === 'zset') {
        args[0] = position
        args[1] = String(Number(position) + 99)
      }
      // One element more on each side, for comparing neighbors before a change.
      if (kind === 'list') {
        args[0] = String(Math.max(0, Number(position) - 1))
        args[1] = String(Number(position) + 100)
      }
      if (kind === 'stream' && position !== '0') args[0] = '(' + position
      // The length goes first, so that a change in between leads to a conflict, not a write.
      const length = kind === 'list' && writable ? Number(await cmd('LLEN', key)) : 0
      const [ttl, value, view] = await Promise.all([
        cmd('TTL', key),
        cmd(spec[0], key, ...args),
        kind === 'string' ? undefined : import('../components/grid'),
      ])
      return { type, kind, ttl, value, length, draw: view?.grid }
    }
    let result: Awaited<ReturnType<typeof read>>
    try {
      result = await read()
    } catch (error) {
      // Another view replaced this one, and its loading indicator must stay.
      if (!main.contains(pending)) return
      throw error
    }
    if (!main.contains(pending)) return
    const { type, kind, ttl, value, length = 0, draw } = result
    if (!kind) {
      main.replaceChildren(el('p', format(l.unavailableKey, { type })))
      return
    }
    const tools = bar(
      el('strong', key),
      el('span', l[kind]),
      el('span', ttl === -1 ? l.noExpiry : count('expiry', Number(ttl))),
    )
    if (writable) {
      tools.append(
        button(l.ttl, () => {
          const seconds = input(l.seconds, String(ttl))
          dialog(ctx, l.expiryTitle, seconds, async () => {
            if (seconds.value === '-1') await cmd('PERSIST', key)
            else if (/^[1-9]\d*$/.test(seconds.value)) {
              if (!Number(await cmd('EXPIRE', key, seconds.value))) throw Error(l.keyGone)
            } else throw Error(l.invalidExpiry)
            await update(key)
          })
        }),
        button(l.rename, () => {
          const name = input(l.newKey, key)
          dialog(ctx, l.rename, name, async () => {
            if (!Number(await cmd('RENAMENX', key, name.value))) throw Error(l.keyExists)
            state.set('key', name.value)
            ctx.refresh()
          })
        }),
        button(l.delete, () =>
          dialog(
            ctx,
            l.deleteKey,
            el('p', key),
            async () => {
              await cmd('DEL', key)
              state.delete('key')
              ctx.refresh()
            },
            l.delete,
          ),
        ),
      )
      if (kind === 'string') tools.append(button(l.edit, () => editString(show(value))))
      else
        tools.append(
          button(l.addEntry, () => {
            const fields: Record<string, string[]> = {
              list: ['RPUSH', l.value],
              hash: ['HSET', l.field, l.value],
              set: ['SADD', l.member],
              zset: ['ZADD', l.score, l.member],
              stream: ['XADD', l.field, l.value],
            }
            const [command, ...labels] = fields[type],
              form = el('div'),
              boxes = labels.map((title) => input(title))
            form.append(...boxes)
            dialog(ctx, format(l.entryTitle, { type: l[kind] }), form, async () => {
              await cmd(
                command,
                key,
                ...(type === 'stream' ? ['*'] : []),
                ...boxes.map((e) => e.value),
              )
              await update(key)
            })
          }),
        )
    }
    main.replaceChildren(tools)
    if (kind === 'string') {
      main.append(el('pre', typeof value === 'string' ? value : JSON.stringify(value, null, 2)))
      return
    }
    const collection: Collection = kind
    const found = parse(ctx, collection, value, { key, position: Number(position), length })
    if (found && draw)
      main.append(
        ...entryView(ctx, {
          key,
          kind: collection,
          entries: found,
          draw,
          reload: (at) => update(key, at),
          focus(at) {
            if (shown.key === key) refocus(() => cell(at))
          },
          async removed(at) {
            if (shown.key !== key) return
            if (String(await cmd('TYPE', key)) !== 'none') return update(key, at)
            if (shown.key !== key) return
            state.delete('key')
            ctx.refresh()
          },
        }),
      )
    // An unexpected reply is shown as it is.
    else main.append(el('pre', JSON.stringify(value, null, 2)))
    const next =
      kind === 'set' || kind === 'hash'
        ? String((value as unknown[] | null)?.[0] ?? '0')
        : found?.length !== 100
          ? '0'
          : kind === 'stream'
            ? found[99].cells[0]
            : String(Number(position) + 100)
    const controls = bar(el('small', format(l.batch, { cursor: position })))
    if (position !== '0') controls.append(button(l.firstBatch, () => run(() => open(key))))
    if (next !== '0') controls.append(button(l.nextBatch, () => run(() => open(key, next))))
    main.append(controls)
    Object.assign(shown, { kind, entries: found?.length })
  }
  await scan()
  const active = state.get('key') ?? keys[0]
  if (active !== undefined) await open(active)
  else main.replaceChildren(el('p', l.noKeys))
}
