import { tool } from '../core/icons'
import { bar, type Context, dialog, el, show } from '../core/ui'
import { labels } from '../messages'
import { sqlLabels } from '../messages/sql'
import type { Statement } from '../types'

const queries = {
  enums:
    "SELECT n.nspname AS ns, t.typname AS name, string_agg(e.enumlabel, ', ' ORDER BY e.enumsortorder) AS labels FROM pg_catalog.pg_enum e JOIN pg_catalog.pg_type t ON t.oid=e.enumtypid JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace GROUP BY n.nspname,t.typname ORDER BY n.nspname,t.typname",
  roles:
    "SELECT rolname AS name, rolcanlogin AS login FROM pg_catalog.pg_roles WHERE left(rolname,3) <> 'pg_' ORDER BY rolname",
  policies:
    'SELECT schemaname AS ns, tablename AS entity, policyname AS name, cmd FROM pg_catalog.pg_policies ORDER BY schemaname,tablename,policyname',
}

/** Lists one PostgreSQL sidebar group. Loaded when a group is first opened. */
export async function objectList(
  ctx: Context,
  kind: keyof typeof queries,
  query: (statement: Statement) => Promise<{ rows: unknown[][] }>,
) {
  const l = labels(ctx.config, sqlLabels)
  const captions = {
    enums: [l.schemaName, l.type, l.values],
    roles: [l.role, l.login],
    policies: [l.schemaName, l.table, l.policy, l.command],
  }[kind]
  const { rows } = await query({ sql: queries[kind] })
  const list = el('div')
  for (const row of rows) {
    const name = String(row[row.length - 2])
    const item = tool(
      'table',
      name,
      () => {
        const info = el('div')
        captions.forEach((caption, i) => {
          info.append(bar(el('strong', caption), el('span', show(row[i]), 'mono')))
        })
        dialog(ctx, name, info, () => {}, l.close)
      },
      true,
    )
    item.title = row.map(show).join(' · ')
    list.append(item)
  }
  if (!rows.length) list.append(el('p', l.noEntries))
  return list
}
