# Changelog

## Unreleased

- Reused column metadata when reopening a table, saving one request per visit. Refresh the schema to pick up changes made outside Parker.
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
