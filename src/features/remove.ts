import type { Context } from '../core/ui'
import { format, labels } from '../messages'
import { inlineLabels } from '../messages/inline'
import { affectedRows } from '../transport'
import type { Statement } from '../types'

// Loaded before the write, so a missing chunk cannot leave its outcome unreported.
export async function removeRows(ctx: Context, queries: Statement[], refresh: () => Promise<void>) {
  const results: unknown =
    queries.length === 1
      ? [await ctx.send({ type: 'query', ...queries[0] })]
      : await ctx.send({ type: 'transaction', queries })
  const missing = Array.isArray(results)
    ? results.filter((result) => affectedRows(result) === 0).length
    : 0
  const count = queries.length - missing
  if (count) ctx.config.onEvent?.('saved', { count })
  await refresh()
  if (missing)
    throw Error(
      format(labels(ctx.config, inlineLabels).rowsNotDeleted, { rows: ctx.i18n.number(missing) }),
    )
}
