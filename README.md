# Parker

Parker is an open-source database studio you can embed in a web application. Give users a place to explore tables, edit records, run queries and inspect keys without leaving your app.

Parker runs in the browser as a custom element. Your application owns the database connection, credentials and permissions. Connect the element to a single HTTP endpoint or supply callbacks for your existing API.

**Status** · The first npm release is in preparation. Use the playground or install a locally built tarball until the release is published.

## Try it locally

Use Node.js 24 and pnpm 12.25.1.

```sh
git clone https://github.com/tthlaszlo/parker.git
cd parker
pnpm install --frozen-lockfile
pnpm dev
```

Open the URL printed by Vite. The playground starts with synthetic data in memory. Edit a project, filter by status or switch to the key browser. Reload to restore the sample data.

The sample adapter understands a subset of generated queries and commands. You can preview schema changes in sample mode. Applying them requires a connected SQL database. To test your own backend, set `VITE_PARKER_ENDPOINT` in `playground/.env.local` and restart Vite. Use a disposable test database. Operations against an external endpoint can change real data.

## Using the workspace

The startup card shows progress as Parker prepares the workspace and loads the catalog, columns and first page. Drag the divider to resize the sidebar or use its header to collapse it or enter full screen.

- **Tables** lists tables and views by schema. Use Ctrl/⌘ + K to focus search. The arrows beside the table name revisit recent tables. Switching tables keeps the sidebar in place and shows a loading indicator over a skeleton grid while columns and rows arrive. The animation respects reduced motion preferences.
- Click the row range to edit **Limit** and **Offset**. Sorting or applying filters returns to the first page. **Refresh data** reloads the current page. **Refresh schema** in the sidebar reloads the catalog and columns and resets paging. The table list and the columns of opened tables are reused, also after using the console, so refresh the schema after changing tables outside Parker. Save or discard inline edits before paging or refreshing.
- **Data** opens filters above the grid. Select the column name to search columns by name and see their data types. Use the arrow keys and Enter to choose a column, or Escape to cancel. Add conditions with **Add filter** and choose **and** or **or** on each subsequent row. SQL evaluates **and** before **or**. Press Enter in a value field or choose **Apply filters** to refresh the grid. Blank conditions are ignored. For enum columns, choose a declared value from the list. With **in**, select multiple enum values using Ctrl or Cmd. Pattern operators such as **like** accept free text. Use **is empty** for an empty string, **is null** for SQL NULL, and comma-separated values for **in**. Use **Clear** to reset the panel and return to the first page. Use the column picker to reorder or hide fields. Click column headers to build a multi-column sort. The header checkbox selects the current page. Select one row and choose **Edit** or **View** for the record form.
- **Inline editing** starts with a double-click on a non-key, non-automatic cell in a writable table with a complete primary key. The editor matches the column type, with the same controls as the record form. Use Shift+Enter for a newline in multiline text, Enter in an input to stage and Escape to cancel the current edit. **Stage change** is available once the value differs. Invalid values stay in the editor until corrected. Check NULL for SQL NULL or uncheck it and clear the text for an empty string. **Save changes** issues one independent UPDATE per changed row, using only changed fields. Failed rows stay marked for explicit correction or retry. Verify uncertain outcomes before retrying. **Discard changes** drops pending edits only. Save or discard before navigating. Disconnecting or replacing the configuration clears drafts.
- **Cell clipboard** uses right-click Copy or Paste, or Ctrl/⌘+C and Ctrl/⌘+V on a focused table cell. Copy includes the full current draft or value (SQL NULL copies as literal `NULL`). Paste stages plain text from the starting cell in visible column order. Tabs separate fields and line breaks separate rows. Empty fields stay empty strings. The entire rectangle must fit editable cells on the current page. Review the drafts before saving or discarding. Clipboard access requires browser permission in a secure context.
- **Add record** opens a form with column types and primary keys. Typing selects **Value**. Choose **Skip** to omit a column and let the database apply its default, **Value** with an empty input for an empty string, or **NULL** for a database null. **Duplicate** starts with the selected row and skips its primary keys. Ctrl/⌘ + Enter saves and Escape discards an unsent draft. If the database rejects a write, the form keeps your inputs for review.
- **Field editors** are shared by Add record, Edit, Duplicate and inline editing. Pick an ENUM value, search a related table by key or name, or enter the key directly. They also support switches, dates, timestamps, exact numeric text, multiline text, JSON formatting, UUID generation and PostgreSQL arrays. Edit starts with every column set to Skip and writes only the values you enable. See [field metadata and limits](docs/integration.md#field-editors).
- **Structure** shows precise column types, generated expressions, named constraints, indexes, incoming references and a DDL preview for PostgreSQL, MySQL and MariaDB tables. PostgreSQL also shows row security and policies. Schema edits still require a SQL preview and confirmation.
- **SQL console** keeps searchable snippets beside the editor and displays results below it. Run executes the selection or the full editor when nothing is selected. Run all submits the entire editor in one request. Hosts can return [ordered statement results](docs/integration.md#multiple-console-results) for separate tabs with timings and errors. Explain prefixes the selected SQL or editor contents with `EXPLAIN`. Use a single statement for Explain.
- **Settings** controls row density, schema grouping and optional row counts. Table disk usage is off by default. Enabling it adds size calculations to catalog pages for base tables. PostgreSQL includes indexes and TOAST for ordinary tables. MySQL and MariaDB report data plus index length, which can be approximate. A dash means unavailable, including when a restricted catalog read falls back to the plain list. Refresh the schema to update sizes. **Tools** offers a JSON schema summary and a table SQL preview with indexes. Copy the SQL or open a fresh console draft without running it. Reset requires confirmation.

## Database support

| Engine            | Available in the preview                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| MariaDB and MySQL | Browse tables and views, inspect columns, indexes and relationships, filter, sort and edit rows |
| PostgreSQL        | The same SQL workspace with schema-qualified names and numbered parameters                      |
| Redis and Valkey  | Scan keys by pattern, explore prefixes, inspect values and expiry, rename keys and run commands |

The [integration suites](CONTRIBUTING.md) exercise all five engines in disposable containers with synthetic data.

## Embed Parker

### Local npm package

After installing the development dependencies, run these commands in the Parker checkout.

```sh
pnpm build
npm pack --pack-destination ..
```

In your application, run `npm install /path/to/tthlaszlo-db-studio-0.1.0.tgz` with the archive from the parent directory. Import the package in your browser entry point before rendering the element.

```ts
import '@tthlaszlo/db-studio'
import type { Config } from '@tthlaszlo/db-studio'

const config: Config = { dialect: 'postgresql', endpoint: '/api/database' }
const studio = document.createElement('parker-studio')
studio.config = config
document.body.append(studio)
```

For React 19 with TypeScript, also add `import type {} from '@tthlaszlo/db-studio/react'` to enable JSX types. The package includes its optional tools in lazy chunks. It installs no runtime dependencies.

### Static hosting

Run `pnpm build` and copy the entire `dist` directory to a static path served by your application. Keep the generated chunks together so features can load on demand.

```html
<parker-studio style="height: 640px"></parker-studio>

<script type="module">
  import '/parker/index.js'

  const studio = document.querySelector('parker-studio')
  studio.config = {
    dialect: 'postgresql',
    databaseId: 'inventory',
    endpoint: '/api/database',
    features: { readOnly: true },
    theme: { mode: 'auto', accentColor: '#106b59' }
  }
</script>
```

Set `config` as a JavaScript property. Each instance has its own Shadow DOM and state. Use `refresh()` after external changes, `reset()` to clear session state and `restart()` to reconnect.

See the [integration guide](docs/integration.md) for the HTTP protocol, callback examples and framework bindings. The [TypeScript definitions](src/types.ts) list the configuration options.

## Working with data

- **Browse** a table with server-side filters, sorting and pagination. Select a row to inspect or edit it. Updates and deletes require a complete primary key.
- **Query** the database in the SQL console. Run a selection with Ctrl/⌘ + Enter, format SQL, manage [snippet folders and SQL imports](docs/integration.md#snippets) and switch between grid and JSON results.
- **Edit the schema** with forms to create or rename tables, create indexes and constraints, add generated columns, add or rename regular columns and define or replace views. Review the [generated SQL](docs/integration.md#visual-schema-editor) before confirming a change.
- **Transfer** data with CSV imports and CSV, JSON or XLSX exports. Export a selection, the current page or the filtered table. [Stream large CSV and JSON files](docs/integration.md#streaming-exports) to disk or a writable stream supplied by your app.
- **Explore keys** with cursor-based scans. Inspect strings, hashes, lists, sets, sorted sets and streams. Edit strings, append collection entries and manage expiry.

## Performance and customization

The SQL workspace and key browser load separately. The grid renders visible cells with a small buffer, and long table lists keep only nearby rows in the document. The editor, formatter, alternate keybindings and file tools load only when requested. Loading placeholders occupy the workspace while requests are pending.

Use `theme.mode` for light, dark or system colors. Override individual tokens through `cssVariables`, including `--bg`, `--ink`, `--accent`, `--panel`, `--line` and `--radius`. Feature flags control which tools appear.

Set `locale` and supply [typed labels](docs/integration.md#localization) to translate each instance independently. Parker formats counts with the browser's locale rules and uses English for missing messages.

## Development

| Command             | Purpose                                           |
| ------------------- | ------------------------------------------------- |
| `pnpm dev`          | Start the sample playground                       |
| `pnpm build`        | Build browser modules and TypeScript declarations |
| `pnpm test`         | Run unit tests                                    |
| `pnpm test:e2e`     | Run browser tests                                 |
| `pnpm test:package` | Install and verify the npm tarball offline        |
| `pnpm size`         | Check gzip budgets after building                 |
| `pnpm check`        | Run all checks                                    |

Install Chromium once with `pnpm exec playwright install chromium`. To use an installed Google Chrome, set `CHROME_CHANNEL=chrome`.

## Roadmap

- Expand visual schema editing, collection editing and keyboard navigation.

See [Contributing](CONTRIBUTING.md) and [Security](SECURITY.md). Parker is available under the [MIT License](LICENSE).
