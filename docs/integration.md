# Integrating Parker

Import the browser module once, then set the element's `config` property. A stable `databaseId` distinguishes connections. Reassign the configuration when switching the active database. This cancels pending requests, and a change of dialect, endpoint or database ID clears session state.

## HTTP protocol v1

Parker sends JSON via POST to the configured endpoint. Set `headers` to a header object or a function that returns headers, optionally asynchronously. The host resolves the optional database ID in the context of the authenticated session.

A single SQL request looks like this.

```json
{
  "version": 1,
  "databaseId": "inventory",
  "type": "query",
  "sql": "SELECT id, name FROM products WHERE id = $1",
  "params": [42]
}
```

Return an HTTP success status and a JSON envelope. Ordered rows preserve duplicate column labels. Pass exact decimals, large integers and timestamps as strings when precision matters. Encode binary data in your adapter before returning JSON.

```json
{
  "ok": true,
  "result": {
    "columns": [{ "name": "id", "type": "integer" }, "name"],
    "rows": [[42, "Notebook"]],
    "rowCount": 1
  }
}
```

For writes, set `rowCount` to the number of rows the statement matched. Parker treats a reported 0 for an UPDATE or DELETE as a missing row: the record form keeps its draft and a delete lists how many records were not found. Configure drivers that count only modified rows to report matched rows, otherwise saving an unchanged value looks like a failure. Never return a constant 0. Omit `rowCount` if the driver cannot provide it. Parker then cannot detect a write that matched no row.

Object rows and positional rows are also supported. Preserve SELECT order for positional rows and metadata aliases for object rows. Return an empty array for statements without results. Preserve the requested page size, including the extra row used to detect the next page. Reject oversized requests explicitly.

Multi-row changes use one transaction request. Execute the statements on a single connection, roll back on failure and return an ordered array of results. An unsupported transaction should fail before the first write.

```json
{
  "version": 1,
  "databaseId": "inventory",
  "type": "transaction",
  "queries": [
    { "sql": "INSERT INTO products (name) VALUES (?)", "params": ["Notebook"] },
    { "sql": "INSERT INTO products (name) VALUES (?)", "params": ["Pencil"] }
  ]
}
```

Redis and Valkey accept one argument array. Return the native JSON-compatible reply in `result`, for example `{"ok":true,"result":["0",["app:theme"]]}` for a completed scan.

```json
{
  "version": 1,
  "databaseId": "cache",
  "type": "command",
  "args": ["SCAN", "0", "MATCH", "app:*", "COUNT", "100"]
}
```

### Key commands

The key browser sends these commands. A host that restricts commands has to allow those for the actions it offers. Reading uses `SCAN`, `TYPE`, `TTL`, `GET`, `HSCAN`, `SSCAN`, `LRANGE`, `ZRANGE` with `WITHSCORES` and `XRANGE`. In a writable workspace, showing a list also sends `LLEN` and fails without it.

| Action                                                                | Commands                           |
| --------------------------------------------------------------------- | ---------------------------------- |
| New string, edit string                                               | `SET`                              |
| Expiry                                                                | `EXPIRE`, `PERSIST`                |
| Rename and delete a key                                               | `RENAMENX`, `DEL`                  |
| Add a list element or stream entry                                    | `RPUSHX`, `XADD` with `NOMKSTREAM` |
| Add a hash field, set member or sorted set member                     | `EVAL`                             |
| Delete a set member or stream entry                                   | `SREM`, `XDEL`                     |
| Edit an entry; delete a hash field, list element or sorted set member | `EVAL`                             |

The console sends whatever you enter in it.

Adding never creates a key, so an expired or deleted one stays gone, and it replaces no field or member. `EVAL` checks the key and the entry, or compares the entry with what was read, and writes in one atomic step, which single commands cannot do. Its [scripts](../src/features/key-scripts.ts) are fixed text with one key in `KEYS`, and take every value from `ARGV`. They run `EXISTS`, `HEXISTS`, `HGET`, `HSET`, `HDEL`, `HPEXPIRETIME`, `HPEXPIREAT`, `LLEN`, `LINDEX`, `LSET`, `LREM`, `SISMEMBER`, `SADD`, `SREM`, `ZSCORE`, `ZADD` and `ZREM`, so an ACL must allow these too. Grant all of them together. A script stops at a refused command and does not undo its earlier writes, so a script with a second writing command first runs it where it changes nothing, and a refusal leaves the key as it was. `HPEXPIRETIME` and `HPEXPIREAT` restore a field expiry after `HSET`; servers that do not know them, such as Valkey 8.1, have none to restore. If `EVAL` is refused, the editor keeps the draft and shows the error of the host. Return replies of the scripts as they are: `ok`, `missing`, `changed`, `exists` or `score`.

Values travel as JSON strings, so bytes that are not UTF-8 cannot be preserved. Return them decoded with replacement characters and Parker leaves those entries unchanged. Return sorted set scores as strings: JSON has no number for `inf`.

Use `{"ok":false,"error":{"code":"QUERY_FAILED","message":"Unknown column"}}` for execution errors. The UI displays the message. Non-success HTTP responses surface their status. Exclude credentials and internal details from errors.

## Callback mode

The matching callback overrides HTTP for its operation. Return the result directly and throw an Error on failure. Forward the signal to the host transport. Cancelling a browser request does not guarantee cancellation or rollback on the database.

```ts
studio.config = {
  dialect: 'mariadb',
  databaseId: 'catalog',
  parameters: { style: 'format', escapePercent: true },
  queryFn: (sql, params, { signal }) => client.query(sql, params, { signal }),
  transactionFn: (queries, { signal }) => client.transaction(queries, { signal }),
}
```

For Redis or Valkey, implement `commandFn(args, { signal })`. Set `keySeparator` to a delimiter for nested prefixes or an empty string for a flat list.

