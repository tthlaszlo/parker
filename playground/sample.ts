import type { Params, Statement } from '../src'

type Row = Record<string, unknown>
export function sample(extended = false) {
  const types = new Map(
    Object.entries({
      id: 'integer',
      tasks: 'integer',
      created_at: 'date',
      status: 'enum',
      team_id: 'integer',
      active: 'boolean',
      starts_at: 'timestamp',
      budget: 'decimal',
      description: 'text',
      external_id: 'uuid',
      settings: 'jsonb',
      tags: 'array',
    }),
  )
  const titles = [
    'Field Notes',
    'Atlas',
    'Juniper',
    'Northstar',
    'Summit',
    'Index',
    'Cedar',
    'Ember',
  ]
  const tables: Record<string, Row[]> = {
    projects: Array.from({ length: 240 }, (_, i) => ({
      id: i + 1,
      name: titles[i % 8] + ' ' + (i + 1),
      status: ['Active', 'Draft', 'Archived'][i % 3],
      owner: ['Ava', 'Sam', 'Kai', 'Noah'][i % 4],
      tasks: (i * 17) % 47,
      created_at: '2026-03-' + String((i % 28) + 1).padStart(2, '0'),
      ...(extended
        ? {
            team_id: (i % 2) + 1,
            active: true,
            starts_at: '2026-03-01T10:30',
            budget: '50.00',
            description: 'First draft',
            external_id: null,
            settings: { theme: 'dark' },
            tags: ['demo'],
          }
        : {}),
    })),
    teams: [
      { id: 1, name: 'Design' },
      { id: 2, name: 'Engineering' },
    ],
  }
  const schemas = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, Object.keys(v[0])]))
  function execute(sql: string, params: Params = []): Row[] {
    if (/^(CREATE|ALTER) /i.test(sql)) throw Error('Sample mode supports schema previews only.')
    if (sql.includes('FROM pg_catalog.pg_enum'))
      return [{ ns: 'public', name: 'project_status', labels: 'Active, Draft, Archived' }]
    if (sql.includes('FROM pg_catalog.pg_roles')) return [{ name: 'sample_reader', login: false }]
    if (sql.includes('FROM pg_catalog.pg_policies')) return []
    if (sql.startsWith('EXPLAIN ')) return [{ plan: 'Sample query plan' }]
    const args = Object.values(params)
    if (sql.includes('AS caption')) return [{ caption: 'name' }]
    if (sql.includes('AS ref_id')) {
      const term = String(args[0] ?? '').toLowerCase()
      return tables.teams
        .filter((row) => Object.values(row).some((v) => String(v).toLowerCase().includes(term)))
        .map((row) => ({ ref_id: row.id, ref_label: row.name }))
    }
    if (sql.includes('information_schema.tables'))
      return Object.keys(tables).map((entity) => ({ ns: 'public', entity, kind: 'BASE TABLE' }))
    if (sql.includes('information_schema.columns'))
      return schemas[String(args[1])].map((field) => ({
        field,
        dtype: types.get(field) ?? 'varchar',
        nullable: 'NO',
        default_value: null,
        pk: Number(field === 'id'),
        native_type: null,
        automatic: Number(extended && field === 'id'),
        enum_values: field === 'status' ? ['Active', 'Draft', 'Archived'] : null,
        reference_info: field === 'team_id' ? ['public', 'teams', 'id'] : null,
      }))
    if (
      /FROM (pg_indexes|pg_constraint|information_schema.statistics|information_schema.key_column_usage)/.test(
        sql,
      )
    )
      return []
    if (/^SELECT 1\s*;?$/i.test(sql)) return [{ result: 1 }]
    const plain = sql.replace(/["`]/g, '').replaceAll('public.', '')
    const table = plain.match(/(?:FROM|UPDATE|INTO) (\w+)/i)?.[1] ?? ''
    const records = tables[table]
    if (!Array.isArray(records))
      throw Error('Sample mode supports the generated queries and SELECT 1')
    if (plain.startsWith('INSERT')) {
      const keys = plain.split('(')[1].split(')')[0].split(', ')
      records.push({
        id: Math.max(0, ...records.map((r) => Number(r.id))) + 1,
        ...Object.fromEntries(keys.map((k, i) => [k, args[i]])),
      })
      return []
    }
    if (plain.startsWith('DELETE') || plain.startsWith('UPDATE')) {
      const i = records.findIndex((row) => String(row.id) === String(args.at(-1)))
      if (i < 0) throw Error('Missing sample row')
      if (plain.startsWith('DELETE')) records.splice(i, 1)
      else
        plain
          .split(' SET ')[1]
          .split(' WHERE ')[0]
          .split(', ')
          .forEach((value, j) => {
            records[i][value.split(' ')[0]] = args[j]
          })
      return []
    }
    let data = records.slice()
    const where = plain.split(' WHERE ')[1]?.split(/ ORDER BY | LIMIT /)[0]
    where?.split(' AND ').forEach((expr, i) => {
      const [key, op] = expr.split(' '),
        v = String(args[i])
      data = data.filter((row) => {
        const a = String(row[key]),
          cmp = a.localeCompare(v, 'en', { numeric: true })
        switch (op) {
          case '=':
            return a === v
          case '<>':
            return a !== v
          case 'LIKE':
            return a.includes(v.replaceAll('%', ''))
          case '>':
            return cmp > 0
          case '>=':
            return cmp >= 0
          case '<':
            return cmp < 0
          case '<=':
            return cmp <= 0
          default:
            return expr.endsWith('NOT NULL') ? row[key] != null : row[key] == null
        }
      })
    })
    plain
      .split(' ORDER BY ')[1]
      ?.split(' LIMIT ')[0]
      .split(', ')
      .reverse()
      .forEach((order) => {
        const [key, dir] = order.split(' ')
        data.sort(
          (a, b) =>
            String(a[key]).localeCompare(String(b[key]), 'en', { numeric: true }) *
            (dir === 'DESC' ? -1 : 1),
        )
      })
    if (plain.startsWith('SELECT COUNT(*) AS total')) return [{ total: data.length }]
    const start = Number(plain.match(/OFFSET (\d+)/)?.[1] ?? 0),
      size = Number(plain.match(/LIMIT (\d+)/)?.[1] ?? 100)
    const names = plain.slice(7).split(' FROM ')[0].split(', ')
    return data
      .slice(start, start + size)
      .map((r) => (names[0] === '*' ? r : Object.fromEntries(names.map((n) => [n, r[n] ?? null]))))
  }
  const keys = new Map([
    ['app:theme', 'forest'],
    ['app:version', '1.0'],
    ['session:demo', 'active'],
  ])
  const delay = () => new Promise((resolve) => setTimeout(resolve, 80))
  return {
    queryFn: async (sql: string, params: Params) => {
      await delay()
      return execute(sql, params)
    },
    transactionFn: async (queries: Statement[]) => queries.map((q) => execute(q.sql, q.params)),
    commandFn: async ([command, k, v, option]: string[]) => {
      await delay()
      switch (command) {
        case 'PING':
          return 'PONG'
        case 'SCAN':
          return [
            '0',
            [...keys.keys()].filter((n) =>
              n.includes(option.replaceAll('%', '').replaceAll('*', '')),
            ),
          ]
        case 'TYPE':
          return keys.has(k) ? 'string' : 'none'
        case 'TTL':
          return -1
        case 'GET':
          return keys.get(k)
        case 'SET':
          if (option === 'NX' && keys.has(k)) return null
          keys.set(k, v)
          return 'OK'
        case 'DEL':
          return Number(keys.delete(k))
        case 'RENAMENX':
          if (keys.has(v)) return 0
          keys.set(v, keys.get(k) ?? '')
          keys.delete(k)
          return 1
        default:
          throw Error('Command unavailable in sample mode')
      }
    },
  }
}
