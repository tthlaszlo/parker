# Changelog

## Unreleased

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
- Added key browsing, command execution and expiry controls.
