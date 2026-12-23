import { format, labels } from '../messages'
import { schemaLabels } from '../messages/schema'
import type { Config, Statement } from '../types'
import { dialect, type Table } from './sql'

export type Column = {
  name: string
  type: string
  defaultValue: string
  nullable: boolean
  generated?: string
  primary: boolean
}

export const comparisons = ['=', '<>', '<', '<=', '>', '>=']
export const checkOperators = [...comparisons, 'IS NULL', 'IS NOT NULL']
export type Condition = {
  column: string
  operator: string
  value: string
  /** What the value is. A number by default. */
  operand?: 'number' | 'text' | 'column'
}
export type ColumnFact = { name: string; nullable: boolean; generated: boolean; defaulted: boolean }
export const actions = ['NO ACTION', 'RESTRICT', 'CASCADE', 'SET NULL', 'SET DEFAULT']
/** Whether an action depends on what the local columns allow. */
export const needsFacts = (onDelete: string, onUpdate: string) =>
  [onDelete, onUpdate].some((action) => action.startsWith('SET')) || onUpdate === 'CASCADE'
type Constraint =
  | { kind: 'PRIMARY KEY' | 'UNIQUE'; columns: string[] }
  | {
      kind: 'FOREIGN KEY'
      columns: string[]
      reference: Table
      available: string[]
      remote: string[]
      onDelete?: string
      onUpdate?: string
      /** The local columns, needed where an action depends on them. */
      facts?: ColumnFact[]
    }
  | ({ kind: 'CHECK'; more?: Condition[]; join?: string } & Condition)

