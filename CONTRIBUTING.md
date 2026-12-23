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

## Changelog

Add user-visible changes to `## Unreleased` in [CHANGELOG.md](CHANGELOG.md) in the
same commit as the change. Say what users or hosts will notice, including new options
and anything they must do when updating. These entries become the release notes unchanged.

## Releasing

Versions follow [semantic versioning](https://semver.org). The public API is the
package exports, the element's properties, the host callbacks and the endpoint protocol.

1. On an up-to-date `main` without local changes, run `pnpm release:prepare minor`
   (or `major`, `patch` or an exact version). It stops and lists the `feat`, `fix`,
   `perf` and breaking commits since the last tag that did not touch the changelog.
   Add what is missing, commit it and repeat with `--reviewed`.
2. Review the diff. The script sets the version in `package.json` and moves the
   unreleased entries under a dated heading. It does not commit, tag or publish.
3. Commit and push to `main`, wait for CI, then tag that commit and push the tag:

   ```sh
   git commit -am "chore: release 1.1.0"
   git push origin main
   git tag v1.1.0
   git push origin v1.1.0
   ```

The [release workflow](.github/workflows/release.yml) checks that the tag is on `main`
and matches the version and changelog. It runs `pnpm test:sql`, `pnpm test:keys` and
`pnpm check`, then publishes the tested archive to npm and creates the GitHub release
with the changelog entries. If a job fails for an outside reason, choose **Re-run failed
jobs**. A version already published from the same archive is skipped. Never move a
published tag. Fix problems in a new patch version.

### First release

npm accepts a trusted publisher only for an existing package, so the first version
is published by hand. Follow the steps above with `1.0.0`. The `npm` job then fails
because it has no credentials. Publish the archive that the `verify` job tested:

```sh
gh run download <run-id> --name release --dir ../parker-release
npm login
npm publish ../parker-release/tthlaszlo-db-studio-1.0.0.tgz --access public
```

Then choose **Re-run failed jobs**. The `npm` job recognizes the archive and the
GitHub release is created.

Before pushing the tag of the second release, allow the workflow to publish. This needs
npm 11.15 or later and two-factor authentication. npm drops a new trusted publisher
that is not used within two days, so do not set it up earlier.

```sh
npm trust github @tthlaszlo/db-studio --file release.yml --repo tthlaszlo/parker --allow-publish
```

After that release, set the package's publishing access on npmjs.com to require
two-factor authentication and disallow tokens. No npm token is stored in GitHub.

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
