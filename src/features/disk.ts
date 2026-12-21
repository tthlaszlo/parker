import type { Context } from '../core/ui'
import { diskProjection } from '../dialects/disk'
import type { dialect } from '../dialects/sql'
import type { Statement } from '../types'

export async function sizedCatalog(
  ctx: Context,
  db: ReturnType<typeof dialect>,
  all: (make: (offset: number) => Statement, batch: number) => Promise<unknown[][]>,
  batch: number,
) {
  ctx.signal.throwIfAborted()
  const projection = diskProjection(ctx.config.dialect)
  let rows: unknown[][]
  try {
    rows = await all((offset) => db.tables(offset, projection), batch)
  } catch (error) {
    if (ctx.signal.aborted) throw error
    // Restricted hosts may allow the plain catalog only.
    rows = await all(db.tables, batch)
  }
  return rows.map(([schema, name, kind, bytes]) => [
    schema,
    name,
    kind,
    kind === 'BASE TABLE' ? diskSize(bytes, ctx.i18n.locale) : undefined,
  ])
}

export function diskSize(raw: unknown, locale: string) {
  const bytes = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw
  let size = '—'
  if (typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0) {
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
    let value = bytes
    let unit = 0
    while (value >= 1024 && unit < units.length - 1) {
      value /= 1024
      unit++
    }
    size = value.toLocaleString(locale, { maximumFractionDigits: 1 }) + ' ' + units[unit]
  }
  return size
}