| Parameter style | Generated SQL placeholders                  |
| --------------- | ------------------------------------------- |
| qmark           | `?`                                         |
| numbered        | `$1`, `$2`                                  |
| format          | `%s`                                        |
| named           | `:p1`, `:p2` with an object of values       |
| custom          | `placeholder(index)` with a one-based index |

With `style: 'format'` and `escapePercent: true`, Parker doubles literal percent signs in generated SQL only when binding parameters. For example, editing a table called `stock%s` produces this statement and separate values.

```json
{
  "sql": "UPDATE `main`.`stock%%s` SET `note` = %s WHERE `id` = %s",
  "params": ["O'Brien 50% %s", 1]
}
```

The host's parameter binder must interpret `%%` as one percent sign and `%s` as a placeholder in a single pass. Pass the values through unchanged. For generated statements with no parameters, skip format processing so the table name stays `stock%s`. The console sends SQL as entered with the parameters supplied in the JSON field.

### Mapping an existing API

Suppose a host accepts one `command` or an atomic `batch` of commands at a database-specific URL. Each command has `text` and `values`. Successful responses wrap results in `data`, and failures return an HTTP error with a display-safe `message`. The following frontend adapter handles both operations.

```ts
function connect(databaseId: string) {
  const url = '/api/inventory/' + encodeURIComponent(databaseId)
  async function post(body: unknown, signal: AbortSignal) {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    })
    const payload = await response.json()
    if (!response.ok) throw new Error(payload.message ?? 'Request failed')
    return payload.data
  }

  studio.config = {
    databaseId,
    dialect: 'mariadb',
    parameters: { style: 'format', escapePercent: true },
    queryFn: (text, values, { signal }) => post({ command: { text, values } }, signal),
    transactionFn: (queries, { signal }) => {
      const batch = queries.map(({ sql, params }) => ({ text: sql, values: params ?? [] }))
      return post({ batch }, signal)
    },
  }
}

connect('current')
```

For a query, unwrap object rows such as `[{"id":1,"note":"spare"}]`, positional rows such as `[[1,"spare"]]` in SELECT order, or a structured result such as `{"columns":["id","note"],"rows":[[1,"spare"]]}`. For a batch, return one result per statement in order. The host must roll back the entire batch on failure. Reject the callback once so Parker displays the error and calls `onError`. Never retry writes automatically.

Call `connect` again with a distinct ID when changing databases. Each callback captures its own URL. Parker aborts the old signal and discards late results even if the host finishes a pending read. The [browser integration test](../tests/host.spec.ts) exercises this mapping with synthetic data.

## Host bindings

Use the built module on the client. All bindings below assume the module has loaded before rendering and `config` contains the host settings.

- **React 19** · Render `<parker-studio config={config} />`. For the installed package, use `import '@tthlaszlo/db-studio'` to register the element and `import type {} from '@tthlaszlo/db-studio/react'` to augment JSX with `@types/react` 19. The React subpath only supplies types.
- **Vue** · Register the tag in `compilerOptions.isCustomElement` and use `<parker-studio :config.prop="config" />`.
- **Angular** · Enable `CUSTOM_ELEMENTS_SCHEMA` and use `<parker-studio [config]="config"></parker-studio>`.
- **Svelte** · Use `<parker-studio bind:this={studio}></parker-studio>` and assign `studio.config = config` on mount.

## Field editors

The column query returns the existing `field`, `dtype`, `nullable`, `default_value` and `pk` fields followed by `native_type`, `automatic`, `enum_values` and `reference_info`. Hosts that emulate the catalog can return these extra fields in projection order. Use 1 for automatically generated columns, a JSON string array for enum labels and a JSON triple of schema, table and column names for a single-column foreign key. Missing metadata falls back to the reported data type. Generated fields are excluded from writes.

The Data grid marks single-column foreign keys with a link icon. Use the link beside a non-null value to preview the referenced row, including in read-only mode. Opening a preview sends one parameterized `SELECT *` filtered by the target key with `LIMIT 1`. Return named rows or supply column names with array rows for descriptive headers. The host must enforce access to the target table and its columns. Closing the preview or opening another cancels the pending request. **Open table** navigates to the target when present in the catalog. Composite keys are excluded from this preview.

Opening a relationship picker reads the first available `name`, `title`, `label` or `display_name` column in table order. Without a caption it displays the key. Searches match literal text in either field and show 20 records per page. Only the key is bound on save. Composite references use separate inputs. Restrict catalog and related table access in the host. Editing or duplicating a row with a primary key can fetch hidden columns by that key.

Pass decimal and large integer values as strings. Boolean controls bind `1` or `0` as text, including for MySQL-family `tinyint(1)`. Timestamp-with-time-zone inputs use UTC. Supply raw JSON text to preserve numeric precision. A server reporting JSON as plain text gets a multiline editor. PostgreSQL array controls accept one-dimensional scalar arrays from the host and bind an escaped array literal. Unknown types use a text input in the record form and a multiline editor inline. A boolean column holding a number other than 0 or 1 falls back to text. Database constraints remain authoritative.

## Table structure

Opening **Structure** on a table loads columns, constraints, indexes and incoming foreign keys through the configured transport. Return the selected aliases or positional values in order. Parker sends the reads for all sections at once, at most six per visit, and fills each section when its own answer arrives. Allow concurrent reads in your adapter, or queue them there: a single PostgreSQL connection does not accept overlapping queries. A large section still loads its batches one after another. A failed section reports through onError with operation `structure`. Other sections remain available. Click a column name to copy it or a table under **Referenced by** to browse it.

