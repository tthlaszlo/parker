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
