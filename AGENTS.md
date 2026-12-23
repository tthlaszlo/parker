# Working on Parker

- Keep the library browser-only. Use strict TypeScript and native browser APIs.
- Keep host-specific behavior behind documented callbacks. Use only synthetic fixtures.
- Write documentation, code comments and commit messages in English.
- Keep the initial module free of third-party runtime imports. Explain new dependencies and measure their bundle impact. Load optional features on demand.
- Quote SQL identifiers, bind values and keep dialect differences in the SQL generator. Never retry writes automatically.
- Treat data as text. Avoid logging queries, results, headers and credentials.
- Keep component state isolated. Cancel work on disconnect or connection changes.
- For UI changes, update the affected Storybook stories and check neighboring states in `stories/regression.integration.ts`.
- Run `pnpm check` before submitting changes. Update docs and tests alongside APIs.

## Commits and changelog

- Start commit subjects with a type: `feat`, `fix`, `perf`, `docs`, `test`, `build`, `refactor` or `chore`, with an optional scope. Add `!` for breaking changes, such as `feat(api)!: ...`. The release script finds undocumented changes by these prefixes.
- Add user-visible changes to `## Unreleased` in `CHANGELOG.md` in the same commit. Leave out internal work and fixes to features that are not released yet; correct the existing entry instead.
- Write one entry per change, for users and hosts. Start with a past tense verb, name the affected UI label or option, and say what hosts must do when updating.
- Entries become the release notes unchanged. Never edit the section of a released version.

## Releases

- Release only when a maintainer asks. Pushing a `v*` tag publishes to npm, which cannot be undone.
- Choose the version from the unreleased entries: `major` for breaking changes, `minor` for new features, `patch` for fixes only.
- Run `pnpm release:prepare <major|minor|patch|x.y.z>` on an up-to-date, clean `main`. Do not edit the version or release headings by hand.
- If it lists commits without changelog entries, check each one and add what users should know. Pass `--reviewed` only after that.
- Commit as `chore: release x.y.z`, push `main`, wait for CI to pass, then tag that commit `vx.y.z` and push the tag.
- Never move or reuse a published tag, and never publish an archive the workflow did not test. Fix problems in a new patch version.
- When changing `.github/workflows/release.yml`, keep its file name, since npm trusts the workflow by name. Keep the pnpm version there and in `ci.yml` in step with `package.json`, and its container images in step with the integration tests.
- See [CONTRIBUTING.md](CONTRIBUTING.md#releasing) for the full steps, including the manual first release.
