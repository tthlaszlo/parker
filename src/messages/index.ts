import type { consoleLabels } from './console.js'
import type { csvLabels, fileLabels } from './files.js'
import type { inlineLabels } from './inline.js'
import type { keyLabels } from './keys.js'
import type { schemaLabels } from './schema.js'
import type { sqlLabels } from './sql.js'
import type { structureLabels } from './structure.js'

const common = {
  nullable: 'Nullable',
  defaultValue: 'Default',
  foreignKey: 'Foreign key to {target}',
  showRelated: 'Show related {table} for row {row}',
  relatedRow: 'Related row in {table}',
  openTable: 'Open table',
  primaryKey: 'Primary key',
  remove: 'Remove',
  schemaSql: 'Database schema SQL',
  schemaDraft: 'Database schema',
  copySqlSchema: 'Copy schema SQL',
  openSqlSchema: 'Open as new draft',
  missingSchema: 'Table definitions unavailable.',
  clipboardDenied: 'Could not copy. Select the SQL and copy it manually.',
  openSchema: 'Open database schema',
  copySchema: 'Copy database schema',
  copied: 'Copied',
  keyBrowser: 'Keys',
  keyConsole: 'Console',
  browse: 'Tables',
  settings: 'Settings',
  tools: 'Tools',
  shortcuts: 'Keyboard shortcuts',
  reset: 'Reset studio state',
  confirmReset: 'Clear drafts, saved snippets, preferences and navigation for this studio?',
  fullscreen: 'Toggle full screen',
  diskUsage: 'Table disk usage',
  diskUsageHint: 'Includes indexes. Can be slow.',
  countRows: 'Show total row count',
  countRowsHint: 'Can be slow on large tables.',
  compact: 'Compact rows',
  compactHint: 'Fits more rows on the screen.',
  flat: 'Flat schemas',
  flatHint: 'Lists tables without schema groups.',
  reload: 'Reload database',
  selectAll: 'Select page',
  loadingTables: 'Loading tables',
  loadingColumns: 'Loading columns',
  loadingRows: 'Loading rows',
  loadingKeys: 'Loading keys',
  listingTables: 'Loading the rest of the tables…',
  waitingTables: 'Continuing when all tables are listed…',
  checkingTables: 'Checking the saved table list…',
  waitingDetails: 'Continuing when the saved table details are confirmed…',
  partialTables: 'The table list is incomplete.',
  retryTables: 'Retry table list',
  catalogStoreError: 'Catalog storage unavailable.',
  connecting: 'Preparing workspace',
  search: 'Search',
  escape: 'Close dialog',
  moveCell: 'Move between grid cells',
  rowEnds: 'First or last cell in the row',
  pageEnds: 'First or last cell on the page',
  pageCells: 'Move up or down by a screen of rows',
  editFocused: 'Edit the focused cell',
  console: 'SQL console',
  refresh: 'Refresh',
  toggleSidebar: 'Toggle sidebar',
  loading: 'Loading',
  dismiss: 'Dismiss',
  save: 'Save',
  cancel: 'Cancel',
  close: 'Close',
  edit: 'Edit',
  delete: 'Delete',
  editCell: 'Edit cell',
  copyValue: 'Copy cell value',
  copyRows: 'Copy rows',
  downloadRows: 'Download rows',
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
  viewsCount: { other: 'Views ({count})' },
  tables: { other: 'Tables ({count})' },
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
  typeof inlineLabels &
  typeof sqlLabels &
  typeof structureLabels &
  typeof schemaLabels &
  typeof keyLabels &
  typeof consoleLabels &
  typeof csvLabels &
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
