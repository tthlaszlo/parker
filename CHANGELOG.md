# Changelog

## Unreleased

## 1.1.0 - 2026-12-23

- Fixed **Format SQL** splitting `FOR UPDATE` over two lines on MySQL and MariaDB.
- Fixed the SQL editor, where some touch drags to the start or end of the text selected everything, and some Android interactions stopped the selection from updating.
- Added **Drop index** and **Drop constraint** under **Alter table**, a **Unique** option for **Create index**, **On delete** and **On update** actions for foreign keys, and `CHECK` constraints that combine several comparisons with `AND` or `OR`, against numbers, text, other columns or `NULL`. A drop is reviewed, acknowledged and checked against the server again before it is sent, and never uses `CASCADE`. See the [visual schema editor](https://github.com/tthlaszlo/parker/blob/main/docs/integration.md#visual-schema-editor). Hosts that restrict queries must allow `SHOW CREATE TABLE`, the `pg_catalog` (including `WITH RECURSIVE` and `pg_publication_tables`) and `information_schema` (including `referential_constraints`) reads and `@@SESSION.character_set_results` and `@@SESSION.character_set_client` named there. On MySQL and MariaDB, a change with non-ASCII quoted text is refused unless the client character set is a UTF-8 set. Translate the new `uniqueIndex`, `onDelete`, `onUpdate`, `cascadeNote`, `setNote`, `nullAction`, `defaultlessAction`, `generatedAction`, `tableChanged`, `compareWith`, `numberOperand`, `textOperand`, `columnOperand`, `textValue`, `otherColumn`, `combineWith`, `checkNull`, `checkCharacters`, `dropIndex`, `dropConstraint`, `indexToDrop`, `constraintToDrop`, `chooseObject`, `noObjects`, `objectsUnreadable`, `objectChanged`, `ownedIndex`, `inheritedObject`, `ambiguousName`, `removes`, `noPrimaryWarning`, `keptIndexWarning`, `clusterWarning`, `replicaWarning`, `standInWarning`, `referencesWarning`, `otherDatabasesWarning`, `objectsUnquoted`, `textCharacters` and `acceptRemoval` labels.
- Added **Change column** and **Drop column** under **Alter table**. Change the type, **Nullable** or default of an existing column, or drop it after acknowledging the data loss; MySQL and MariaDB definitions are restated so that no attribute is lost, and changes that would lose something unnamed are refused. See the [visual schema editor](https://github.com/tthlaszlo/parker/blob/main/docs/integration.md#visual-schema-editor). Hosts that restrict queries must allow `SHOW CREATE TABLE`, the `pg_catalog` (including `WITH RECURSIVE`) and `information_schema` column reads and the session variables named there. Translate the new `changeColumn`, `dropColumn`, `chooseColumn`, `keepType`, `defaultAction`, `keepDefault`, `setDefault`, `dropDefault`, `newDefault`, `noChanges`, `typeWarning`, `serialWarning`, `nullWarning`, `dropColumnWarning`, `alsoDropped`, `columnChanged`, `columnUnreadable`, `inexactDefinition`, `maskedDefinition`, `implicitDefault`, `zeroDefault`, `childDefault`, `unsupportedDefault`, `generatedColumn`, `identityColumn`, `primaryColumn`, `dropPrimary`, `dropLast` and `dropShared` labels.
- Showed Redis and Valkey hashes, lists, sets, sorted sets and streams as entries in a grid instead of raw JSON, and added editing and deleting them outside read-only mode: hash values, list elements, set members and sorted set members and scores, plus deletion for every type, including stream entries. Open an entry with a double-click or Enter. A change is refused when the entry was modified or removed since it was read. Hosts that restrict commands must also allow `EVAL`, `SREM`, `XDEL` and `LLEN`, along with the commands the scripts run. Without `LLEN`, lists no longer open outside read-only mode; see the [key commands](https://github.com/tthlaszlo/parker/blob/main/docs/integration.md#key-commands). Translate the new texts with the `entryIndex`, `entryId`, `entryFields`, `entryHint`, `editEntry`, `viewEntry`, `deleteEntry`, `entryGone`, `entryChanged`, `memberExists`, `scriptFailed`, `lossyEntry`, `lineBreaks` and `noBatchEntries` labels.
- Added keyboard navigation to the data grid, including query results. The cells are now one Tab stop: arrow keys, Home, End, Ctrl/⌘+Home, Ctrl/⌘+End, Page Up and Page Down move between them, and Enter or F2 does what a double-click does. Tab moves to the buttons of the focused cell and Shift+Tab to the row checkbox. **Keyboard shortcuts** lists the keys; translate them with the `moveCell`, `rowEnds`, `pageEnds`, `pageCells` and `editFocused` labels.
- Fixed a string edit that failed late leaving the view empty when another Redis or Valkey key had been opened in the meantime.
- Fixed **Add entry** recreating a Redis or Valkey key that had expired or been deleted, without its expiry, and overwriting an existing hash field or sorted set score. It now refuses both, reports a set member that already exists and keeps what was typed. Hosts that restrict commands must allow `RPUSHX`, `XADD` with `NOMKSTREAM` (Redis 6.2 or later) and `EVAL` for adding, and `EXISTS`, `HEXISTS`, `HSET`, `SISMEMBER`, `SADD`, `ZSCORE` and `ZADD` in the scripts. `RPUSH` is no longer sent. Translate the new `fieldExists` and `invalidScore` labels.
- Fixed the record form opening over cell changes that were staged while it was loading, which lost them on save and left navigation blocked.

## 1.0.0 - 2026-12-23

- Made the console controls easier to read. **Parameters (JSON)** sits below the editor with an example, **History** is a toolbar menu that shows the queries, and **Font size** and **Keybindings** have visible names.
- Added **Copy rows** (TSV, CSV, JSON) and **Download rows** (CSV, JSON, XLSX) to the bar shown for selected rows. `features.export: false` hides both.
- Redesigned **Settings** as a menu of switches with short descriptions, without **Save** and **Cancel**. Changes apply when it closes. The labels `countRows` and `diskUsage` are shorter, and `countRowsHint`, `diskUsageHint`, `compactHint` and `flatHint` hold the descriptions.
- Turned **Tools** into a compact menu with icons, without **Cancel** and **Close**. A click elsewhere, Escape or the button closes it.
- Highlighted the cell under the pointer in the data grid and added buttons to edit it inline and to copy its value. They also appear on keyboard focus. Cells that cannot be edited inline offer only the copy button.
- Loaded the optional total row count in the background, next to the page range, with `…` while it runs and `?` if it fails. Paging and sorting reuse the result, and changing the filters cancels it. Turn on **Show total row count** under **Settings**; it stays off by default because counting can be slow on large tables.
- Added the optional `catalogStore` host callbacks, which keep the table list and column details between visits. The sidebar then appears at once and the last table needs one request for its rows, while the catalog is read again and writes wait until it confirms what is shown. Off by default.
- Opened tables visible in the sidebar with one request for the rows, by reading their columns in the background, at most 25 per request and 100 until the schema is loaded again. Hosts receive this extra read after the first rows and after scrolling or searching; set `features.columnPreload` to `false` to turn it off.
- Returned from the console with one request for the rows, by keeping the table list of any size and the columns of opened tables in memory. A list still loading keeps loading in the console. Statements that may change the schema load both again, so tables created in the console appear at once. Refresh the schema to pick up changes made outside Parker.
- Made the sidebar usable as soon as the first catalog page arrives, with the rest listed in the background behind a status line and a retry. The first table's columns are read along with the catalog, and the last opened table opens without waiting for the full list. Without `batchSizes.tables`, the pages after the first hold 100,000 tables.
- Loaded **Structure** sections in parallel, so it takes about as long as the slowest read. On MariaDB, **Referenced by** now searches the current database and offers **Search other databases** for the rest.
- Sent the first query about one request round trip sooner after loading, by shipping the shared modules as one `core` file and requesting the grid together with the tables view. Copy the whole `dist` directory when updating.
- Opened the SQL editor without delay on very large catalogs. Above 2,000 distinct table names, they complete by prefix.
- Showed known columns at once and skeletons for the other sections while **Structure** loads, and kept column names on one line.
- Kept scrolling smooth in long table lists by holding only nearby rows in the document.
- Fixed opening tables and **Structure** on MariaDB servers with very large catalogs, where column and constraint reads scanned every table. Incoming references load on request above 1,000 tables.
- Loaded large table lists in fewer requests by growing catalog pages. Set `batchSizes.tables` to keep a fixed size.
- Reused column metadata when reopening a table, saving one request per visit. Refresh the schema to pick up changes made outside Parker.
- Kept keyboard focus on the selected cell when the grid scrolls or resizes, so copy and paste shortcuts keep working.
- Kept `AUTO_INCREMENT` on one line in the **Structure** columns with wider system fonts, such as those on Linux.
- Kept the sidebar header on one row and wrapped the table actions as one group in narrow layouts.
- Disabled **Stage change** until the cell value changes.
- Used the typed field editors for inline cell edits, including enum lists, switches, dates, related record search and JSON validation.
- Fixed the table list scrolling sideways, which cut off group headings and row checkboxes.
- Counted keys inside prefix folders in the key sidebar heading, and kept folders and **All keys** visible while searching.
- Reported updates and deletes that match no row, and key edits after expiry, instead of treating them as saved. The record form and string editor keep the draft. Hosts must return the matched row count or omit `rowCount`.
- Prepared a browser-only npm tarball with TypeScript declarations, optional React 19 JSX types and bundled third-party licenses. Optional tools load on demand without extra package installs.
- Streamed CSV and JSON exports in batches with progress and cancellation. Limited XLSX worksheets to 8 MiB of uncompressed XML.
- Added per-instance translations, localized counts and plural forms across the interface.
- Added visual table and view forms with SQL previews and explicit confirmation.
- Added the Parker custom element, sample playground and typed transport API.
- Added SQL browsing, row editing, a query console and data transfer tools.
- Added filters that combine conditions with **and** or **or**, search columns by name and offer declared enum values.
- Added multi-column sorting, a column picker to reorder or hide fields, and an editable page range.
- Added inline drafts for cell edits and rectangular TSV pastes, saved per row with failed rows kept for correction.
- Marked foreign keys in the grid and previewed related rows inline.
- Added **Structure** with columns, constraints, indexes, incoming references and a DDL preview for PostgreSQL, MySQL and MariaDB, plus row security and policies for PostgreSQL.
- Added reviewed schema changes for creating indexes, adding constraints and generated columns, renaming tables, and dropping or truncating one or more tables.
- Added CSV import with a review step, optional table creation and cancellation.
- Added console snippets with folders, SQL file import and optional host storage, along with **Run all**, **Explain** and separate result tabs with timings and row counts.
- Added optional table disk usage, including indexes, to the sidebar.
- Added key browsing, command execution and expiry controls.
