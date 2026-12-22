# Smoke test findings

Date: 2026-12-22. Commit: `6c45ac0` on `main`. Node.js 26.14.0 (the README asks for 24), pnpm 12.25.1, installed Google Chrome.

## Results

| Check                     | Result                               |
| ------------------------- | ------------------------------------ |
| Lint                      | Passed with 22 warnings, 133 infos   |
| Type check, build, size   | Passed                               |
| Unit tests                | 37/37 passed                         |
| Playwright e2e            | 66/66 passed                         |
| Package test              | Passed                               |
| Storybook regression      | 55/55 passed                         |
| Playground, manual        | No console errors observed           |
| SQL integration           | 3/3 passed: MariaDB, MySQL, Postgres |
| Key workspace integration | 2/2 passed: Redis, Valkey            |

The manual pass covered the sample data grid, Structure, running `SELECT 1`, PostgreSQL, Redis and the dark theme.

## Findings

### 1. Table list is scrolled sideways (layout bug)

The sidebar table list is shifted 18 px to the left on first load. "Tables (2)" reads as "ables (2)" and the row checkboxes are half hidden. Seen in the playground with MariaDB and PostgreSQL at a 1024x768 viewport.

Cause: inside `.list .relation` the table button takes the full row width next to the checkbox (measured: row 287 px, checkbox 13 px, button 287 px). The list overflows (`scrollWidth` 317, `clientWidth` 299) and `scrollIntoView` on the active item in `src/features/navigation.ts` also scrolls it horizontally.

Likely fix: let the button in `.list .relation button` (`src/styles.css`) take only the remaining width. Not applied or verified. The existing tests did not catch this.

### 2. Redis key count reads 0 while folders hold keys

The key sidebar shows "Keys · 0" when all keys are inside prefix folders. The counter in `src/features/keys.ts` counts only the keys at the current level. This may be intentional but is misleading.

### 3. Local environment: Playwright Chromium is not installed

The first e2e run failed before any test started. `CONTRIBUTING.md` documents `pnpm exec playwright install chromium`. Using the installed Chrome also works:

```bash
CHROME_CHANNEL=chrome pnpm check
```

The checks above were run step by step, not through this single command.
