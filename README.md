<div align="center">

# Parker

**An open-source database studio you can embed in your web application.**

Explore tables, edit records, run queries and inspect keys without leaving your app.

[![CI](https://github.com/tthlaszlo/parker/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/tthlaszlo/parker/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-106b59)](LICENSE)

[Try it locally](#try-it-locally) · [Embed it](#embed-parker) · [User guide](docs/usage.md) · [Integration guide](docs/integration.md) · [Changelog](CHANGELOG.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/studio-dark.png">
  <img src="docs/images/studio-light.png" alt="Parker showing a sample projects table, with the table list in the sidebar and rows in a grid" width="900">
</picture>

</div>

Parker runs in the browser as a custom element, `<parker-studio>`. Your application owns the database connection, credentials and permissions. Connect the element to a single HTTP endpoint or supply callbacks for your existing API.

> [!NOTE]
> The first npm release is in preparation. Until it is published, use the playground or install a [locally built package](#install-the-package).

## Why Parker

- **Works with any framework.** Use it in plain HTML, React, Vue, Angular or Svelte. Each instance has its own Shadow DOM and state.
- **Small at startup.** The first SQL view loads about 37 KB of gzipped JavaScript. The editor, file tools and other optional features load on demand, and the package installs no runtime dependencies.
- **Your backend stays in charge.** Parker generates parameterized SQL and your server decides what to run. It never retries writes automatically.
- **Five engines, one element.** Work with PostgreSQL, MySQL, MariaDB, Redis and Valkey.
- **Fits your product.** Set light, dark or system colors, override design tokens, translate labels and turn tools off with feature flags.

## Features

| Area             | What you can do                                                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Browse**       | Filter, sort and page on the server. Reorder or hide columns, preview related rows and show an optional total row count.                                                                    |
| **Edit**         | Edit cells inline or in a typed record form. Stage several changes, paste from a spreadsheet, then save or discard. Updates and deletes require a complete primary key.                     |
| **Query**        | Run a selection or the whole editor, format SQL, use `EXPLAIN` and switch between grid and JSON results. Organize [snippets](docs/integration.md#snippets) in folders and import SQL files. |
| **Schema**       | Create and rename tables, add columns, indexes and constraints, and define views. [Review the generated SQL](docs/integration.md#visual-schema-editor) before confirming.                   |
| **Import**       | Load CSV into an existing table or [create a table from a CSV file](docs/integration.md#create-from-csv).                                                                                   |
| **Export**       | Save a selection, the current page or the filtered table as CSV, JSON or XLSX. [Stream large CSV and JSON files](docs/integration.md#streaming-exports) to disk or to your own stream.      |
| **Explore keys** | Scan by pattern and browse prefixes. Inspect strings, hashes, lists, sets, sorted sets and streams. Edit strings, append collection entries, rename keys, manage expiry and run commands.   |

The [user guide](docs/usage.md) explains each part of the workspace, including keyboard shortcuts.

## Database support

| Engine            | Available in the preview                                                                        |
| ----------------- | ----------------------------------------------------------------------------------------------- |
| MariaDB and MySQL | Browse tables and views, inspect columns, indexes and relationships, filter, sort and edit rows |
| PostgreSQL        | The same SQL workspace with schema-qualified names and numbered parameters                      |
| Redis and Valkey  | Scan keys by pattern, explore prefixes, inspect values and expiry, rename keys and run commands |

The [integration suites](CONTRIBUTING.md#sql-integration) exercise all five engines in disposable containers with synthetic data.

## Try it locally

You need Node.js 24 and pnpm 12.25.1.

```sh
git clone https://github.com/tthlaszlo/parker.git
cd parker
pnpm install --frozen-lockfile
pnpm dev
```

Open the URL printed by Vite. The playground starts with synthetic data in memory. Edit a project, filter by status or switch to the key browser. Reload to restore the sample data.

The sample adapter understands a subset of generated queries and commands. You can preview schema changes in sample mode, but applying them requires a connected SQL database.

<details>
<summary><strong>Connect the playground to your own backend</strong></summary>

Set `VITE_PARKER_ENDPOINT` in `playground/.env.local` and restart Vite. Use a disposable test database, because operations against an external endpoint can change real data.

</details>

## Embed Parker

### Install the package

Build the archive in the Parker checkout after installing the development dependencies.

```sh
pnpm build
npm pack --pack-destination ..
```

Then install it in your application.

```sh
npm install /path/to/tthlaszlo-db-studio-0.1.0.tgz
```

Import the package in your browser entry point and set `config` as a JavaScript property.

```ts
import '@tthlaszlo/db-studio'
import type { Config } from '@tthlaszlo/db-studio'

const config: Config = { dialect: 'postgresql', endpoint: '/api/database' }
const studio = document.createElement('parker-studio')
studio.style.height = '640px'
studio.config = config
document.body.append(studio)
```

For React 19 with TypeScript, also add `import type {} from '@tthlaszlo/db-studio/react'` to enable JSX types. See the [bindings for React, Vue, Angular and Svelte](docs/integration.md#host-bindings).

### Or serve the files yourself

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

### Connect your backend

Parker sends JSON to your endpoint via POST.

```json
{
  "version": 1,
  "databaseId": "inventory",
  "type": "query",
  "sql": "SELECT id, name FROM products WHERE id = $1",
  "params": [42]
}
```

Your server authenticates the request, runs the statement and returns the rows.

```json
{
  "ok": true,
  "result": {
    "columns": ["id", "name"],
    "rows": [[42, "Notebook"]],
    "rowCount": 1
  }
}
```

The [HTTP protocol](docs/integration.md#http-protocol-v1) also covers transactions, key commands and errors. If you already have an API, use [callbacks](docs/integration.md#callback-mode) instead.

> [!IMPORTANT]
> Parker is a browser UI. Authenticate every request, enforce permissions, query limits and timeouts on the server, and keep database credentials there. Feature flags such as `readOnly` only control which actions are shown. See [Security](SECURITY.md).

## Configuration

| Option                                  | Purpose                                                                                                                    |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `dialect`                               | Required. `postgresql`, `mysql`, `mariadb`, `redis` or `valkey`                                                            |
| `databaseId`                            | Distinguishes connections. Use a stable value for each database                                                            |
| `endpoint`, `headers`                   | HTTP endpoint and request headers, as an object or a function                                                              |
| `queryFn`, `transactionFn`, `commandFn` | [Callbacks](docs/integration.md#callback-mode) that replace HTTP for their operation                                       |
| `features`                              | Turns off tools such as `console`, `schemaEditor`, `import` or `export`, or sets `readOnly`                                |
| `theme`, `cssVariables`                 | Color mode, accent color, border radius and tokens such as `--bg`, `--ink`, `--accent`, `--panel`, `--line` and `--radius` |
| `locale`, `labels`                      | [Translations](docs/integration.md#localization) for each instance, with English as the fallback                           |
| `pageSize`                              | Initial rows per page, 50 by default                                                                                       |
| `snippetStore`, `catalogStore`          | Optional storage for [snippets](docs/integration.md#snippets) and the [table list](docs/integration.md#stored-catalog)     |
| `onEvent`, `onError`                    | Ready and saved events, and failures                                                                                       |

The [TypeScript definitions](src/types.ts) list every option, and the integration guide describes [controls and limits](docs/integration.md#controls-and-limits).

Call `refresh()` after external changes, `reset()` to clear session state and `restart()` to reconnect.

## Development

| Command             | Purpose                                           |
| ------------------- | ------------------------------------------------- |
| `pnpm dev`          | Start the sample playground                       |
| `pnpm storybook`    | Browse the component catalog                      |
| `pnpm build`        | Build browser modules and TypeScript declarations |
| `pnpm test`         | Run unit tests                                    |
| `pnpm test:e2e`     | Run browser tests                                 |
| `pnpm test:package` | Install and verify the npm tarball offline        |
| `pnpm size`         | Check gzip budgets after building                 |
| `pnpm check`        | Run all checks that work without Docker           |

Install Chromium once with `pnpm exec playwright install chromium`. To use an installed Google Chrome, set `CHROME_CHANNEL=chrome`.

## Roadmap

Next up are broader visual schema editing, collection editing and keyboard navigation.

## Contributing

Bug reports, ideas and pull requests are welcome. Start with the [contributing guide](CONTRIBUTING.md), and report vulnerabilities as described in [Security](SECURITY.md).

## License

Parker is available under the [MIT License](LICENSE).
