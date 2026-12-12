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
- **Edit the schema** with forms to create tables, add or rename columns and define or replace views. Review the [generated SQL](docs/integration.md#visual-schema-editor) before confirming a change.
- **Query** the database in the SQL console. Run a selection with Ctrl/⌘ + Enter, format SQL, save session snippets and switch between grid and JSON results.
- **Transfer** data with CSV imports and CSV, JSON or XLSX exports. Export a selection, the current page or the filtered table. [Stream large CSV and JSON files](docs/integration.md#streaming-exports) to disk or a writable stream supplied by your app.
- **Explore keys** with cursor-based scans. Inspect strings, hashes, lists, sets, sorted sets and streams. Edit strings, append collection entries and manage expiry.

## Performance and customization

The SQL workspace and key browser load separately. The grid renders visible cells with a small buffer. The editor, formatter, alternate keybindings and file tools load only when requested. Loading placeholders occupy the workspace while requests are pending.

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