- PostgreSQL reads `pg_catalog` and also displays row security and policies. The DDL preview reconstructs visible columns, named constraints and standalone indexes. It omits policies, grants, partitioning and storage settings.
- MySQL 8.4 and MariaDB 11.4 read `information_schema` and display the server's `SHOW CREATE TABLE` result. If your adapter filters statements, allow this read for authorized tables. Return the table name and definition in the native two-column result.
- MariaDB opens every table of a database to find incoming foreign keys in it. **Referenced by** therefore searches only the database of the open table and says so. **Search other databases** adds references from the other databases visible to the account, which opens all their tables and can be slow on large servers. With more than 1,000 tables in the current database, the first search waits for **Find references** too. Both searches bind the referenced schema and table first, like MySQL, and then the current schema again. Other metadata reads also name the table explicitly, so the same value can appear several times in the parameters. MySQL and PostgreSQL always search completely.

Parker never executes the displayed DDL. Views retain on-demand index and foreign key lookup.

## Visual schema editor

Select **Create table** in the sidebar. Parker uses the selected object's schema or the connection default in an empty catalog. In **Structure**, choose **Alter table** to add columns, to change, rename or drop one existing column, or to create and drop indexes and constraints. Mark multiple columns as primary to define a composite key. Key columns cannot be nullable. Adding a key is available only on a table without one.

Edit **Table name** and choose **Rename table only**, or combine a rename with another change. Preview lists the rename first and uses the new name for the next statement. Confirmation sends each statement separately in order, stopping on failure. This is not atomic. If the second statement fails, close the error dialog to refresh the renamed table. Check the schema before submitting another change.

For a new column, enter a **Generated expression** such as `quantity * 2`. Combine existing or earlier regular columns (ASCII identifiers starting with a letter or underscore) and unsigned decimal numbers with `+`, `-`, `*` or `/` within 256 characters. Leave the default blank, select Nullable and clear Primary key. PostgreSQL uses STORED and MySQL and MariaDB use VIRTUAL. The server checks type compatibility and version support.

Choose **Alter table → Change → Change column** to change the type, **Nullable** or the default of one column. The form reads the column from the server, and Preview lists only what differs. Without a difference, there is no statement. **Keep current** leaves the exact type, such as `varchar(80)`, `numeric(12,2)`, an enum, an array, a domain or an unsigned integer. Choosing another type uses the editor's list, so lengths, precision, `unsigned` and enum values come from the new type.

A new default follows the rules below for the current or the chosen type, except that an empty **New default value** sets an empty string on a `VARCHAR` or `CHAR` column, and on a PostgreSQL `TEXT` column. Numeric, text, boolean, date, timestamp and UUID columns accept one; other types, such as enums, arrays and JSON, can only keep or drop theirs. A changed type and a new `NOT NULL` on MySQL or MariaDB require acknowledging data loss: the server converts every stored value and a kept default, may round or truncate them, and outside strict SQL mode replaces NULL with a value such as 0 or an empty string.

PostgreSQL sends one atomic `ALTER TABLE` with `TYPE`, `SET` or `DROP NOT NULL` and `SET` or `DROP DEFAULT` as needed. There is no `USING` expression: the server refuses types it cannot convert by assignment, such as text to integer, and nothing changes. A kept default is cast to the new type, which can round it, or the server refuses it; with a new default, the old one is dropped first. A collation other than the database's default is restated for `VARCHAR` and `TEXT`. PostgreSQL resets the storage and compression settings of a column whose type changes, and the target set with `ALTER STATISTICS ... SET STATISTICS` on extended statistics that use it. The sequence of a `serial` column keeps its integer limit after a change to `BIGINT`; raise it with `ALTER SEQUENCE ... AS bigint`. A new or dropped default also reaches partitions and child tables, so Parker refuses it when one of them has its own default for the column.

MySQL and MariaDB replace the whole column definition with `MODIFY COLUMN`, so Parker restates it from `SHOW CREATE TABLE`, including character set and collation, default, `AUTO_INCREMENT`, `ON UPDATE`, comment, visibility and MariaDB column checks. Character set and collation apply to text types only. A nullable column without a default gains `DEFAULT NULL`, and `NOT NULL` removes that default; dropping the default of a nullable column sets `DEFAULT NULL`, because the column would otherwise require a value. A change of the default alone uses `ALTER COLUMN`, except where that would fail or lose something: `CURRENT_TIMESTAMP` on MySQL, dropping the default of a nullable MySQL `TEXT`, `BLOB`, JSON or spatial column, and replacing a `CURRENT_TIMESTAMP` default on MariaDB. `CURRENT_TIMESTAMP` takes the column's precision.

Parker refuses every change of a MySQL or MariaDB column when it cannot restate the definition: unknown attributes, such as `WITHOUT SYSTEM VERSIONING` or engine options, quoted text the connection could alter (`NO_BACKSLASH_ESCAPES` with backslashes, a `character_set_results` other than `utf8mb4` with `?`, control characters or non-ASCII binary defaults), and the SQL modes `NO_FIELD_OPTIONS`, `MYSQL323`, `MYSQL40` and those that include them, which hide attributes. `SHOW CREATE TABLE` can also print 4-byte characters, such as emoji, as `?`. When a `?` occurs in the type (such as enum labels) or default of a column whose character set has such characters or that has none, or in any expression default or column check, Parker only changes or drops the default with `ALTER COLUMN` and refuses changes that need `MODIFY COLUMN`, even if the `?` is genuine. Comments are not affected. While `explicit_defaults_for_timestamp` is off (the MariaDB 10.6 default), it also refuses to leave a `NOT NULL` timestamp without a default. MariaDB gives a `NOT NULL` date and time column with `ON UPDATE` and no default a zero date in `MODIFY COLUMN`, so such a change, including dropping its `CURRENT_TIMESTAMP` default, is refused too. MariaDB 10.6 adds `DEFAULT ''` to a `TEXT COMPRESSED` column that is made `NOT NULL`. A definition Parker cannot read at all, for example with `ANSI_QUOTES` or with `sql_quote_show_create` off, blocks changes and drops.

