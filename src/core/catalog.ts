import type { Context } from './ui'
export function setDiskUsage(state: Context['state'], enabled: boolean) {
  if (enabled !== (state.get('diskUsage') === 'true')) state.delete('catalog')
  state.set('diskUsage', String(enabled))
}
export async function relations({ state, signal }: Context, load: () => Promise<unknown[][]>) {
  async function catalog(): Promise<unknown[][]> {
    const cached = state.get('catalog')
    if (cached) {
      const { time, rows } = JSON.parse(cached)
      if (Date.now() - time < 30000) return rows
    }
    const rows = await load()
    signal.throwIfAborted()
    if (rows.length <= 2000) state.set('catalog', JSON.stringify({ time: Date.now(), rows }))
    return rows
  }
  return (await catalog()).map(([schema, name, kind, size]) => ({
    schema: String(schema),
    name: String(name),
    size: state.get('diskUsage') === 'true' && typeof size === 'string' ? size : undefined,
    base: kind === 'BASE TABLE',
    view: kind === 'VIEW',
  }))
}
