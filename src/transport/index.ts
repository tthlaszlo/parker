import { format, labels } from '../messages'
import type { Config, QueryResult, RequestBody } from '../types'
export function normalize(data: QueryResult, names: string[] = []) {
  if (!Array.isArray(data))
    return {
      columns: data.columns.map((c) => (typeof c === 'string' ? c : c.name)),
      rows: data.rows,
    }
  const first = data[0]
  if (!first || Array.isArray(first))
    return {
      columns: names.length ? names : (first ?? []).map((_, i) => String(i + 1)),
      rows: data as unknown[][],
    }
  const columns =
    names.length && names.every((k) => Object.hasOwn(first, k)) ? names : Object.keys(first)
  return {
    columns,
    rows: (data as Record<string, unknown>[]).map((row) => columns.map((k) => row[k])),
  }
}
// Hosts may omit the count, so undefined means unknown rather than zero.
export function affectedRows(result: unknown) {
  if (!result || typeof result !== 'object' || !('rowCount' in result)) return
  return result.rowCount == null ? undefined : Number(result.rowCount)
}
export function transport(c: Config, signal: AbortSignal) {
  const l = labels(c, {})
  const missing = {
    query: l.missingQuery,
    transaction: l.missingTransaction,
    command: l.missingCommand,
  }
  return async (body: RequestBody, mode: 'object' | 'array' = 'object') => {
    signal.throwIfAborted()
    const opts = { signal, mode }
    async function send() {
      if (body.type === 'query' && c.queryFn) return c.queryFn(body.sql, body.params ?? [], opts)
      if (body.type === 'transaction' && c.transactionFn) return c.transactionFn(body.queries, opts)
      if (body.type === 'command' && c.commandFn) return c.commandFn(body.args, opts)
      if (!c.endpoint) throw Error(missing[body.type])
      const headers = new Headers(typeof c.headers === 'function' ? await c.headers() : c.headers)
      headers.set('Content-Type', 'application/json')
      const response = await fetch(c.endpoint, {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({ version: 1, databaseId: c.databaseId, ...body }),
      })
      if (!response.ok) throw Error(format(l.httpError, { status: String(response.status) }))
      const data = await response.json()
      if (data.ok !== true) throw Error(data.error?.message ?? l.requestFailed)
      return data.result
    }
    const result = await send()
    signal.throwIfAborted()
    if (result?.error) throw Error(result.error.message ?? String(result.error))
    return result
  }
}