Generated columns cannot be changed. Identity, serial and `AUTO_INCREMENT` columns only change between `INTEGER` and `BIGINT`, and primary key columns stay `NOT NULL`. Other restrictions, such as foreign keys or views that depend on a type, come from the server, and the form keeps your input.

**Drop column** requires acknowledging permanent data loss and never adds `CASCADE`. The review names the indexes and constraints of the column that go with it, and on PostgreSQL also extended statistics and owned sequences, including those of partitions and child tables. Parker refuses to drop primary key columns, including `INCLUDE` columns of the key, columns that share an index or constraint with others (through its columns, `INCLUDE` list, expressions or predicate), because the server would remove or narrow it, and the only column of a PostgreSQL table. The server refuses other dependencies, such as incoming foreign keys and, on PostgreSQL, views. MySQL and MariaDB let views, triggers and routines that use the column fail later.

Parker reads the column again when you confirm and sends nothing if it changed; review it again then. This cannot exclude a change between that read and the statement. Hosts that restrict queries must allow these reads of `pg_catalog`, which use `WITH RECURSIVE`, or `SHOW CREATE TABLE`, `information_schema` and the session variables `sql_mode`, `explicit_defaults_for_timestamp`, `character_set_results` and `sql_quote_show_create`.

For existing columns, choose **Alter table → Change → Add constraint**. PostgreSQL, MySQL and MariaDB assign the constraint name. Use a server version that enforces the selected constraint.

- **PRIMARY KEY** and **UNIQUE** use the index editor's ordered column picker. A second primary key is disabled.
- **FOREIGN KEY** matches local and referenced columns by position. Choose a table (including the current table) and the same number of columns on each side. Changing tables clears the referenced selection. The server checks compatible types and referenced keys.
- **CHECK** compares columns with a number, a text value or another column using `=`, `<>`, `<`, `<=`, `>` or `>=`, or tests them with `IS NULL` and `IS NOT NULL`. **Add condition** combines several comparisons, all with `AND` or all with `OR`. A check also passes when it evaluates to `NULL`, for example when a compared column is `NULL`. PostgreSQL resolves date words such as `today` once, when the check is created. Numbers have up to 30 digits on each side of the decimal point and an optional leading minus. Text follows the rules of text defaults below (up to 255 characters, no backslashes or control characters) and, on MySQL and MariaDB, uses basic multilingual plane characters only. MySQL and MariaDB convert mismatched types instead of refusing them. Free-form SQL is unavailable.

MySQL and MariaDB store text altered, without an error, when the client character set of the connection cannot carry it: over `latin1`, `Győr` becomes `Gy?r`. Before sending a change with quoted text outside ASCII, such as a default, a check or a view condition, Parker reads `@@SESSION.character_set_client` and refuses unless it is a UTF-8 set (`utf8mb4` for characters such as emoji), even for characters the other set could carry.

**On delete** and **On update** of a foreign key offer `NO ACTION` (the default, which adds no clause), `RESTRICT`, `CASCADE`, `SET NULL` and, on PostgreSQL only, `SET DEFAULT`: InnoDB refuses it or silently leaves it out. InnoDB treats `ON UPDATE CASCADE` of a foreign key to its own table like `RESTRICT`, and MyISAM and other engines without foreign keys silently discard the whole foreign key. With `CASCADE`, deleting or updating a referenced row later also deletes or changes rows of this table. Before `SET NULL`, `SET DEFAULT` or `ON UPDATE CASCADE`, Parker reads the columns and refuses `SET NULL` on a `NOT NULL` column, `SET DEFAULT` on a `NOT NULL` column without a default, and any action that assigns a generated column. Those reads are repeated on confirmation. The server refuses other combinations, such as actions on a column that a generated column reads.

Review the generated ALTER TABLE statement. **Back to form** preserves the draft. **Cancel** discards it. **Confirm change** sends the statement once and refreshes the catalog on success.

In **Structure**, **Drop table** removes the selected base table and its rows. **Truncate table** clears its rows and retains the definition. Both require schema editing permissions and host authorization. Review the qualified SQL, acknowledge permanent data loss and choose **Confirm change**. PostgreSQL uses TRUNCATE TABLE ONLY to exclude descendants. Neither action requests CASCADE. Cancel sends no write. Success refreshes the catalog and data, selecting the first remaining object after a drop. After an error, verify the server state before starting again. Parker never retries automatically.

In the catalog, check base tables to see the selected count and choose **Truncate** or **Drop**. The same permissions apply. Search and filters keep hidden selections. Review every target and statement before confirming. **Cancel** retains the selection. **Clear selection**, a catalog refresh or a connection change clears it. Save or discard pending row edits first.

Parker sends one statement at a time in selection order. The operation is not atomic. On the first error, Parker stops, reports the completed count and failed target, and refreshes the catalog when you close the dialog. Earlier writes may persist. Switching connections cancels pending work but cannot undo statements already accepted by the server.

For an index, choose **Alter table → Change → Create index**. Enter the index name and add existing columns one at a time. Use **Move up**, **Move down** or **Remove** to adjust the indexed columns, and check **Unique** for `CREATE UNIQUE INDEX`, which fails on existing duplicates. **Preview SQL** shows the exact order. Cancel discards the draft. Confirming sends one statement and refreshes the catalog. Reopen **Structure → Indexes** to inspect the result.

**Drop index** and **Drop constraint** read the table's indexes or keys and checks when chosen. The review names what is removed, needs an acknowledgement and never uses `CASCADE`. On confirmation, Parker reads the list again and sends nothing if the chosen object changed. This cannot exclude a change between that read and the statement. Without a primary key, rows can no longer be edited or deleted in Parker.