export function schemaDialect(config: Config) {
  const { id, table, build } = dialect(config)
  const l = labels(config, schemaLabels)
  const pg = config.dialect === 'postgresql'
  const types = [
    'INTEGER',
    'BIGINT',
    'DECIMAL(12,2)',
    'VARCHAR(255)',
    'TEXT',
    'BOOLEAN',
    'DATE',
    'TIMESTAMP',
    pg ? 'UUID' : 'DATETIME',
  ]
  const key = (name: string) => (pg ? name : name.toLowerCase())
  function validate(name: string) {
    if (!name.trim() || name !== name.trim() || /[\p{Cc}\p{Cs}]/u.test(name))
      throw Error(l.invalidName)
    if (pg && new TextEncoder().encode(name).length > 63) throw Error(l.postgresName)
    if (!pg && (name.length > 64 || /[\u{10000}-\u{10ffff}]/u.test(name))) throw Error(l.mysqlName)
  }
  function target(t: Table) {
    validate(t.name)
    if (!pg && /[./\\]/.test(t.name)) throw Error(l.invalidPath)
    return t.schema ? table(t) : id(t.name)
  }

  // DDL defaults are part of the stored definition and cannot use bind parameters.
  // `size` is the precision and scale of an existing decimal column.
  function literal(
    { type, defaultValue: value }: Pick<Column, 'type' | 'defaultValue'>,
    size?: number[],
    // The type to report, where the column's own differs from the one it is validated as.
    name: string = type,
  ) {
    if (!value) return ''
    switch (type) {
      case 'INTEGER':
      case 'BIGINT': {
        const bound = type === 'INTEGER' ? 2n ** 31n : 2n ** 63n
        if (/^-?\d{1,19}$/.test(value) && BigInt(value) >= -bound && BigInt(value) < bound)
          return value
        break
      }
      case 'DECIMAL(12,2)': {
        const [precision, scale = 0] = size ?? [12, 2]
        const [, whole, part = ''] = /^-?(\d+)(?:\.(\d+))?$/.exec(value) ?? []
        if (whole && whole.length <= precision - scale && part.length <= scale) return value
        break
      }
      case 'BOOLEAN':
        if (/^(true|false)$/i.test(value)) return value.toUpperCase()
        break
      case 'TIMESTAMP':
      case 'DATETIME':
        if (value.toUpperCase() === 'CURRENT_TIMESTAMP') return 'CURRENT_TIMESTAMP'
        break
      case 'DATE':
        if (
          /^\d{4}-\d{2}-\d{2}$/.test(value) &&
          value >= '1000-01-01' &&
          new Date(value).toJSON()?.startsWith(value)
        )
          return `'${value}'`
        break
      case 'UUID':
        if (/^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value)) return `'${value}'`
        break
      case 'TEXT':
      case 'VARCHAR(255)':
        if (!pg && type === 'TEXT') throw Error(l.textDefault)
        if (type !== 'TEXT' && Array.from(value).length > 255) throw Error(l.defaultLength)
        if (/[\\\p{Cc}\p{Cs}]/u.test(value)) throw Error(l.defaultCharacters)
        return `'${value.replaceAll("'", "''")}'`
    }
    throw Error(format(l.invalidDefault, { type: name }))
  }

  /**
   * MySQL-family: a client character set that cannot carry quoted text stores it altered,
   * without an error. Call before sending statements that hold literals.
   */
  async function checkText(
    statements: string[],
    read: (statement: Statement, names: string[]) => Promise<unknown[][]>,
  ) {
    if (pg) return
    // Matching identifiers too keeps their apostrophes from opening a literal.
    const text = statements
      .flatMap((sql) => sql.match(/`(?:[^`]|``)*`|'(?:[^']|'')*'/g) ?? [])
      .filter((part) => part[0] === "'")
      .join('')
    if (!/[\u{80}-\u{10ffff}]/u.test(text)) return
    const [[client]] = await read({ sql: 'SELECT @@SESSION.character_set_client AS client' }, [
      'client',
    ])
    const wide = /[\u{10000}-\u{10ffff}]/u.test(text)
    if (!(wide ? /^utf8mb4$/ : /^utf8/).test(String(client)))
      throw Error(format(l.textCharacters, { name: String(client) }))
  }

  function requireSupported() {
    if (!pg && config.dialect !== 'mysql' && config.dialect !== 'mariadb')
      throw Error(l.unsupportedChange)
  }

  function renameTable(t: Table, name: string) {
    requireSupported()
    if (name === t.name) throw Error(l.invalidRename)
    const next = target({ ...t, name })
    return pg
      ? `ALTER TABLE ${target(t)} RENAME TO ${id(name)}`
      : `RENAME TABLE ${target(t)} TO ${next}`
  }

  function expression(source: string, names: string[]) {
    requireSupported()
    if (source.length > 256 || /--|\/\*|\*\//.test(source)) throw Error(l.invalidExpression)
    const tokens = source.split(/([+*/-])/)
    return tokens
      .map((part, i) => {
        if (i % 2) return part
        const token = part.trim()
        if (/^\d{1,30}(?:\.\d{1,30})?$/.test(token)) return token
        if (/^[A-Za-z_]\w*$/.test(token) && names.includes(token)) return id(token)
        throw Error(l.invalidExpression)
      })
      .join(' ')
  }

  function columns(t: Table, fields: Column[], existing?: { names: string[]; hasKey: boolean }) {
    if (!fields.length) throw Error(l.missingColumn)
    const used = new Set(existing?.names.map(key))
    const available = [...(existing?.names ?? [])]
    const primary: string[] = []
    const definitions = fields.map((field) => {
      const { name, type, nullable } = field
      validate(name)
      if (used.has(key(name))) throw Error(format(l.duplicateColumn, { name }))
      used.add(key(name))
      if (!types.includes(type)) throw Error(l.unsupportedType)
      if (field.generated) {
        if (field.defaultValue || field.primary || !nullable) throw Error(l.invalidExpression)
        const sql = expression(field.generated, available)
        return (
          (existing ? 'ADD COLUMN ' : '') +
          `${id(name)} ${type} GENERATED ALWAYS AS (${sql}) ${pg ? 'STORED' : 'VIRTUAL'}`
        )
      }
      available.push(name)
      if (field.primary) {
        if (existing?.hasKey) throw Error(l.existingPrimary)
        if (nullable) throw Error(l.nullablePrimary)
        if (!pg && type === 'TEXT') throw Error(l.textPrimary)
        primary.push(id(name))
      }
      const value = literal(field)
      return (
        (existing ? 'ADD COLUMN ' : '') +
        id(name) +
        ' ' +
        type +
        (nullable ? ' NULL' : ' NOT NULL') +
        (value ? ` DEFAULT ${value}` : '')
      )
    })
    if (primary.length)
      definitions.push(`${existing ? 'ADD ' : ''}PRIMARY KEY (${primary.join(', ')})`)
    const body = definitions.join(',\n  ')
    return existing
      ? `ALTER TABLE ${target(t)}\n  ${body}`
      : `CREATE TABLE ${target(t)} (\n  ${body}\n)`
  }

  function columnList(available: string[], selected: string[]) {
    if (!selected.length) throw Error(l.missingColumn)
    const seen = new Set<string>()
    for (const column of selected) {
      if (!available.includes(column)) throw Error(l.unknownColumn)
      if (seen.has(key(column))) throw Error(format(l.duplicateColumn, { name: column }))
      seen.add(key(column))
    }
    return selected.map(id).join(', ')
  }

  function predicate(names: string[], { column, operator, value, operand }: Condition) {
    const left = columnList(names, [column])
    if (operator === 'IS NULL' || operator === 'IS NOT NULL') return `${left} ${operator}`
    if (!comparisons.includes(operator)) throw Error(l.invalidCheck)
    if (operand === 'column') return `${left} ${operator} ${columnList(names, [value])}`
    if (operand === 'text') {
      // The server can print these as "?", and MySQL-family connections may not carry them.
      if (!pg && /[\u{10000}-\u{10ffff}]/u.test(value)) throw Error(l.checkCharacters)
      const text = literal({ type: 'VARCHAR(255)', defaultValue: value })
      return `${left} ${operator} ${text || "''"}`
    }
    if (!/^-?\d{1,30}(?:\.\d{1,30})?$/.test(value)) throw Error(l.invalidCheck)
    return `${left} ${operator} ${value}`
  }

  // PostgreSQL alone stores SET DEFAULT: InnoDB rejects it or silently leaves it out.
  const referentialActions = pg ? actions : actions.filter((action) => action !== 'SET DEFAULT')

  function referential(spec: Extract<Constraint, { kind: 'FOREIGN KEY' }>) {
    const { onDelete = 'NO ACTION', onUpdate = 'NO ACTION' } = spec
    if (![onDelete, onUpdate].every((action) => referentialActions.includes(action)))
      throw Error(l.unsupportedConstraint)
    for (const name of needsFacts(onDelete, onUpdate) ? spec.columns : []) {
      const fact = spec.facts?.find((column) => column.name === name)
      if (!fact) throw Error(l.columnUnreadable)
      // The server writes these values itself, so no action may assign them.
      const assigns =
        onDelete.startsWith('SET') || (onUpdate !== 'NO ACTION' && onUpdate !== 'RESTRICT')
      if (fact.generated && assigns) throw Error(format(l.generatedAction, { name }))
      if (fact.nullable) continue
      if (onDelete === 'SET NULL' || onUpdate === 'SET NULL')
        throw Error(format(l.nullAction, { name }))
      if (!fact.defaulted && (onDelete === 'SET DEFAULT' || onUpdate === 'SET DEFAULT'))
        throw Error(format(l.defaultlessAction, { name }))
    }
    return (
      (onDelete === 'NO ACTION' ? '' : ` ON DELETE ${onDelete}`) +
      (onUpdate === 'NO ACTION' ? '' : ` ON UPDATE ${onUpdate}`)
    )
  }

  function constraint(t: Table, existing: { names: string[]; hasKey: boolean }, spec: Constraint) {
    if (!pg && config.dialect !== 'mysql' && config.dialect !== 'mariadb')
      throw Error(l.unsupportedConstraint)
    const prefix = `ALTER TABLE ${target(t)} ADD`
    if (spec.kind === 'CHECK') {
      const { join = 'AND', more = [] } = spec
      if (join !== 'AND' && join !== 'OR') throw Error(l.invalidCheck)
      const parts = [spec, ...more].map((part) => predicate(existing.names, part))
      return `${prefix} CHECK (${parts.join(` ${join} `)})`
    }
    if (spec.kind === 'PRIMARY KEY' && existing.hasKey) throw Error(l.existingPrimary)
    const local = columnList(existing.names, spec.columns)
    if (spec.kind === 'FOREIGN KEY') {
      if (spec.columns.length !== spec.remote.length) throw Error(l.keyMismatch)
      return `${prefix} FOREIGN KEY (${local}) REFERENCES ${target(spec.reference)} (${columnList(spec.available, spec.remote)})${referential(spec)}`
    }
    if (spec.kind !== 'PRIMARY KEY' && spec.kind !== 'UNIQUE') throw Error(l.unsupportedConstraint)
    return `${prefix} ${spec.kind} (${local})`
  }

  function createIndex(
    t: Table,
    name: string,
    available: string[],
    selected: string[],
    unique = false,
  ) {
    validate(name)
    const verb = unique ? 'CREATE UNIQUE INDEX' : 'CREATE INDEX'
    return `${verb} ${id(name)} ON ${target(t)} (${columnList(available, selected)})`
  }

  function rename(t: Table, names: string[], from: string, to: string) {
    validate(to)
    if (!names.includes(from) || names.some((n) => key(n) === key(to))) throw Error(l.invalidRename)
    return `ALTER TABLE ${target(t)} RENAME COLUMN ${id(from)} TO ${id(to)}`
  }

  function definition(t: Table) {
    return build((b) =>
      pg
        ? `SELECT pg_get_viewdef(c.oid, true), CASE WHEN c.reloptions IS NULL THEN 'OWNER' ELSE array_to_string(c.reloptions, ', ') END
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=${b(t.schema)} AND c.relname=${b(t.name)} AND c.relkind='v'`
        : `SELECT VIEW_DEFINITION, SECURITY_TYPE, CHECK_OPTION, DEFINER FROM information_schema.VIEWS WHERE TABLE_SCHEMA=${b(t.schema)} AND TABLE_NAME=${b(t.name)}`,
    )
  }
  function replaceView(t: Table, sql: string, mode: string) {
    requireSupported()
    const body = sql.trim()
    if (!/^select\b/i.test(body) || /;|\0|\/\*/.test(body)) throw Error(l.singleSelect)
    if (pg ? mode !== 'OWNER' : mode !== 'INVOKER' && mode !== 'DEFINER')
      throw Error(l.unsupportedChange)
    // MySQL's prepared statement protocol accepts CREATE OR REPLACE VIEW.
    const verb = config.dialect === 'mariadb' ? 'ALTER' : 'CREATE OR REPLACE'
    return `${verb}${pg ? '' : ` SQL SECURITY ${mode}`} VIEW ${target(t)} AS\n${body}`
  }
  function view(
    t: Table,
    source: Table,
    names: string[],
    conditions: { column: string; operator: string; value: string }[] = [],
  ) {
    requireSupported()
    if (!names.length) throw Error(l.missingSourceColumn)
    if (t.schema === source.schema && key(t.name) === key(source.name)) throw Error(l.sameSource)
    const predicates = conditions.map(({ column, operator, value }) => {
      if (operator === 'IS NULL' || operator === 'IS NOT NULL') return id(column) + ' ' + operator
      if (!comparisons.includes(operator) || !value) throw Error(l.invalidCondition)
      // Stored view definitions cannot contain parameter markers.
      const quoted = literal({ type: 'VARCHAR(255)', defaultValue: value })
      return `${id(column)} ${operator} ${quoted}`
    })
    return `CREATE ${pg ? '' : 'SQL SECURITY INVOKER '}VIEW ${target(t)} AS\nSELECT ${names.map(id).join(', ')}\nFROM ${table(source)}${predicates.length ? '\nWHERE ' + predicates.join(' AND ') : ''}`
  }
  return {
    types,
    requireSupported,
    literal,
    checkText,
    target,
    destructive(action: 'dropTable' | 'truncateTable', t: Table) {
      validate(t.schema)
      const command =
        action === 'dropTable' ? 'DROP TABLE' : pg ? 'TRUNCATE TABLE ONLY' : 'TRUNCATE TABLE'
      return `${command} ${target(t)}`
    },
    renameTable,
    columns,
    constraint,
    createIndex,
    referentialActions,
    rename,
    view,
    definition,
    replaceView,
    security: pg ? 'OWNER' : 'INVOKER',
  }
}
