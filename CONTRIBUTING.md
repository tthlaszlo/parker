# Contributing to Parker

Use Node.js 24 and the pnpm version pinned in package.json. Run `pnpm install --frozen-lockfile`, then `pnpm dev` for the sample playground.

Keep changes focused. Include a synthetic reproduction for bug fixes. Check both themes and keyboard navigation for UI changes. Explain the cost of any new dependency.

Run `pnpm exec playwright install chromium`, `pnpm format` and `pnpm check`. Open a pull request describing the behavior, tests and bundle impact. See [AGENTS.md](AGENTS.md) for project conventions.
