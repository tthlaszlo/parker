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
  function mysqlType(field: string) {
    if (field === 'status') return "enum('Active','Draft','Archived')"
    if (field === 'budget') return 'decimal(12,2)'
    if (field === 'external_id') return 'char(36)'
    if (field === 'settings' || field === 'tags') return 'json'
    return types.get(field) ?? 'varchar(255)'
  }
  function execute(sql: string, params: Params = []): Row[] {
    if (/^(CREATE|ALTER) /i.test(sql)) throw Error('Sample mode supports schema previews only.')
    if (sql.includes('FROM pg_catalog.pg_enum'))
      return [{ ns: 'public', name: 'project_status', labels: 'Active, Draft, Archived' }]
    if (sql.includes('FROM pg_catalog.pg_roles')) return [{ name: 'sample_reader', login: false }]
    if (sql.includes('FROM pg_catalog.pg_policies')) return []
    if (sql.startsWith('EXPLAIN ')) return [{ plan: 'Sample query plan' }]
    if (sql.includes('character_set_client')) return [{ client: 'utf8mb4' }]
    const args = Object.values(params)
    const entity = String(args[1])
    if (sql.startsWith('SHOW CREATE TABLE ')) {
      const name = sql.split('`')[3]
      const lines = schemas[name].map(
        (field) =>
          `\`${field}\` ${mysqlType(field)} NOT NULL${extended && field === 'id' ? ' AUTO_INCREMENT' : ''}`,
      )
      lines.push('PRIMARY KEY (`id`)', `KEY \`${name}_name_idx\` (\`name\`)`)
      if (name === 'projects') {
        lines.push('CONSTRAINT `tasks_nonnegative` CHECK (`tasks` >= 0)')
        if (extended)
          lines.push(
            'CONSTRAINT `project_team` FOREIGN KEY (`team_id`) REFERENCES `teams` (`id`) ON UPDATE CASCADE ON DELETE CASCADE',
          )
      }
      return [
        {
          Table: name,
          'Create Table': `CREATE TABLE \`${name}\` (\n  ${lines.join(',\n  ')}\n) ENGINE=InnoDB`,
        },
      ]
    }
    // Dropping reads the table's indexes or constraints, and referential actions its columns.
    if (sql.includes('AS clustered')) {
      const plain = { owner: null, parent: null, also: null, clustered: 0, replica: 0 }
      const primary = { ...plain, name: `${entity}_pkey`, kind: 'PRIMARY KEY' }
      if (sql.includes('pg_get_indexdef'))
        return [
          {
            ...primary,
            definition: `CREATE UNIQUE INDEX ${entity}_pkey ON public.${entity} USING btree (id)`,
            owner: `${entity}_pkey`,
          },
          {
            ...plain,
            name: `${entity}_name_idx`,
            kind: 'INDEX',
            definition: `CREATE INDEX ${entity}_name_idx ON public.${entity} USING btree (name)`,
          },
        ]
      return [
        { ...primary, definition: 'PRIMARY KEY (id)' },
        ...(entity === 'projects'
          ? [
              {
                ...plain,
                name: 'tasks_nonnegative',
                kind: 'CHECK',
                definition: 'CHECK (tasks >= 0)',
              },
            ]
          : []),
      ]
    }
    if (sql.includes('AS computed'))
      return schemas[entity].map((field) => ({
        field,
        required: Number(field !== 'team_id'),
        computed: 0,
        fallback: null,
        ns: args[0],
        entity,
      }))
    if (sql.includes('AS used')) return []
    // The schema editor reads one column: its definition and what else uses it.
    const column = String(args[2])
    const indexed =
      column === 'id' ? `${entity}_pkey` : column === 'name' ? `${entity}_name_idx` : ''
    if (sql.includes('AS identity_kind')) {
      const type =
        column === 'name' || column === 'owner' ? 'character varying(80)' : types.get(column)
      return [
        {
          dtype: type ?? 'character varying',
          required: 1,
          fallback: column === 'owner' ? "'Ava'::character varying" : null,
          identity_kind: extended && column === 'id' ? 'a' : '',
          generated_kind: '',
          coll: null,
          key_column: column === 'id' ? 1 : 0,
          total: schemas[entity].length,
          overrides: 0,
        },
      ]
    }
    if (sql.includes('AS size'))
      return indexed ? [{ name: indexed, kind: column === 'id' ? 'p' : 'i', size: 1 }] : []
    if (sql.includes('AS table_coll')) {
      const text = /char|text|enum/.test(mysqlType(String(args[4])))
      return [
        {
          ns: args[2],
          entity: args[3],
          field: args[4],
          table_ns: args[0],
          table_entity: args[1],
          charset: text ? 'utf8mb4' : null,
          coll: text ? 'utf8mb4_0900_ai_ci' : null,
          table_coll: 'utf8mb4_0900_ai_ci',
          sql_mode: 'STRICT_TRANS_TABLES',
          explicit_ts: 1,
          results: 'utf8mb4',
          quoted: 1,
        },
      ]
    }
    if (sql.includes('AS generation') && sql.includes('information_schema.columns'))
      return schemas[entity].map((field) => ({
        field,
        dtype: mysqlType(field),
        generation: extended && field === 'id' ? 'AUTO_INCREMENT' : null,
      }))
    if (sql.includes('AS prefix_length'))
      return [
        {
          iname: 'PRIMARY',
          kind: 'PRIMARY',
          method: 'BTREE',
          part: 'id',
          prefix_length: null,
          direction: 'A',
          expr: null,
        },
        {
          iname: `${entity}_name_idx`,
          kind: 'INDEX',
          method: 'BTREE',
          part: 'name',
          prefix_length: null,
          direction: 'A',
          expr: null,
        },
      ]
    if (sql.includes('AS target_schema')) {
      const base = {
        source_schema: 'public',
        source_table: entity,
        cname: 'PRIMARY',
        kind: 'PRIMARY KEY',
        part: 'id',
        target_schema: null,
        target_table: null,
        target_column: null,
        on_update: null,
        on_delete: null,
        clause: null,
      }
      const fk = {
        ...base,
        source_table: 'projects',
        cname: 'project_team',
        kind: 'FOREIGN KEY',
        part: 'team_id',
        target_schema: 'public',
        target_table: 'teams',
        target_column: 'id',
        on_update: 'CASCADE',
        on_delete: 'CASCADE',
      }
      if (sql.includes('WHERE k.referenced_table_schema')) {
        if (!extended || entity !== 'teams') return []
        // MariaDB searches other databases in a separate query.
        return [sql.includes('k.table_schema<>') ? { ...fk, source_schema: 'archive' } : fk]
      }
      if (entity === 'teams') return [base]
      return [
        base,
        { ...base, cname: 'tasks_nonnegative', kind: 'CHECK', clause: 'tasks >= 0' },
        ...(extended ? [fk] : []),
      ]
    }
    if (sql.includes('AS generation'))
      return schemas[entity].map((field) => ({
        field,
        dtype:
          field === 'budget'
            ? 'numeric(12,2)'
            : field === 'status'
              ? 'project_status'
              : (types.get(field) ?? 'varchar'),
        generation: extended && field === 'id' ? 'GENERATED ALWAYS AS IDENTITY' : null,
      }))
    if (sql.includes('AS cname'))
      return [
        { cname: entity + '_pkey', definition: 'PRIMARY KEY (id)' },
        ...(entity === 'projects'
          ? [
              { cname: 'tasks_nonnegative', definition: 'CHECK (tasks >= 0)' },
              ...(extended
                ? [
                    {
                      cname: 'project_team',
                      definition:
                        'FOREIGN KEY (team_id) REFERENCES public.teams(id) ON UPDATE CASCADE ON DELETE CASCADE',
                    },
                  ]
                : []),
            ]
          : []),
      ]
    if (sql.includes('AS iname'))
      return [
        {
          iname: entity + '_pkey',
          definition: `CREATE UNIQUE INDEX ${entity}_pkey ON public.${entity} USING btree (id)`,
          kind: 'PRIMARY',
          owned: 1,
        },
        {
          iname: entity + '_name_idx',
          definition: `CREATE INDEX ${entity}_name_idx ON public.${entity} USING btree (name)`,
          kind: 'INDEX',
          owned: 0,
        },
      ]
    if (sql.includes('AS source_schema'))
      return entity === 'teams' && extended
        ? [
            {
              source_schema: 'public',
              source_table: 'projects',
              definition:
                'FOREIGN KEY (team_id) REFERENCES public.teams(id) ON UPDATE CASCADE ON DELETE CASCADE',
            },
          ]
        : []
    if (sql.includes('AS forced')) return [{ enabled: 0, forced: 0 }]
    if (sql.includes('AS caption')) return [{ caption: 'name' }]
    if (sql.includes('AS ref_id')) {
      const term = String(args[0] ?? '').toLowerCase()
      return tables.teams
        .filter((row) => Object.values(row).some((v) => String(v).toLowerCase().includes(term)))
        .map((row) => ({ ref_id: row.id, ref_label: row.name }))
    }
    if (sql.includes('information_schema.tables'))
      return Object.keys(tables).map((entity) => ({
        ns: 'public',
        entity,
        kind: 'BASE TABLE',
        ...(sql.includes('AS disk_bytes')
          ? { disk_bytes: entity === 'projects' ? '32768' : 0 }
          : {}),
      }))
    if (sql.includes('information_schema.columns'))
      // The parameters are pairs of schema and table, for one table or several.
      return [...new Set(args.filter((_, i) => i % 2).map(String))].flatMap((entity) =>
        schemas[entity].map((field, i) => ({
          field,
          dtype: types.get(field) ?? 'varchar',
          nullable: 'NO',
          default_value: null,
          pk: Number(field === 'id'),
          native_type: null,
          automatic: Number(extended && field === 'id'),
          enum_values: field === 'status' ? ['Active', 'Draft', 'Archived'] : null,
          reference_info: field === 'team_id' ? ['public', 'teams', 'id'] : null,
          owner_schema: 'public',
          owner_name: entity,
          column_position: i + 1,
          column_total: schemas[entity].length,
        })),
      )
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
    let index = 0
    function predicate(expr: string) {
      const [key, op] = expr.replace(/^LOWER\((\w+)\) LIKE/, '$1 ILIKE').split(' ')
      const count = op === 'IS' ? 0 : op === 'IN' ? expr.split(',').length : 1
      const values = args.slice(index, index + count).map(String)
      index += count
      const v = values[0] ?? ''
      return (row: Row) => {
        if (op !== 'IS' && row[key] == null) return false
        const a = String(row[key]),
          cmp = a.localeCompare(v, 'en', { numeric: true })
        switch (op) {
          case '=':
            return a === v
          case '<>':
            return a !== v
          case 'IN':
            return values.includes(a)
          case 'ILIKE':
            return a.toLowerCase().includes(v.replaceAll('%', '').toLowerCase())
          case 'NOT':
            return !a.includes(v.replaceAll('%', ''))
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
      }
    }
    if (where) {
      // Bind every parameter before short-circuiting the AND groups.
      const groups = where.split(' OR ').map((group) => group.split(' AND ').map(predicate))
      data = data.filter((row) => groups.some((group) => group.every((matches) => matches(row))))
    }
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
      const rows = execute(sql, params)
      const page = sql.match(/LIMIT (\d+) OFFSET (\d+)$/)
      if (page && /FROM (pg_catalog\.|information_schema\.)/.test(sql)) {
        const start = Number(page[2])
        return rows.slice(start, start + Number(page[1]))
      }
      return rows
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
