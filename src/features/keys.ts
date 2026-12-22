import { bar, button, type Context, dialog, el, explorer, input, loading, show } from '../core/ui'
import { format, labels } from '../messages'
import { keyLabels } from '../messages/keys'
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
    explorer(
      ctx,
      count('keys', leaves.length),
      l.searchKeys,
      leaves,
      state.get('key') ?? '',
      (name) => {
        state.set('key', name)
        run(() => open(name))
      },
    )
    const list = side.querySelector('.list')
    for (const folder of folders)
      list?.prepend(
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
      list?.prepend(
        button(l.allKeys, () => {
          prefix = ''
          draw()
        }),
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
  async function open(key: string, position = '0') {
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
          throw error
        }
        await open(key)
      })
    }
    const pending = loading(ctx.i18n)
    main.replaceChildren(pending)
    const type = String(await cmd('TYPE', key))
    if (!main.contains(pending)) return
    if (!Object.hasOwn(commands, type)) {
      main.replaceChildren(el('p', format(l.unavailableKey, { type })))
      return
    }
    const kind = type as keyof typeof commands
    const spec = commands[kind]
    const args = spec.slice(1)
    if (type === 'hash' || type === 'set') args[0] = position
    if (type === 'list' || type === 'zset') {
      args[0] = position
      args[1] = String(Number(position) + 99)
    }
    if (type === 'stream' && position !== '0') args[0] = '(' + position
    const [ttl, value] = await Promise.all([cmd('TTL', key), cmd(spec[0], key, ...args)])
    if (!main.contains(pending)) return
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
            await open(key)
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
      if (type === 'string') tools.append(button(l.edit, () => editString(show(value))))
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
              await open(key)
            })
          }),
        )
    }
    main.replaceChildren(
      tools,
      el('pre', typeof value === 'string' ? value : JSON.stringify(value, null, 2)),
    )
    if (type !== 'string') {
      const next =
        type === 'set' || type === 'hash'
          ? String(value[0])
          : type === 'stream'
            ? value.length === 100
              ? String(value.at(-1)[0])
              : '0'
            : value.length === (type === 'zset' ? 200 : 100)
              ? String(Number(position) + 100)
              : '0'
      const controls = bar(el('small', format(l.batch, { cursor: position })))
      if (position !== '0') controls.append(button(l.firstBatch, () => run(() => open(key))))
      if (next !== '0') controls.append(button(l.nextBatch, () => run(() => open(key, next))))
      main.append(controls)
    }
  }
  await scan()
  const active = state.get('key') ?? keys[0]
  if (active !== undefined) await open(active)
  else main.replaceChildren(el('p', l.noKeys))
}