On PostgreSQL, **Drop constraint** covers primary key, unique, foreign key, check and exclusion constraints, and **Drop index** sends `DROP INDEX` with the schema. An index that belongs to a constraint is dropped with the constraint, and inherited constraints and partition indexes at their parent. The review names partitions and child tables that lose the object too, a primary key or index used for replica identity, and an index used by `CLUSTER`, also when only a partition uses it that way. The server refuses to drop keys that foreign keys or views depend on. `NOT NULL` is changed under **Change column**.

MySQL and MariaDB names are read from `SHOW CREATE TABLE`, and each kind has its own clause: `DROP PRIMARY KEY`, `DROP FOREIGN KEY`, `DROP INDEX` (also for unique keys) and `DROP CHECK` on MySQL or `DROP CONSTRAINT` on MariaDB. MariaDB checks written on a column have no name of their own and are not listed; change them with SQL. Dropping a foreign key keeps the index on its columns. The server refuses to drop the last key of an `AUTO_INCREMENT` column, and an index that a foreign key needs unless another index can serve it. MariaDB, and MySQL with `restrict_fk_on_non_standard_key` off, can then move the foreign key to an index that is not unique, so the review names foreign keys of the current database that may be using the index; those of other databases are not searched, and on MariaDB every review of a primary or unique key says so. Without a primary key, InnoDB orders rows by the first unique key over `NOT NULL` columns, and the review says when that key is dropped. Parker refuses a name with `?` when `character_set_results` is not a UTF-8 set. It cannot read the list when `SHOW CREATE TABLE` does not quote names with backticks, as with `ANSI_QUOTES` or with `sql_quote_show_create` off, so nothing can be dropped then.

Hosts that restrict queries must allow `SHOW CREATE TABLE`, the `information_schema` reads of `columns` and `referential_constraints`, `SELECT @@SESSION.character_set_results` and `SELECT @@SESSION.character_set_client`, or the `pg_catalog` reads, which use `WITH RECURSIVE` and `pg_publication_tables`.

Choose a type from the dialect's list. Leave a default empty to omit it. Use signed integers, decimals with up to ten whole digits and two fractional digits, true or false, ISO dates, UUIDs or unquoted text as appropriate. Timestamp and datetime defaults accept CURRENT_TIMESTAMP. For MySQL and MariaDB, use VARCHAR for text keys and text defaults. Parker validates defaults and quotes text directly in the definition because these statements cannot bind stored defaults. Backslashes and control characters are unsupported in text defaults. Arbitrary expressions are unavailable.

**Create view** projects columns from one source. Conditions use AND, including on omitted columns. Changing source clears conditions. Stored DDL uses quoted string constants (up to 255 characters, no backslashes or control characters). The database determines type conversion. PostgreSQL uses owner permissions. MySQL and MariaDB use SQL SECURITY INVOKER.

**Alter view** loads the stored SELECT from PostgreSQL catalogs or information_schema.VIEWS. Editing requires console access and a readable definition. PostgreSQL uses CREATE OR REPLACE and leaves column compatibility checks to the server. Custom PostgreSQL view options and MySQL-family CHECK OPTION block editing. MySQL uses CREATE OR REPLACE and MariaDB uses ALTER, both with the existing security mode and the executing account as definer. Review the previous definition, filters and visibility before confirming. Concurrent changes can overwrite one another. No automatic drop or retry occurs.

Treat SQL editing as trusted console access. Only one SELECT is accepted, without semicolons or block comments. Enforce privileges and single-statement execution on the server.

**Preview SQL** shows the statement as text. Go back to edit it or cancel without writing. **Confirm change** sends that statement once through the existing query transport. Errors leave the form open with its values intact. After success Parker reloads the catalog and column metadata, clears filters for the target and selects it. If a response is lost, check the database before submitting another change.

The editor loads on demand and works with `features.console: false`. Hide it with `features.schemaEditor: false`, `features.schemaReadOnly: true` or `features.readOnly: true`. Disabling the editor alone leaves any enabled SQL console available.

## Localization

Set `locale` to a BCP 47 language tag and pass your translations in `labels`. The locale sets the workspace language, number formatting, search case mapping and plural rules. Invalid or unsupported tags fall back to `en`. Parker includes English defaults. Your application supplies any other language and can load its dictionary on demand. Assign a new config to change languages for one instance.

```ts
import type { Labels } from './parker/index.js'

const labels = {
  browse: 'Explore',
  searchTables: 'Find a table',
  selectRow: 'Select record {row}',
  selected: { one: '{count} record selected', other: '{count} records selected' },
  noRows: 'No matching records',
  invalidDefault: 'Check the default for {type}.',
} satisfies Labels

studio.config = { ...config, locale: 'en-GB', labels }
```

The [message dictionaries](../src/messages) list the keys and English templates for the workspace, SQL, schema forms, keys, console and file tools. Use the same named placeholders in any order. For example, `rowRange` accepts `{first}` and `{last}`. Labels and substitutions render as plain text. Database names, values, commands, SQL, host errors and cursor tokens retain their original text. The browser controls native file picker text.

Use `{count}` in `tables`, `viewsCount`, `keys`, `activeFilters`, `hiddenColumns`, `selected`, `confirmDelete`, `exportRows`, `exportProgress`, `importRows` and `expiry`. Each accepts a single template or a `PluralForms` object with any of `zero`, `one`, `two`, `few`, `many` and `other`. Parker selects the cardinal form with `Intl.PluralRules`, then tries `other`, then the English form for the count. The number itself always uses the instance's `Intl.NumberFormat`. The original `browse`, `console` and `refresh` overrides still work.

## Streaming exports

**Selected rows** is the default when rows are checked. **Current rows** always includes the entire grid page or console result in display order. Console selections belong to individual statement tabs and reset on rerun. Empty console results disable Export.

