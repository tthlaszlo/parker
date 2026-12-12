# Contributing to Parker

Use Node.js 24 and the pnpm version pinned in package.json. Run `pnpm install --frozen-lockfile`, then `pnpm dev` for the sample playground.

Keep changes focused. Include a synthetic reproduction for bug fixes. Check both themes and keyboard navigation for UI changes. Explain the cost of any new dependency.

Run `pnpm exec playwright install chromium`, `pnpm format` and `pnpm check`. Open a pull request describing the behavior, tests and bundle impact. See [AGENTS.md](AGENTS.md) for project conventions.

## Host callback integration

Run `pnpm test:e2e tests/host.spec.ts` to build Parker and exercise the callback
adapter in a browser. These tests also run in `pnpm check`. A temporary loopback
HTTP server serves the distribution and a synthetic command and batch API.
Node's built-in SQLite runs the fixture reads and writes in memory. Catalog
responses are synthetic. This test adds no browser dependency or database dialect.

## SQL integration

With a local Docker daemon and Chromium installed, run `pnpm test:sql`. Select one
engine with `pnpm test:sql -g mysql`, `-g mariadb` or `-g postgresql`. Set
`CHROME_CHANNEL=chrome` to use an installed Chrome. Leave VITE_PARKER_ENDPOINT unset.
The suite starts MariaDB 11.4, MySQL 8.4 and PostgreSQL 17 (Alpine) separately,
using fresh containers, generated credentials, ephemeral loopback ports and
synthetic rows. Each test removes its container and anonymous volumes on exit.

A Playwright route implements the test host's v1 endpoint. The development-only
mysql2 and pg clients provide parameter binding, precise decimals and a dedicated
transaction connection. They add zero bytes to Parker's browser bundle.
A foreign key blocks the second delete so the suite can verify rollback by rereading
both rows. The normal check runs without Docker.

## Key workspace integration

Run `pnpm test:keys` with Docker and Chromium, or select `-g redis` or
`-g valkey`. The test host uses the RESP2 CLI inside a network-disabled
Redis 7.4 or Valkey 8.1 Alpine container. No external address or client library
is needed. The test removes the container and anonymous volumes on exit.

Each collection has 680 synthetic values. The host forwards collection cursors
unchanged and replays one filtered SCAN response across three batches to force
an empty intermediate page and a duplicate key. String checks compare absolute
expiry timestamps and verify both keys after a rename collision.
