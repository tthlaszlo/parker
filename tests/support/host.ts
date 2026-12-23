import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import type { Page } from '@playwright/test'
import type { RequestBody, Statement } from '../../src'
import * as scripts from '../../src/features/key-scripts'

const quote = (name: unknown) => `"${String(name).replaceAll('"', '""')}"`

/** Runs generated SQL in memory. Catalog queries are answered from SQLite's own schema. */
export function sqlHost(setup: string) {
  const db = new DatabaseSync(':memory:')
  // Generated names are schema-qualified, as in PostgreSQL's public schema.
  db.exec("ATTACH ':memory:' AS public")
  db.exec(setup)
  const statements: string[] = []

  function execute({ sql, params }: Statement): unknown {
    statements.push(sql)
    const values = (Array.isArray(params) ? params : []) as SQLInputValue[]
    if (sql.includes('FROM information_schema.tables'))
      return db
        .prepare("SELECT name FROM public.sqlite_master WHERE type='table' ORDER BY name")
        .all()
        .map(({ name }) => ['public', name, 'BASE TABLE'])
    if (sql.startsWith('SHOW CREATE TABLE')) {
      const name = sql.split('`').at(-2) ?? ''
      const row = db.prepare('SELECT sql FROM public.sqlite_master WHERE name = ?').get(name)
      return [[name, row?.sql]]
    }
    if (/information_schema|pg_catalog/.test(sql)) {
      const columns = db.prepare(`PRAGMA public.table_info(${quote(values[1])})`).all()
      if (sql.includes('AS generation')) return columns.map(({ name, type }) => [name, type, null])
      if (sql.includes('AS nullable'))
        return columns.map((c) => [
          c.name,
          String(c.type).toLowerCase(),
          c.notnull || c.pk ? 'NO' : 'YES',
          c.dflt_value,
          Number(Number(c.pk) > 0),
        ])
      return []
    }
    const statement = db.prepare(sql.replace(/\$\d+/g, '?'))
    const columns = statement.columns().map(({ name }) => String(name))
    if (columns.length)
      return { columns, rows: statement.all(...values).map((row) => Object.values(row)) }
    return { columns: [], rows: [], rowCount: Number(statement.run(...values).changes) }
  }

  return {
    statements,
    /** Reads the stored rows without going through Parker. */
    rows: (sql: string) => db.prepare(sql).all().map(Object.values),
    close: () => db.close(),
    handle(body: RequestBody) {
      if (body.type === 'query') return execute(body)
      if (body.type !== 'transaction') throw Error('Unsupported request')
      db.exec('BEGIN')
      try {
        const results = body.queries.map(execute)
        db.exec('COMMIT')
        return results
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },
  }
}

type Entry = { type: string; value: unknown; ttl: number }

const number = (score: string) =>
  score ? Number(score.replace(/inf(inity)?$/i, 'Infinity')) : Number.NaN

/**
 * Runs the change scripts of the key browser in JavaScript, recognized by their exact text. The
 * real scripts run against Redis and Valkey in the key integration suite.
 */
function evaluate(keys: Map<string, Entry>, script: string, key: string, args: string[]) {
  const entry = keys.get(key)
  const values = (entry?.value ?? []) as string[]
  const [first, second] = args
  // Hashes and sorted sets are flat lists of pairs.
  const pair = () => {
    for (let i = 0; i < values.length; i += 2) if (values[i] === first) return i
    return -1
  }
  function done() {
    // A collection without entries is no key.
    if (!values.length) keys.delete(key)
    return 'ok'
  }
  if (script === scripts.hashAdd || script === scripts.setAdd || script === scripts.zsetAdd) {
    if (!entry) return 'missing'
    if (script === scripts.zsetAdd && Number.isNaN(number(second))) return 'score'
    const step = script === scripts.setAdd ? 1 : 2
    if (values.some((value, i) => i % step === 0 && value === first)) return 'exists'
    values.push(...args)
    return 'ok'
  }
  if (script === scripts.hashSet || script === scripts.hashDelete) {
    const at = pair()
    if (at < 0) return 'missing'
    if (values[at + 1] !== second) return 'changed'
    if (script === scripts.hashSet) values[at + 1] = args[2]
    else values.splice(at, 2)
    return done()
  }
  if (script === scripts.listSet || script === scripts.listDelete) {
    const [, length, element, previous, next] = args
    const i = Number(first)
    if (!values.length) return 'missing'
    if (
      values.length !== Number(length) ||
      values[i] !== element ||
      (i > 0 && values[i - 1] !== previous) ||
      (i < values.length - 1 && values[i + 1] !== next)
    )
      return 'changed'
    if (script === scripts.listSet) values[i] = args[5]
    else values.splice(i, 1)
    return done()
  }
  if (script === scripts.setReplace) {
    if (!values.includes(first)) return 'missing'
    if (values.includes(second)) return 'exists'
    values.splice(values.indexOf(first), 1, second)
    return done()
  }
  if (script === scripts.zsetSet || script === scripts.zsetDelete) {
    const at = pair()
    if (at < 0) return 'missing'
    if (number(values[at + 1]) !== number(second)) return 'changed'
    if (script === scripts.zsetDelete) values.splice(at, 2)
    else {
      const [, , member, score] = args
      if (member !== first && values.some((value, i) => i % 2 === 0 && value === member))
        return 'exists'
      if (Number.isNaN(number(score))) throw Error('ERR value is not a valid float')
      values.splice(at, 2, member, score)
    }
    return done()
  }
  throw Error('Unknown script')
}

/** Stores a few keys and supports only the commands used by the browser tests. */
export function keyHost(entries: Record<string, Entry>) {
  const keys = new Map(Object.entries(entries))
  function handle(body: RequestBody) {
    if (body.type !== 'command') throw Error('Unsupported request')
    const [command, key, value, ...options] = body.args
    const entry = keys.get(key)
    switch (command) {
      case 'PING':
        return 'PONG'
      case 'SCAN':
        return ['0', [...keys.keys()].sort()]
      case 'TYPE':
        return entry?.type ?? 'none'
      case 'TTL':
        return entry?.ttl ?? -2
      case 'GET':
      case 'XRANGE':
        return entry?.value ?? null
      case 'LRANGE':
        return (entry?.value as string[] | undefined)?.slice(+value, +options[0] + 1) ?? []
      case 'ZRANGE':
        return (entry?.value as string[] | undefined)?.slice(+value * 2, +options[0] * 2 + 2) ?? []
      case 'RPUSHX':
        return entry ? (entry.value as string[]).push(value) : 0
      case 'XADD': {
        if (value !== 'NOMKSTREAM') throw Error('Unsupported XADD')
        if (!entry) return null
        const items = entry.value as [string, string[]][]
        const id = `${items.length + 1}-0`
        items.push([id, options.slice(1)])
        return id
      }
      case 'LLEN':
        return (entry?.value as string[] | undefined)?.length ?? 0
      case 'SREM':
      case 'XDEL': {
        const values = (entry?.value ?? []) as (string | [string, string[]])[]
        const at = values.findIndex((item) => (command === 'SREM' ? item : item[0]) === value)
        if (at < 0) return 0
        values.splice(at, 1)
        if (command === 'SREM' && !values.length) keys.delete(key)
        return 1
      }
      // Here the script text takes the place of the key.
      case 'EVAL':
        return evaluate(keys, key, options[0], options.slice(1))
      case 'HSCAN':
      case 'SSCAN':
        return ['0', entry?.value]
      case 'SET':
        if (options.includes(entry ? 'NX' : 'XX')) return null
        keys.set(key, { type: 'string', value, ttl: entry?.ttl ?? -1 })
        return 'OK'
      case 'EXPIRE':
        if (entry) entry.ttl = Number(value)
        return Number(!!entry)
      case 'DEL':
        return Number(keys.delete(key))
      default:
        throw Error(`Unsupported command ${command}`)
    }
  }
  return { keys, handle }
}

/** Serves the built module and one v1 endpoint per database on the test origin. */
export async function serve(
  page: Page,
  hosts: Record<string, { handle: (body: RequestBody) => unknown }>,
  before: (databaseId: string, body: RequestBody) => Promise<void> = async () => {},
) {
  await page.route('**/smoke/**', async (route) => {
    const path = new URL(route.request().url()).pathname.slice('/smoke/'.length)
    if (!path)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><link rel="icon" href="data:,"><parker-studio style="height:600px"></parker-studio><script type="module" src="./index.js"></script>',
      })
    if (path === 'api') {
      const { databaseId, ...body } = route.request().postDataJSON()
      await before(databaseId, body)
      let json: unknown
      try {
        json = { ok: true, result: hosts[databaseId].handle(body) }
      } catch (error) {
        json = { ok: false, error: { message: (error as Error).message } }
      }
      // The page may have aborted a request that was held back.
      return route.fulfill({ json }).catch(() => {})
    }
    if (!/^[\w-]+(\.[\w-]+)*\.js$/.test(path)) return route.abort()
    return route.fulfill({ path: `dist/${path}`, contentType: 'text/javascript' })
  })
  await page.goto('/smoke/')
}