Selected table rows can also be copied as TSV, CSV or JSON and downloaded as CSV, JSON or XLSX straight from the selection bar, with the same rules. TSV separates fields with tabs and quotes only those containing tabs, quotes or line breaks. Set `features.export` to false to hide these buttons too.

In Export, **Copy JSON** writes a compact array of objects keyed by column name (last value wins for duplicate names). **Copy CSV** quotes headers and text, doubles embedded quotes, escapes formula prefixes and separates records with CRLF without a trailing newline. NULL is an unquoted blank and empty text is `""`. Both use browser clipboard permission and only support rows in memory.

For downloads, **All filtered rows** starts at offset zero and requests 500 rows at a time. Parker keeps the visible columns, filters and sort order from the start of the export, including primary keys as sort tie-breakers. Use a unique order and stable source data to avoid missing or repeated rows during offset pagination. These reads do not create a database snapshot.

CSV and JSON are written as UTF-8. CSV has one header, CRLF separators, empty fields for nulls and spreadsheet formula escaping. JSON keeps the `{ "columns": [...], "rows": [...] }` structure. Parker waits for each write before fetching more rows. Memory use depends on the size of one batch, including any large cells, and the destination's buffering. The cancel button shows the number of processed rows. Cancellation signals pending reads and aborts the stream. An error is reported through the usual alert and `onError`. Start another export to retry.

In a top-level page with `showSaveFilePicker`, choose a file to stream directly to disk. Dismissing the picker cancels the export. In frames and browsers without that API, Parker buffers up to 16 MiB for a regular download. Larger files require a streaming destination or narrower filters.

To choose the destination yourself, set `openExport(filename, signal)`. It takes precedence over the picker and download fallback for CSV and JSON. Return a promise for a fresh, unlocked `WritableStream<Uint8Array>`. For example, an app that already has permission to write a directory can use its handle.

```ts
import type { Config } from './parker/index.js'

function exportTo(directory: FileSystemDirectoryHandle): NonNullable<Config['openExport']> {
  return async (filename, signal) => {
    const file = await directory.getFileHandle(filename, { create: true })
    signal.throwIfAborted()
    return file.createWritable()
  }
}
```

The suggested names are `export.csv` and `export.json`. Closing the example stream replaces the destination file. For custom streams, honor the signal during pending operations, commit on close and discard partial output on abort or write failure.

XLSX uses a separate download with text cells. Parker limits the uncompressed worksheet XML to 8 MiB including the header, markup and escaped text. Each sheet supports up to 16,384 columns and each cell up to 32,767 UTF-16 code units. An oversized export stops without downloading a partial workbook.

## Controls and limits

- Set `features.readOnly` to hide mutations and the console. `schemaReadOnly` retains row editing and hides schema operations and unrestricted console access. Enforce all permissions on the server.
- `pageSize` defaults to 50 and initializes each table's limit (1–100,000). Click the row range to set the limit and zero-based offset (0–9,007,199,254,640,991), both integers. Sorting and filtering reset the offset. **Refresh data** rereads the current page with its filters and sort. **Refresh schema** reloads the catalog and reopens the table with the host page size. Columns are read when a table is first opened, or ahead of that for tables visible in the sidebar, and kept in memory for up to 200 tables, the least recently used going first.
- **Show total row count** under **Settings** is off by default, because counting can be slow on large tables, and lasts for the session. When it is on and more rows follow the page, one parameterized `SELECT COUNT(*)` with the same filters runs after the rows and fills in the total next to the range. It never holds back the rows, and paging and sorting reuse its result. Changing the filters, refreshing, saving or leaving the table aborts it or counts again. A failed count shows `?` with the message as a tooltip and is not passed to `onError`. Hosts should stop the statement when the signal aborts.

  The table list and these columns stay in memory while the element keeps its connection, so returning from the console shows the sidebar at once and requests only rows. A list still loading keeps loading while the console is open. **Refresh schema**, the schema editor, CSV table creation, the disk usage setting, `refresh()`, `reset()`, a new `config` and disconnecting without `keepAlive` load both again. A failed table read loads only the columns of that table again, and if it has none left, the list too. Running anything in the console loads both again, unless every statement starts with SELECT, SHOW, EXPLAIN, DESCRIBE, DESC, VALUES, TABLE, INSERT, UPDATE or DELETE. SELECT INTO, EXPLAIN ANALYZE, MySQL executable comments and most semicolons inside strings or comments count as changes too. If the console is closed on such a statement, the server may still finish it, so the list read next is used for one visit only. Parker does not look into functions or triggers, and it cannot see changes made by other clients, or by a statement that finishes even later: choose **Refresh schema** then.

  Metadata batches use `batchSizes.tables`, `columns`, `indexes` and `fks`. The first catalog page holds 250 tables and the following ones 100,000, because servers list the whole catalog for every page. Set `batchSizes.tables` to use a fixed page size if your host limits rows or response size. Views and primary keys are included in table and column discovery. The SQL editor completes table names, matching anywhere in the name up to 2,000 distinct names. Above that it matches the start of the name, ignoring case, and lists up to 100 matches. Columns of the open table are completed at any size.
