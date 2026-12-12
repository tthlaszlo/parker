import type { consoleLabels } from './console.js'
import type { fileLabels } from './files.js'
import type { keyLabels } from './keys.js'
import type { schemaLabels } from './schema.js'
import type { sqlLabels } from './sql.js'

const common = {
  nullable: 'Nullable',
  defaultValue: 'Default',
  primaryKey: 'Primary key',
  remove: 'Remove',
  browse: 'Browse',
  console: 'Console',
  refresh: 'Refresh',
  toggleSidebar: 'Toggle sidebar',
  loading: 'Loading',
  dismiss: 'Dismiss',
  save: 'Save',
  cancel: 'Cancel',
  close: 'Close',
  edit: 'Edit',
  delete: 'Delete',
  value: 'Value',
  export: 'Export',
  import: 'Import',
  table: 'Table',
  noRows: 'No rows',
  nullValue: 'NULL',
  selectRow: 'Select row {row}',
  grid: 'Results',
  missingQuery: 'Missing transport for query',
  missingTransaction: 'Missing transport for transaction',
  missingCommand: 'Missing transport for command',
  httpError: 'HTTP {status}',
  requestFailed: 'Request failed',
}

const counts = {
  tables: { other: 'Tables · {count}' },
  keys: { other: 'Keys · {count}' },
  activeFilters: { other: 'Filter · {count}' },
  hiddenColumns: { other: 'Columns · {count} hidden' },
  selected: { other: '{count} selected' },
  confirmDelete: {
    one: 'Permanently delete {count} selected record?',
    other: 'Permanently delete {count} selected records?',
  },
  exportRows: { one: 'Export {count} row', other: 'Export {count} rows' },
  exportProgress: { other: 'Cancel export · {count}' },
  importRows: { other: 'Insert CSV rows (up to {count})' },
  expiry: { other: 'TTL {count}s' },
}

type Text = typeof common &
  typeof sqlLabels &
  typeof schemaLabels &
  typeof keyLabels &
  typeof consoleLabels &
  typeof fileLabels
type Count = keyof typeof counts
export type PluralForms = Partial<Record<Intl.LDMLPluralRule, string>>
export type Labels = Partial<Text & Record<Count, string | PluralForms>>

// Keep feature dictionaries in their lazy chunks. Only read known keys.
export function labels<T extends Record<string, string>>(config: { labels?: Labels }, defaults: T) {
  const result = { ...common, ...defaults }
  for (const [key, value] of Object.entries(config.labels ?? {})) {
    if (typeof value === 'string' && Object.hasOwn(result, key))
      Object.assign(result, { [key]: value })
  }
  return result
}

export function format(template: string, values: Record<string, string>) {
  return template.replace(/\{(\w+)\}/g, (token, key) =>
    Object.hasOwn(values, key) ? values[key] : token,
  )
}

export function localize(config: { locale?: string; labels?: Labels }) {
  let locale = 'en'
  try {
    locale = Intl.NumberFormat.supportedLocalesOf(config.locale ?? 'en')[0] ?? 'en'
  } catch {
    // Invalid language tags use the same fallback as unsupported locales.
  }
  const number = new Intl.NumberFormat(locale).format
  const rules = new Intl.PluralRules(locale)
  function count(key: Count, n: number) {
    const override = config.labels?.[key]
    const english: PluralForms = counts[key]
    const template =
      typeof override === 'string'
        ? override
        : (override?.[rules.select(n)] ??
          override?.other ??
          (n === 1 ? english.one : undefined) ??
          counts[key].other)
    return format(template, { count: number(n) })
  }
  return { locale, number, count, l: labels(config, {}) }
}
export type Localization = ReturnType<typeof localize>
