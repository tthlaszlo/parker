# Smoke and integration test plan

Date: 2026-12-22. Based on `6c45ac0`. Status: in progress. The smoke suite exists and R8, R9 and R18 are fixed and tested. Everything else is a proposal.

The goal is to show that Parker works in normal use, fails safely under misuse and stays usable with extreme data. Parker runs in the browser and the host owns the database, so every case checks one of three things: what Parker displays, which statements it sends, or how it reacts to what the host returns.

## 1. What to fix or decide first

These came out of reading the code and running throwaway probes. They should become the first tests, because each one failed or was undefined when this was written. Rows marked **Fixed** are done.

**Basis** says how sure we are. _Measured_ means reproduced in the browser with a synthetic host. _Code_ means read from the source and not reproduced.

| ID  | Problem                                                                                                                | Effect                                                                                  | Basis                            |
| --- | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------- |
| R1  | **Edit** and **Duplicate** fetch every hidden column of the row ([tables.ts](../src/features/tables.ts), `openRecord`) | Changing one integer downloads a hidden multi-hundred-MB blob                           | Measured                         |
| R2  | PostgreSQL `text` is not hidden by default. Only `longtext`, `mediumtext`, `bytea`, `*blob` and `json(b)` are          | Opening a table with huge `text` values requests up to 51 of them at once               | Measured                         |
| R3  | No size check before `GET` on a key                                                                                    | A 100 MB string crashed the tab, 30 MB took 1.3 s                                       | Measured                         |
| R4  | Inline edit puts the full value in a textarea                                                                          | 10 MB took 0.8 s, 100 MB crashed the tab                                                | Measured                         |
| R5  | A host that caps rows below the requested limit looks complete                                                         | With limit 5,000 and a cap of 1,000 the footer says "of 1,000" and **Next** is disabled | Measured                         |
| R6  | A host that caps catalog pages hides tables                                                                            | 100 of 1,000 tables listed, no warning                                                  | Measured                         |
| R7  | A host that ignores `OFFSET` causes endless catalog requests                                                           | Still looping at 300 requests when the probe stopped it                                 | Measured                         |
| R8  | **Fixed.** The record form ignores `rowCount: 0` on UPDATE. Inline editing does check it                               | If the row was deleted or its key does not match, the form closes as if saved           | Measured                         |
| R9  | **Fixed.** Editing an expired key ignores the null reply of `SET … XX`                                                 | The edit is lost with no error, the key just shows as unavailable                       | Measured                         |
| R10 | Large console results exceed Chrome's element height limit                                                             | With 1,000,000 rows the grid ends at row 932,073                                        | Measured                         |
| R11 | Responses above V8's string limit fail with a misleading error                                                         | 600 MB gave "Unexpected end of JSON input", 500 MB loaded                               | Measured                         |
| R12 | Closing **Tools** does not stop the schema summary                                                                     | 37 requests at close, 303 after another 1.5 s                                           | Measured                         |
| R13 | A request that never returns has no timeout or cancel control                                                          | The grid loads forever until the user navigates away                                    | Measured                         |
| R14 | Tables and views without a primary key are paged without `ORDER BY`                                                    | Rows can repeat or go missing between pages and in exports                              | Measured (SQL), effect from code |
| R15 | The table list is not virtualized                                                                                      | 20,000 tables: 120,000 DOM nodes and 0.4 s per keystroke. 50,000: 1.0 s                 | Measured                         |
| R16 | The catalog cache is skipped above 2,000 tables                                                                        | **Fixed**: kept in memory at any size. Was 23 requests for 5,000 tables                 | Measured                         |
| R17 | Sorted sets returned as RESP3 pairs hide **Next batch**                                                                | Members after the first 100 are unreachable                                             | Measured                         |
| R18 | **Fixed.** DELETE ignores affected rows, `EXPIRE` ignores a 0 reply                                                    | Same silent no-op as R8                                                                 | Code                             |
| R19 | Malformed host replies show raw JavaScript errors                                                                      | "Cannot read properties of null (reading 'columns')". Short rows show `undefined`       | Measured                         |

Decide the intended behavior before writing the assertion. Suggested defaults:

