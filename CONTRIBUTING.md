# Contributing to Parker

Use Node.js 24 and the pnpm version pinned in package.json. Run `pnpm install --frozen-lockfile`, then `pnpm dev` for the sample playground.

Keep changes focused. Include a synthetic reproduction for bug fixes. Check both themes and keyboard navigation for UI changes. Explain the cost of any new dependency.

Run `pnpm exec playwright install chromium`, `pnpm format` and `pnpm check`. Open a pull request describing the behavior, tests and bundle impact. See [AGENTS.md](AGENTS.md) for project conventions.

## Package verification

Run `pnpm test:package` with Chromium installed. This check also runs in `pnpm check`.
It packs the build, compares the file list against the Vite manifest and public
declarations, then installs the tarball offline in a temporary project. It checks
strict TypeScript without React, adds the locked React 19 types for JSX and
loads the installed modules in a browser using synthetic callbacks.

### First release

Keep `private: true` until a maintainer approves the release. A public registry
lookup alone cannot establish publishing rights.

1. Check `npm whoami`, `npm org ls tthlaszlo` and `npm view @tthlaszlo/db-studio versions`
   against the public npm registry. Confirm the account can publish under the
   chosen scope and the version is unused. Resolve any name conflict before proceeding.
2. After approval, remove the private flag, confirm the name and version in the
   package and examples, and run `pnpm check`, `pnpm test:sql` and `pnpm test:keys`.
3. Run `npm pack --json --pack-destination ..`. Review the file list, MIT license
   and third-party notices. Match the integrity digest to the tested archive.
   Publish only that approved tarball with public access.
4. Compare the registry's `dist.integrity` to the archive. Install the exact
   version from the registry in a fresh project and verify registration,
   lazy imports and types. Then update the README installation instructions
   and move the unreleased changelog entries under the dated version.

## Storybook

Run `pnpm storybook` and open [Storybook](http://127.0.0.1:6006).
Use Controls to change the database, theme, read-only mode or width in Studio,
and row count, density or loading state in Grid. Each render starts with fresh synthetic data.
The stories never use the playground endpoint.

When changing UI behavior, add or update a state in `stories/*.stories.ts`
and cover it and an affected neighboring state in `stories/regression.integration.ts`.
Run `pnpm test:storybook` to build the catalog and test it in Chromium on
loopback port 6007. This runs in `pnpm check` and CI. The tests check interactions
and selected layout properties. Review visual changes in the catalog too.

Storybook, its Web Components Vite adapter and the renderer's Lit dependency
are development tools. They stay outside the library entry point. The initial SQL view measured
22,015 gzip bytes before setup and 21,928 after rebuilding. Use `pnpm size` after a build to check the current totals.

## Host callback integration

Run `pnpm test:e2e tests/host.spec.ts` to build Parker and exercise the callback
adapter in a browser. These tests also run in `pnpm check`. A temporary loopback
HTTP server serves the distribution and a synthetic command and batch API.
Node's built-in SQLite runs the fixture reads and writes in memory. Catalog
responses are synthetic. This test adds no browser dependency or database dialect.

## Smoke tests

Run `pnpm test:e2e tests/smoke.spec.ts` for a quick pass over the built package in all five
dialects. SQL runs on Node's in-memory SQLite and keys use a small in-memory store
([host](tests/support/host.ts)), so Docker is not needed. Assertions read the stored data directly.
These tests also run in `pnpm check`. They do not replace the engine suites below.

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