- The sidebar is usable as soon as the first catalog page arrives. The rest loads in the background while a status line says that the list is incomplete. Schema summaries, schema SQL, schema forms that list tables and history entries outside the listed pages wait for it, and the status line says so. If it fails, the listed tables stay, `onError` receives the failure once and **Retry table list** starts over, as does the next action that needs every table. `ready` fires when the first table's rows are shown, which can be before the list is complete. If another table is picked first, it can fire while that one is loading.
- To show the first table sooner, its columns are read while the catalog loads. For the first opened table the column statement picks the table with a subquery over `information_schema.tables` and returns two more fields, `owner_schema` and `owner_name`. The last opened table is read by name. If the first page did not list it, a catalog query filtered to that schema and name confirms it and is sent along with the first page. The adapter therefore receives up to three concurrent reads. Hosts may reject or ignore these reads: Parker then falls back to the ordinary ones without reporting an error.
- To open further tables in one round trip, the columns of the tables visible in the sidebar are read in the background once the first rows are shown, and again after scrolling or searching pauses. One read covers at most 25 tables, as one `SELECT` over a `UNION ALL` of per-table column statements that also return `owner_schema`, `owner_name`, `column_position` and `column_total`. Only one runs at a time, none starts while a table is loading, and at most 100 tables are read until the schema is loaded again. Leaving the view cancels it, and so does opening a table it does not cover. The cancelled tables may be read again. These entries never push opened tables out of the 200 kept in memory. Tables with `batchSizes.columns` or more columns are left to the normal read. Opening a table whose columns are still on the way also reads them normally and uses whichever answers first. Nothing is read for a sidebar that is collapsed or outside the viewport, or for a hidden document. The statement uses a window function, so servers without them, such as MySQL 5.7, do not benefit. If a read fails or returns anything unexpected, nothing is reported and no more are sent until `reset()` or a new connection. Set `features.columnPreload` to `false` to turn this off, for example to spare the database or if the host limits which statements it accepts.
- Use `onEvent` for ready and saved events, and `onError` to handle failures. Keep `keepAlive` off unless your framework temporarily detaches the element.
- Filters, history and snippets are held in memory by default. Disconnecting normally aborts requests. Call `reset()` to discard session data. The table list and column details persist only through a [`catalogStore`](#stored-catalog).
- Existing-table CSV import accepts up to 1,000 data rows and 5 MB with a matching header. Values are strings.
- Use Next batch to page through collection entries. Enter commands as JSON arrays such as `["GET","app:theme"]`.

## Create from CSV

Choose **Create table → Create from CSV** in a writable SQL workspace with schema editing and import enabled. Both `readOnly` and `schemaReadOnly` block this action. Enforce CREATE and INSERT privileges at the endpoint. The parser loads on demand. Files are limited to 5 MB, 1,000 data rows and 1,000 columns.

Edit the suggested filename stem and check the first 20 rows. Choose UTF-8, Windows-1252 or UTF-16LE, header mode, comma, semicolon, tab or pipe, and doubled or backslash-escaped quotes. Blank headers and extra fields get positional names such as `column_3`. Width warnings compare rows to the first record. Missing fields bind NULL. Explicit empty fields stay empty strings. Canonical signed 32-bit integers infer INTEGER across all present values. Other columns use TEXT.

Review the CREATE statement and parameterized INSERT template for the active schema (connection default for an empty catalog). Confirmation sends CREATE once and then one request per row. Cancel stops after the current request. The counter shows confirmed inserts. A failed request may have committed, so inspect the database before resuming manually. Parker never retries writes or removes the table. Use **Open table** after confirmed creation to reload the catalog.

## Workspace requests and state

Opening a PostgreSQL sidebar group loads its metadata from `pg_catalog` on demand. The groups cover enum labels, non-system role names and login flags, and policy names and commands. The host can restrict catalog queries. Opening the schema summary reads columns for the remaining tables and views sequentially. Copying that JSON requires clipboard access.

**Tools → Database schema SQL** reads the current catalog's tables sequentially. PostgreSQL uses the Structure preview queries for columns, constraints and standalone indexes. MySQL and MariaDB use SHOW CREATE TABLE with inline indexes. Views and row data are excluded. Review dependencies and table order before use. This preview omits objects such as sequences, roles and policies. Missing table definitions stop the export. If clipboard access fails, select the preview text manually.

Set `features.export` to false to hide the SQL tool. Opening a draft also requires snippets and console access, with neither read-only flag set. Parker creates a uniquely named Database schema snippet in memory, leaves existing drafts intact and executes no generated SQL. The normal snippet store can persist it on subsequent snippet actions.

Row counts are off by default. When enabled, a page with more rows triggers a separate `COUNT(*)` using the same bound filters. This may scan a large table. The last page uses its offset and returned row count.

Table history, sidebar layout, editor settings, snippets and draft parameters live in component memory. Switching workspace modes aborts pending requests, except for a table list that is still loading. Use distinct database IDs across connections and call `reset()` to clear the session. Full screen requires the embedding page to allow the Fullscreen API.

Run all sends one request with the entire SQL buffer. Multi-statement support depends on the host. Explain sends the SQL with an `EXPLAIN` prefix. Treat both operations as unrestricted console requests when enforcing server permissions.

### Snippets

Use **New folder** to create a single-level folder. Select a folder to filter the list, rename it or delete it with its contents. Choose **New snippet** and save with the suggested folder prefix. Saving under another name creates a copy. **Rename snippet** moves the original. Names are case-sensitive. Duplicate paths, empty components, dot segments, backslashes and control characters are rejected.

**Import SQL files** reads one or more nonempty UTF-8 .sql files (1 MiB total) into the selected folder, or the root under **All folders**. A conflict, invalid encoding or NUL rejects the entire batch. Parker preserves filenames including extensions and opens the first file without executing it. Review SQL before running it. Import checks file format only. Set `features.snippets` to false to hide these controls and skip storage.

To persist saved text, empty folders and the active path, provide a stable synchronous `snippetStore` and a unique nonempty `databaseId` per connection. For example, with a host-managed user namespace and storage approved for SQL text:

```ts
import type { Config, SnippetScope } from '@tthlaszlo/db-studio'

function snippetStore(userId: string): Config['snippetStore'] {
  const key = ({ dialect, databaseId }: SnippetScope) =>
    JSON.stringify(['parker', userId, dialect, databaseId])
  return {
    load(scope) {
      const raw = localStorage.getItem(key(scope))
      return raw === null ? undefined : JSON.parse(raw)
    },
    save(scope, snapshot) {
      localStorage.setItem(key(scope), JSON.stringify(snapshot))
    },
  }
}
```

Parker loads once on opening the console per session and saves a full snapshot on changes and selection. The snapshot contains `folders: string[]`, `snippets: { name: string, text: string }[]` and `active: string` (empty for the unnamed editor). Unsaved edits, parameters and history stay local. A missing ID or thrown storage error disables persistence for the session and displays a warning. Reset clears memory and reloads host data on next use. The host controls retention and access. Same-origin scripts can read local storage.

### Stored catalog

Without a store, every new studio reads the table list and the columns again before it shows them. With `catalogStore`, the sidebar of an SQL workspace appears at once and the last table needs one request for its rows. It is off by default, needs a unique nonempty `databaseId` per connection (without one the store is ignored), and Parker itself never writes to `localStorage` or IndexedDB.

**Table and column names can be confidential.** The snapshot holds them, along with column types, defaults, enum values and foreign keys. It never holds rows, filters or queries. Defaults and enum values are text from the schema and may be sensitive themselves. A host may blank them before storing (`null` at indexes 3 and 7 of a row, and at 5 the native type, which lists MySQL enum values). Such a table is then read once more on the next visit, because its stored columns differ. Scope the storage to the signed-in user, keep it off shared devices or clear it on sign-out.

```ts
import type { CatalogScope, Config } from '@tthlaszlo/db-studio'

function catalogStore(userId: string): Config['catalogStore'] {
  const prefix = `parker-catalog:${encodeURIComponent(userId)}:`
  const key = ({ dialect, databaseId }: CatalogScope) =>
    prefix + JSON.stringify([dialect, databaseId])
  return {
    load(scope) {
      const raw = localStorage.getItem(key(scope))
      return raw === null ? undefined : JSON.parse(raw)
    },
    save(scope, snapshot) {
      localStorage.setItem(key(scope), JSON.stringify(snapshot))
    },
  }
}

// On sign-out, after setting `studio.config = undefined`, which also stops later saves.
function forgetCatalogs(userId: string) {
  const prefix = `parker-catalog:${encodeURIComponent(userId)}:`
  for (const name of Object.keys(localStorage))
    if (name.startsWith(prefix)) localStorage.removeItem(name)
}
```

`load` may return the snapshot or a promise for it, for example from IndexedDB. The catalog is requested without waiting for it, so a snapshot that arrives after the first catalog page is ignored, as is one with an unknown shape, version or size. Apply asynchronous saves in the order they were made. Keep the store object stable: assigning a `config` with another one starts a new session.

The snapshot is JSON data:

- `version: 1`.
- `tables`: `[schema, name, kind]` per table, `kind` being `BASE TABLE`, `VIEW` or empty. Above 20,000 tables this is empty, so only the last table opens early.
- `last`: the last opened table, in the same form.
- `columns`: `{ schema, name, rows }` for at most 25 recently opened tables, the latest first. `rows` holds the fields of the column read.

Expect about 40 bytes per table and 100 bytes per stored column: below 1 MB for 20,000 tables, plus some 60 kB for 25 tables of 25 columns. `localStorage` usually holds about 5 MB per origin.

What is shown from the store is treated as unverified. The whole list and the columns of the open table are read as on any start. Removed tables disappear, new ones appear, and columns that differ replace the shown ones once no dialog is open, keeping sorting, filters and the selected rows that can still be told apart. A table that has become a view, or that the list no longer has, is opened again or left. Adding, editing, deleting, importing and schema actions need both the real columns and the whole list. One that has to wait says so, and is given up when the user clicks or types elsewhere. If either read fails, the next such action repeats it and nothing is written until it succeeds. Columns of other stored tables are read again when they are opened.

Parker saves a full snapshot shortly after the list is complete and when opened tables change. It holds only a complete list. Columns stored earlier are kept while their table is listed and among the 25 opened last, although they are only checked when the table opens. The last save wins, also between two elements with the same scope. Before a statement that may change the schema, from the console, the schema editor or CSV table creation, the store gets an empty snapshot. **Refresh schema** and `refresh()` do not use the stored one. `reset()` and **Reset studio state** discard what Parker holds in memory but do not erase the store: the next load reads it again, as with snippets. Errors thrown or rejected by either callback are reported once through `onError` and never stop the studio.

### Multiple console results

Existing single results need no changes. For SQL console requests, `queryFn` may return a `BatchResult`. HTTP hosts put the same object in the successful response’s `result` field.

```json
{
  "statementResults": [
    { "sql": "SELECT 1", "result": { "columns": ["value"], "rows": [[1]] }, "durationMs": 2 },
    { "error": { "message": "Unknown column" }, "durationMs": 0 }
  ]
}
```

Supply a nonempty array in statement order. Each `StatementResult` contains either a standard `QueryResult` in `result` or a display-safe `error.message`. Optional `durationMs` is elapsed time in milliseconds. Optional `sql` identifies the executed statement independently of later editor changes. The console shows this text under **Statement SQL**. Without it, **Request SQL** shows the entire submitted text, including any selection or EXPLAIN prefix. Parker never splits the batch or substitutes bound parameters.

The running timer and final **Request** duration measure browser time awaiting the host, including transport. All tabs share that duration. **Statement** shows only host-supplied timing. **Rows** counts returned rows, including zero, and stays visible in JSON view. Editing the draft leaves this feedback unchanged.

Each successful tab has its own Table and JSON views and exports only its own rows when export is enabled. Failed tabs show the host message as text. Rerunning clears all tabs. For a single batch failure, reject the callback or return the usual HTTP error envelope. Parker shows one error without inferring which statements ran or rolled back. It never splits or retries the batch.
