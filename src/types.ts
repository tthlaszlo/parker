import type { Labels } from './messages/index.js'

export type { Labels, PluralForms } from './messages/index.js'
export type Dialect = 'mariadb' | 'mysql' | 'postgresql' | 'redis' | 'valkey'
export type Params = unknown[] | Record<string, unknown>
export type Statement = { sql: string; params?: Params }
export type RequestBody =
  | ({ type: 'query' } & Statement)
  | { type: 'transaction'; queries: Statement[] }
  | { type: 'command'; args: string[] }
export type Result = {
  columns: (string | { name: string; type?: string })[]
  rows: unknown[][]
  rowCount?: number
}
export type QueryResult = Result | Record<string, unknown>[] | unknown[][]
export type StatementResult = { durationMs?: number; sql?: string } & (
  | { result: QueryResult; error?: never }
  | { error: { message: string }; result?: never }
)
export type BatchResult = { statementResults: StatementResult[] }
export type Options = { signal: AbortSignal; mode: 'array' | 'object' }
export type ParametersConfig = {
  style: 'qmark' | 'numbered' | 'named' | 'format' | 'custom'
  escapePercent?: boolean
  placeholder?: (index: number) => string
}
export type SnippetSnapshot = {
  folders: string[]
  snippets: { name: string; text: string }[]
  active: string
}
export type SnippetScope = { databaseId: string; dialect: Dialect }
export type CatalogScope = { databaseId: string; dialect: Dialect }
/** Schema, name and kind: `BASE TABLE`, `VIEW` or empty for anything else. */
export type CatalogTable = [schema: string, name: string, kind: string]
/** One column as the column read returned it: name, type and further metadata. */
export type CatalogColumn = (string | number | boolean | null | string[])[]
export type CatalogSnapshot = {
  version: 1
  /** Empty above 20,000 tables. */
  tables: CatalogTable[]
  last?: CatalogTable
  /** Recently opened tables, the latest first, at most 25. */
  columns: { schema: string; name: string; rows: CatalogColumn[] }[]
}
export interface Config {
  /** Keeps the table list and column details, which may be confidential, between visits. */
  catalogStore?: {
    load(scope: CatalogScope): CatalogSnapshot | undefined | Promise<CatalogSnapshot | undefined>
    save(scope: CatalogScope, snapshot: CatalogSnapshot): void | Promise<void>
  }
  snippetStore?: {
    load(scope: SnippetScope): SnippetSnapshot | undefined
    save(scope: SnippetScope, data: SnippetSnapshot): void
  }
  dialect: Dialect
  databaseId?: string
  endpoint?: string
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>)
  queryFn?: (sql: string, params: Params, options: Options) => Promise<QueryResult | BatchResult>
  transactionFn?: (queries: Statement[], options: Options) => Promise<unknown[]>
  commandFn?: (args: string[], options: Options) => Promise<unknown>
  openExport?: (filename: string, signal: AbortSignal) => Promise<WritableStream<Uint8Array>>
  parameters?: ParametersConfig
  features?: Partial<
    Record<
      | 'readOnly'
      | 'schemaReadOnly'
      | 'console'
      | 'schemaEditor'
      | 'export'
      | 'import'
      | 'snippets'
      // On unless false: reads the columns of visible tables ahead of opening them.
      | 'columnPreload',
      boolean
    >
  >
  keySeparator?: string
  pageSize?: number
  batchSizes?: Partial<Record<'tables' | 'views' | 'columns' | 'indexes' | 'pks' | 'fks', number>>
  theme?: { mode?: 'auto' | 'light' | 'dark'; accentColor?: string; borderRadius?: string }
  cssVariables?: Record<string, string>
  locale?: string
  labels?: Labels
  keepAlive?: boolean
  onEvent?: (event: string, data?: unknown) => void
  onError?: (error: Error, context: { operation: string }) => void
}