- **R1, R2, R4:** fetch large columns only on request and show their size first.
- **R3:** call `STRLEN` or `MEMORY USAGE` first and use `GETRANGE` for a preview.
- **R5, R6, R7:** detect a short or repeated page and warn.
- **R8, R9, R18 (done):** report that nothing changed and keep the typed draft. This needs a host that returns `rowCount`, see the [integration guide](integration.md#http-protocol-v1).
- **R13:** add **Cancel** to the loading state. A fixed timeout would break slow but valid queries.

## 2. Test tiers

| Tier                | Runs                                       | Contents                                                                  | Target time                       |
| ------------------- | ------------------------------------------ | ------------------------------------------------------------------------- | --------------------------------- |
| **T0 Smoke**        | Every commit, also against a deployed host | Section 3                                                                 | under 2 min                       |
| **T1 Browser**      | `pnpm check`                               | Functional and misuse cases with a synthetic host                         | under 5 min                       |
| **T2 Real engines** | Before merge to `main`                     | MariaDB 11.4, MySQL 8.4, PostgreSQL 17, Redis 7.4, Valkey 8.1 in Docker   | under 10 min, engines in parallel |
| **T3 Scale**        | Nightly and before release                 | Section 6                                                                 | under 60 min                      |
| **T4 Manual**       | Before release                             | Screen reader, Safari, Firefox, real file picker, one real large database | half a day                        |

CI currently runs only `pnpm check`. T2 suites exist (`test:sql`, `test:keys`) but no workflow runs them. Adding that job is the cheapest gain in this plan.

## 3. T0 smoke suite

One pass per engine. Any failure blocks the release. Implemented in [smoke.spec.ts](../tests/smoke.spec.ts) against the built package with an in-memory host. Running it against a deployed host is still open.

| ID  | Step                                                        | Expected                                                         |
| --- | ----------------------------------------------------------- | ---------------------------------------------------------------- |
| S1  | Load the built `dist` in a blank page                       | Element registers, no console errors, `ready` fires once         |
| S2  | Connect                                                     | Catalog, columns and first page appear, startup card disappears  |
| S3  | Open another table, go back                                 | Correct rows, history buttons work                               |
| S4  | Filter, sort, next page, clear                              | Rows and range match the database                                |
| S5  | Add, edit, delete one record                                | Reading back through a separate client shows exactly that change |
| S6  | Inline edit and save                                        | One UPDATE with only the changed column                          |
| S7  | Run `SELECT 1`, then invalid SQL                            | Result, then a readable error. The console stays usable          |
| S8  | Structure                                                   | Columns, keys, indexes and DDL preview                           |
| S9  | Export the page as CSV, JSON and XLSX                       | Files open and values match                                      |
| S10 | Create a table, then drop it                                | Both need review, catalog updates                                |
| S11 | `readOnly: true`                                            | No write control is visible and no write is sent                 |
| S12 | Redis and Valkey: scan, open each type, set, expire, delete | Matches the server                                               |
| S13 | Switch database during loading                              | No row from the old database appears                             |

Against a deployed host, S5, S6, S10 and S12 may only use a disposable database.

## 4. Functional integration cases

**Now** shows current coverage: ✅ covered, ◐ partly, ✗ missing.

### 4.1 Connection and host contract

| ID  | Case                                                                            | Expected                                     | Tier | Now |
| --- | ------------------------------------------------------------------------------- | -------------------------------------------- | ---- | --- |
| C1  | HTTP mode, callback mode, both set                                              | The callback wins for its operation          | T1   | ✅  |
| C2  | Async `headers` that rejects, or changes between requests                       | Error shown, new value used next time        | T1   | ✗   |
| C3  | HTTP 401, 403, 429, 500, 502 with an HTML body                                  | Status shown, body never rendered            | T1   | ◐   |
| C4  | HTTP 200 with HTML, empty body, truncated JSON, `null`, missing `rows` (R19)    | One readable error, retry works              | T1   | ✗   |
| C5  | Named, positional and structured rows with duplicate or reordered columns       | Correct value in each column                 | T1   | ◐   |
| C6  | All five parameter styles against a real binder                                 | Same result set                              | T2   | ◐   |
| C7  | `named` style with PostgreSQL casts (`::int`, `::text`) in catalog SQL          | Host does not mistake casts for parameters   | T2   | ✗   |
| C8  | Host caps rows or ignores paging (R5, R6, R7)                                   | Warning, bounded number of requests          | T1   | ✗   |
| C9  | Two instances on one page with different engines                                | No shared state, focus or styles             | T1   | ◐   |
| C10 | Detach, reattach, `keepAlive`, `restart()`, `reset()` during a read and a write | Requests abort, no late rendering, no resend | T1   | ◐   |

### 4.2 Browsing

| ID  | Case                                                                   | Expected                                         | Tier | Now |
| --- | ---------------------------------------------------------------------- | ------------------------------------------------ | ---- | --- |
| B1  | Every filter operator on text, number, date, boolean, enum, UUID, JSON | Correct rows or a readable server error          | T2   | ◐   |
| B2  | `and` / `or` mixes                                                     | Same rows as handwritten SQL                     | T2   | ◐   |
| B3  | Filter values with `%`, `_`, quotes, commas, leading spaces, emoji     | Bound literally, `like` wildcards documented     | T2   | ◐   |
| B4  | Sort by several columns with NULLs and ties                            | Stable pages, no repeated or missing row         | T2   | ◐   |
| B5  | Page a view and a keyless table while rows are inserted (R14)          | Documented limitation or a warning               | T2   | ✗   |
| B6  | Limit 1 and 100,000, offset beyond the end                             | Correct range or empty state, **Previous** works | T1   | ◐   |
| B7  | Empty table, all columns hidden, only large columns                    | Usable state, no invalid SQL                     | T1   | ✗   |
| B8  | Foreign key preview: missing target, no permission, self reference     | Message in the preview, grid unaffected          | T2   | ◐   |
| B9  | Materialized views, partitioned and foreign tables, sequences          | Listed correctly or documented as unsupported    | T2   | ✗   |
| B10 | Same table name in two schemas                                         | Filters, history and writes use the right one    | T2   | ✗   |

### 4.3 Writing

| ID  | Case                                                              | Expected                                               | Tier | Now |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------ | ---- | --- |
| W1  | Round trip of boundary values for every supported type            | Read back unchanged                                    | T2   | ◐   |
| W2  | Skip, empty string and NULL                                       | Three distinct results                                 | T2   | ◐   |
| W3  | Composite, UUID, text, timestamp with microseconds and FLOAT keys | Exactly one row changes, or an error                   | T2   | ◐   |
| W4  | Row deleted or changed by someone else before save (R8, R18)      | "No row changed". Overwriting newer data is documented | T2   | ◐   |
| W5  | UNIQUE, FK, CHECK and NOT NULL violations                         | Error next to the form, draft kept                     | T2   | ◐   |
| W6  | Inline save where the middle row fails                            | Others saved, failed row stays marked                  | T1   | ✅  |
| W7  | Multi-row delete with one failure                                 | Nothing deleted                                        | T2   | ✅  |
| W8  | Response lost after commit                                        | No automatic retry, outcome described as uncertain     | T2   | ✗   |
| W9  | Generated, identity and default columns                           | Never written, value appears after save                | T2   | ◐   |
| W10 | Trigger or rule changes the saved value                           | Grid shows the stored value                            | T2   | ✗   |

### 4.4 Schema, console, files, keys

| ID  | Case                                                                          | Expected                                                | Tier | Now |
| --- | ----------------------------------------------------------------------------- | ------------------------------------------------------- | ---- | --- |
| D1  | Create, alter, rename, index, constraints, view on each engine                | Reviewed SQL equals executed SQL                        | T2   | ◐   |
| D2  | Rename succeeds and the second statement fails                                | Partial state explained, catalog refreshed              | T1   | ✅  |
| D3  | Drop several tables where a foreign key blocks one                            | Stops there, reports count and target                   | T2   | ◐   |
| D4  | Copy the schema SQL and run it on an empty database                           | Runs, or fails only for documented omissions            | T2   | ✗   |
| Q1  | Run selection, run all, explain, batch with a failing statement               | Correct text sent, one tab per result                   | T2   | ◐   |
| Q2  | Switch to Tables during a long query                                          | Request aborts, no late result                          | T1   | ◐   |
| Q3  | Snippet store throws, is full or returns invalid data                         | Warning, snippets still work in memory                  | T1   | ◐   |
| F1  | CSV export, then import of the same file                                      | Equal data. NULL becoming an empty string is documented | T2   | ✗   |
| F2  | Open exports in Excel and LibreOffice, with formulas, emoji and leading zeros | Text preserved, no formula runs                         | T4   | ◐   |
| F3  | Cancel an export at start, middle and end                                     | No partial file is presented as complete                | T1   | ◐   |
| F4  | CSV with BOM, UTF-16, semicolons, embedded newlines, uneven rows              | Correct preview or clear rejection                      | T1   | ◐   |
| K1  | Page through every collection type to the end, RESP2 and RESP3 (R17)          | Every member reachable                                  | T2   | ◐   |
| K2  | Key expires or changes type while open (R9)                                   | Clear message, no lost edit                             | T2   | ◐   |
| K3  | Binary keys and values, empty key name, separators at both ends               | Shown safely, never rewritten by accident               | T2   | ✗   |

### 4.5 Interface

| ID  | Case                                              | Expected                                                                          | Tier | Now |
| --- | ------------------------------------------------- | --------------------------------------------------------------------------------- | ---- | --- |
| U1  | Table list is not scrolled sideways on first load | `scrollLeft` is 0 and names are complete (see [findings](smoke-test-findings.md)) | T1   | ✗   |
| U2  | Smoke path with keyboard only                     | Every action reachable, focus returns after dialogs                               | T1   | ◐   |
| U3  | Automated accessibility scan in both themes       | No serious violations                                                             | T1   | ✗   |
| U4  | Smoke suite in Firefox and WebKit                 | Passes, or the supported browser list is documented                               | T2   | ✗   |

## 5. Misuse and hostile input

| ID  | Misuse                                                                                                                       | Expected                                                                                | Tier |
| --- | ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---- |
| M1  | Double click or hold Enter on Save, Confirm, Delete and Run                                                                  | One request                                                                             | T1   |
| M2  | Click through 50 tables quickly, with responses out of order                                                                 | Only the last table is shown                                                            | T1   |
| M3  | Close the tab, go back or change config with unsaved drafts                                                                  | Warning where the browser allows it, nothing sent                                       | T1   |
| M4  | Same row edited in two tabs                                                                                                  | Defined result, see W4                                                                  | T2   |
| M5  | SQL injection text in filters, values, names, defaults and CSV headers                                                       | Bound or quoted, canary table survives                                                  | T2   |
| M6  | Tables and columns named `select`, `a"b`, ``a`b``, `x.y`, `50%`, `$1`, `__proto__`, `constructor`, emoji, right-to-left text | Browse, edit and drop hit the right object                                              | T2   |
| M7  | HTML and script in cells, names, enum labels, errors, keys and snippet names                                                 | Shown as text, nothing runs                                                             | T1   |
| M8  | Letters in a number field, 30 February, invalid JSON, broken UUID                                                            | Rejected before sending, or a server error with the draft kept                          | T2   |
| M9  | Integers above 2^53 sent by the host as JSON numbers                                                                         | Known precision loss (9007199254740993 shows as …992). An edit must not hit another row | T1   |
| M10 | Paste a range larger than the page, onto keys or read-only cells                                                             | Rejected as a whole                                                                     | T1   |
| M11 | Import an image renamed to `.csv`, an empty file, wrong headers, 1,001 rows, 5 MB + 1 byte                                   | Rejected before any write                                                               | T1   |
| M12 | `SELECT *` without a limit, `DROP`, or an endless query in the console                                                       | Sent once, interface stays responsive, see L9                                           | T2   |
| M13 | User loses write, table or column permission during the session                                                              | Readable error, no stale success                                                        | T2   |
| M14 | Call write endpoints directly when `readOnly` is set                                                                         | Host must reject. Interface flags are not security                                      | T2   |
| M15 | `pageSize` or batch sizes of 0, -1, `NaN`, 1e9, unknown dialect, missing endpoint                                            | Safe default or a clear error                                                           | T1   |
| M16 | Network drops, or the laptop sleeps, during a read and a write                                                               | Read can be retried, write is never repeated                                            | T1   |
| M17 | Session expires (401) with unsaved drafts                                                                                    | Drafts remain after the user signs in again                                             | T1   |
| M18 | Clipboard, full screen or file picker denied                                                                                 | Message, other functions unaffected                                                     | T1   |
| M19 | Drop or truncate a large, referenced or locked table                                                                         | No CASCADE, error shown, no retry                                                       | T2   |
| M20 | Errors containing credentials, and long or multiline errors                                                                  | Parker logs nothing, layout holds. Redaction is the host's job                          | T1   |

## 6. Extreme data

### 6.1 How to test this without terabytes

Browser cost depends on what a page returns, not on database size. Server cost depends on the statements Parker sends. Test them separately:

1. **Synthetic host (T1, T3).** Generates catalogs, rows and cells on demand and counts requests. Covers tens of thousands of tables, huge cells and reported sizes such as 5 TiB with no storage.
2. **Medium real database (T3).** 50 million narrow rows and 10,000 small tables per SQL engine. Check timings and query plans, then extrapolate. Full scans grow with table size.
3. **Real large database (T4).** One read-only pass on a real multi-TB replica before the first release, with a server statement timeout.

A field of several GB cannot reach the browser as JSON. PostgreSQL limits a field to 1 GB, Redis strings default to 512 MB, and Chrome cannot hold a string of about 512 MB or more (R11). The requirement is therefore that Parker **avoids loading it** and says so.

### 6.2 Measured baseline

Headless Chrome, 12 cores, 48 GB RAM, dev build, in-memory host with no network delay. Single runs, so treat them as orders of magnitude.

| Case                         | Result                                                        |
| ---------------------------- | ------------------------------------------------------------- |
| 5,000 tables                 | Ready in 0.1 s after 23 requests, search keystroke 0.1 s      |
| 20,000 tables                | Ready in 0.4 s after 83 requests, keystroke 0.4 s             |
| 50,000 tables                | Ready in 1.0 s after 203 requests, keystroke 1.0 s            |
| 100,000 rows in the grid     | Scroll and select all under 20 ms                             |
| Delete 100,000 selected rows | One transaction request of 8.5 MB after a normal confirmation |
| 1,600 columns                | Grid under 0.1 s, record form 0.15 s                          |
| Console JSON view            | 5 MB 0.6 s, 25 MB 2.5 s                                       |
| 51,000 keys loaded           | 0.2 s per **Load more** click                                 |

Catalog requests run one after another, so 20,000 tables at 50 ms per request add about 4 s.

### 6.3 Cases

Budgets are proposals to confirm on the CI machine.

| ID  | Case                                                                            | Expected                                                                                 | Tier |
| --- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---- |
| L1  | 1,000, 5,000, 20,000 and 50,000 tables                                          | At 20,000: ready under 5 s with 50 ms latency, keystroke under 100 ms (fails today, R15) | T3   |
| L2  | 2,000 schemas, and one table with 5,000 partitions                              | List usable, partitions distinguishable                                                  | T3   |
| L3  | Catalog and column query time with 10,000 real tables                           | Under 1 s each. Watch the `information_schema` joins                                     | T3   |
| L4  | Disk usage switched on with 10,000 tables, sizes from 0 B to 5 PiB              | Correct units, browsing works if the size query fails                                    | T3   |
| L5  | Schema summary and schema SQL with 5,000 tables                                 | Progress and working cancel (R12), or a stated limit                                     | T3   |
| L6  | Tables created and dropped while the catalog loads                              | No crash. Missing or repeated entries fixed by refresh                                   | T2   |
| L7  | 50 million rows: first page, last page, offset 49,999,950                       | First page under 1 s. Deep offsets may be slow but can be cancelled                      | T3   |
| L8  | 50 million rows: count, sort and `like` on an unindexed column, relation search | Interface responsive, cancel works, timeout error readable                               | T3   |
| L9  | Console returns 100,000, 1 million and 5 million rows                           | Last row reachable (R10), or a clear cap. No crash                                       | T3   |
| L10 | One cell of 1, 10, 100, 500 and 600 MB, as text, JSON and base64                | Browsing never downloads it unasked. No crash (R1, R2, R4, R11)                          | T3   |
| L11 | A page of 51 rows with 10 MB each                                               | Warning or partial load, memory below 1 GB                                               | T3   |
| L12 | Edit a small field in a row holding a 500 MB blob                               | Blob is neither read nor written (R1)                                                    | T3   |
| L13 | 1,600 PostgreSQL columns, 4,000 MySQL columns                                   | Grid, filter, form and structure usable                                                  | T3   |
| L14 | 1 million characters without spaces, 100,000 newlines, deeply nested JSON       | Row height fixed, edit opens under 1 s or is refused                                     | T1   |
| L15 | Export 10 million rows as CSV and JSON to a stream                              | Heap growth under 96 MB (the current test's bound), row count correct                    | T3   |
| L16 | Export rows with 10 MB cells                                                    | The fixed batch of 500 rows would be 5 GB. Must adapt or stop cleanly                    | T3   |
| L17 | XLSX at 8 MiB, fallback download at 16 MiB, each ± 1 byte                       | Exact limit works, one byte more fails with no file                                      | T1   |
| L18 | Select and delete 100,000 rows                                                  | Stronger confirmation or a cap, atomic on failure                                        | T3   |
| L19 | Inline edits on 1,000 rows, connection lost halfway                             | Saved and unsaved rows are distinguishable                                               | T1   |
| L20 | 10 million keys with a rare pattern                                             | Progress visible although most batches are empty                                         | T3   |
| L21 | Hash, list, set, sorted set and stream with 5 million entries                   | Paged reads only, never the whole collection                                             | T3   |
| L22 | Delete a key with 5 million entries                                             | Measure how long `DEL` blocks the server, consider `UNLINK`                              | T3   |
| L23 | String keys of 1, 30, 100 and 512 MB                                            | Preview with size, no crash (R3)                                                         | T3   |
| L24 | 2 s latency, 1 Mbit/s and 5% failed requests                                    | Loading states correct, no duplicate writes                                              | T1   |
| L25 | 8 hours of use: 5,000 table switches, 500 queries                               | Heap returns to within 20% of the start after collection                                 | T3   |

## 7. Implementation

**Shared fixtures**

- [tests/support/host.ts](../tests/support/host.ts): runs generated SQL on SQLite and records it. Still to add: options for table count, cell size, delay, row cap, ignored paging, malformed replies and failures.
- `tests/support/engines.ts`: the Docker setup now inside `sql.integration.ts` and `keys.integration.ts`, reused by T2 and T3.
- Every write test reads back through a separate database client. The interface alone is not proof.
- Match the **final** `LIMIT … OFFSET …` in fake hosts. The PostgreSQL column query contains an inner `LIMIT 1`.

**Suggested files:** `tests/contract.spec.ts`, `tests/misuse.spec.ts`, `tests/misuse.integration.ts`, `tests/scale.spec.ts`, `tests/scale.integration.ts`. Scale tests need their own command, for example `pnpm test:scale`, so they stay out of `pnpm check`.

**Order**

1. Smoke suite and shared host (done). Existing Docker suites in CI.
2. Tests for R1 to R19, each merged with its fix. The silent write failures R8, R9 and R18 are done. Next are the crashes and downloads R1 to R4, then R5 to R7.
3. Contract and misuse suites.
4. Scale suite. Record a baseline for two weeks before making budgets blocking.
5. Remaining functional gaps marked ✗.

**Safety:** disposable containers, synthetic data and generated credentials only. Cap container memory and disk, and run scale tests one at a time. Never point write or scale tests at a shared database.

## 8. Release criteria

- T0, T1 and T2 pass on all five engines with no retries.
- No open problem that loses data, writes to the wrong row, reports a failed write as saved or crashes the tab.
- Every section 6 case passes or its limit is stated in the [integration guide](integration.md).
- Section 5 has no executed markup, no injected SQL and no repeated write.
- The T4 checklist is signed with browser and engine versions.

## 9. Not covered so far

- The limits in section 1 and 6.2 were measured with a synthetic host, not on a real engine. Server-side cases (L3, L7, L8, L22) have no baseline.
- The probes ran in Chrome only, against the development build.
- The host's own permission checks, backups and query limits need their own tests in the host application.
