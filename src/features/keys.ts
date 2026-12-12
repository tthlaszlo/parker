import { bar, button, type Context, dialog, el, explorer, input, loading, show } from '../core/ui'
export const commands: Record<string, string[]> = {
  string: ['GET'],
  list: ['LRANGE', '0', '99'],
  hash: ['HSCAN', '0', 'COUNT', '100'],
  set: ['SSCAN', '0', 'COUNT', '100'],
  zset: ['ZRANGE', '0', '99', 'WITHSCORES'],
  stream: ['XRANGE', '-', '+', 'COUNT', '100'],
}
export async function mount(ctx: Context) {
  const { main, side, send, run, state, config } = ctx
  const cmd = (...args: string[]) => send({ type: 'command', args })
  const writable = !config.features?.readOnly
  const pattern = input('Pattern', state.get('pattern') ?? '*')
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
    explorer(ctx, 'Keys', leaves, state.get('key') ?? '', (name) => {
      state.set('key', name)
      run(() => open(name))
    })
    const list = side.querySelector('.list')
    for (const folder of folders)
      list?.prepend(
        button('▸ ' + folder, () => {
          prefix = folder
          draw()
        }),
      )
    if (prefix)
      list?.prepend(
        button('All keys', () => {
          prefix = ''
          draw()
        }),
      )
    side.prepend(
      bar(
        pattern,
        button('Scan', () => {
          state.set('pattern', pattern.value)
          state.delete('key')
          ctx.refresh()
        }),
      ),
    )
    if (cursor !== '0') side.append(button('Load more', () => run(scan)))
    if (writable)
      side.append(
        button('New string', () => {
          const name = input('Key'),
            value = input('Value'),
            form = bar(name, value)
          dialog(ctx, 'Create string', form, async () => {
            if (!(await cmd('SET', name.value, value.value, 'NX'))) throw Error('Key exists')
            state.set('key', name.value)
            ctx.refresh()
          })
        }),
      )
  }
  async function open(key: string, position = '0') {
    const pending = loading()
    main.replaceChildren(pending)
    const type = String(await cmd('TYPE', key))
    if (!main.contains(pending)) return
    const spec = Object.hasOwn(commands, type) ? commands[type] : undefined
    if (!spec) {
      main.replaceChildren(el('p', 'Unavailable key · ' + type))
      return
    }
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
      el('span', type),
      el('span', ttl === -1 ? 'No expiry' : 'TTL ' + ttl + 's'),
    )
    if (writable) {
      tools.append(
        button('TTL', () => {
          const seconds = input('Seconds', String(ttl))
          dialog(ctx, 'Expiry in seconds (−1 removes expiry)', seconds, async () => {
            if (seconds.value === '-1') await cmd('PERSIST', key)
            else if (/^[1-9]\d*$/.test(seconds.value)) await cmd('EXPIRE', key, seconds.value)
            else throw Error('Use positive seconds or -1')
            await open(key)
          })
        }),
        button('Rename', () => {
          const name = input('New key', key)
          dialog(ctx, 'Rename', name, async () => {
            if (!Number(await cmd('RENAMENX', key, name.value))) throw Error('Key exists')
            state.set('key', name.value)
            ctx.refresh()
          })
        }),
        button('Delete', () =>
          dialog(
            ctx,
            'Delete key?',
            el('p', key),
            async () => {
              await cmd('DEL', key)
              state.delete('key')
              ctx.refresh()
            },
            'Delete',
          ),
        ),
      )
      if (type === 'string')
        tools.append(
          button('Edit', () => {
            const box = el('textarea')
            box.value = show(value)
            dialog(ctx, 'Edit string', box, async () => {
              await cmd('SET', key, box.value, 'XX', 'KEEPTTL')
              await open(key)
            })
          }),
        )
      else
        tools.append(
          button('Add entry', () => {
            const fields: Record<string, string[]> = {
              list: ['RPUSH', 'Value'],
              hash: ['HSET', 'Field', 'Value'],
              set: ['SADD', 'Member'],
              zset: ['ZADD', 'Score', 'Member'],
              stream: ['XADD', 'Field', 'Value'],
            }
            const [command, ...labels] = fields[type],
              form = el('div'),
              boxes = labels.map((l) => input(l))
            form.append(...boxes)
            dialog(ctx, 'Add ' + type + ' entry', form, async () => {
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
      const controls = bar(el('small', 'Batch · ' + position))
      if (position !== '0') controls.append(button('First batch', () => run(() => open(key))))
      if (next !== '0') controls.append(button('Next batch', () => run(() => open(key, next))))
      main.append(controls)
    }
  }
  await scan()
  const active = state.get('key') ?? keys[0]
  if (active !== undefined) await open(active)
  else main.replaceChildren(el('p', 'No keys in this batch'))
}
