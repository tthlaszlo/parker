import type { Config } from '../types'
import { dialect, type Table } from './sql'

export type Column = {
  name: string
  type: string
  defaultValue: string
  nullable: boolean
  primary: boolean
}

export function schemaDialect(config: Config) {
  const { id, table } = dialect(config)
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
      throw Error('Enter a name without control characters or surrounding spaces.')
    if (pg && new TextEncoder().encode(name).length > 63)
      throw Error('PostgreSQL names cannot exceed 63 bytes.')
    if (!pg && (name.length > 64 || /[\u{10000}-\u{10ffff}]/u.test(name)))
      throw Error('Use up to 64 basic multilingual plane characters.')
  }
  function target(t: Table) {
    validate(t.name)
    if (!pg && /[./\\]/.test(t.name)) throw Error('Use a name without dots or slashes.')
    return t.schema ? table(t) : id(t.name)
  }

  // DDL defaults are part of the stored definition and cannot use bind parameters.
  function literal({ type, defaultValue: value }: Column) {
    if (!value) return ''
    switch (type) {
      case 'INTEGER':
      case 'BIGINT': {
        const bound = type === 'INTEGER' ? 2n ** 31n : 2n ** 63n
        if (/^-?\d{1,19}$/.test(value) && BigInt(value) >= -bound && BigInt(value) < bound)
          return value
        break
      }
      case 'DECIMAL(12,2)':
        if (/^-?\d{1,10}(\.\d{1,2})?$/.test(value)) return value
        break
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
        if (!pg && type === 'TEXT') throw Error('Use VARCHAR for a text default.')
        if (type !== 'TEXT' && Array.from(value).length > 255)
          throw Error('Default exceeds 255 characters.')
        if (/[\\\p{Cc}\p{Cs}]/u.test(value))
          throw Error('Remove backslashes and control characters from the default.')
        return `'${value.replaceAll("'", "''")}'`
    }
    throw Error(`Invalid default for ${type}.`)
  }

  function columns(t: Table, fields: Column[], existing?: { names: string[]; hasKey: boolean }) {
    if (!fields.length) throw Error('Add at least one column.')
    const used = new Set(existing?.names.map(key))
    const primary: string[] = []
    const definitions = fields.map((field) => {
      const { name, type, nullable } = field
      validate(name)
      if (used.has(key(name))) throw Error(`Duplicate column: ${name}`)
      used.add(key(name))
      if (!types.includes(type)) throw Error('Unsupported column type.')
      if (field.primary) {
        if (existing?.hasKey) throw Error('This table already has a primary key.')
        if (nullable) throw Error('Primary keys cannot be nullable.')
        if (!pg && type === 'TEXT') throw Error('Use VARCHAR for a text primary key.')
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

  function rename(t: Table, names: string[], from: string, to: string) {
    validate(to)
    if (!names.includes(from) || names.some((n) => key(n) === key(to)))
      throw Error('Choose an existing column and an unused name.')
    return `ALTER TABLE ${target(t)} RENAME COLUMN ${id(from)} TO ${id(to)}`
  }

  function view(t: Table, source: Table, names: string[], previous?: string[]) {
    if (!names.length) throw Error('Select at least one source column.')
    if (t.schema === source.schema && key(t.name) === key(source.name))
      throw Error('Choose a different source for the view.')
    if (pg && previous?.some((name, i) => names[i] !== name))
      throw Error('Keep existing PostgreSQL view columns in order. New columns can follow them.')
    const verb = previous ? 'CREATE OR REPLACE' : 'CREATE'
    return `${verb} VIEW ${target(t)} AS\nSELECT ${names.map(id).join(', ')}\nFROM ${table(source)}`
  }
  return { types, columns, rename, view }
}
