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

Percent escaping applies to generated parameterized statements. The console sends SQL as entered with the parameters supplied in the JSON field.

## Host bindings

Use the built module on the client. All bindings below assume the module has loaded before rendering and `config` contains the host settings.

- **React 19** · Render `<parker-studio config={config} />`. Import the optional React declaration with a type-only import from the built `react.d.ts` module.
- **Vue** · Register the tag in `compilerOptions.isCustomElement` and use `<parker-studio :config.prop="config" />`.
- **Angular** · Enable `CUSTOM_ELEMENTS_SCHEMA` and use `<parker-studio [config]="config"></parker-studio>`.
- **Svelte** · Use `<parker-studio bind:this={studio}></parker-studio>` and assign `studio.config = config` on mount.

## Controls and limits

- Set `features.readOnly` to hide mutations and the console. `schemaReadOnly` retains row editing and hides schema operations and unrestricted console access. Enforce all permissions on the server.
- `pageSize` defaults to 50. Metadata batches use `batchSizes.tables`, `columns`, `indexes` and `fks`. Views and primary keys are included in table and column discovery.
- Set `locale` for the element language. The `browse`, `console` and `refresh` labels can be overridden. Other text is currently English.
- Use `onEvent` for ready and saved events, and `onError` to handle failures. Keep `keepAlive` off unless your framework temporarily detaches the element.
- Filters, history and snippets are held in memory. Disconnecting normally aborts requests. Call `reset()` to discard session data.
- CSV import accepts up to 1,000 data rows and 5 MB with a matching header. Values are strings. Filtered exports request batches of 500 and assemble the file in memory. Use bounded datasets. XLSX values are written as text.
- The collection inspector shows the first batch. Use the command console for further pages. Enter commands as JSON arrays such as `["GET","app:theme"]`.
