import { defineConfig } from '@playwright/test'
export default defineConfig({
  testMatch: process.env.PARKER_KEYS_TEST
    ? '**/keys.integration.ts'
    : process.env.PARKER_SQL_TEST
      ? '**/sql.integration.ts'
      : '**/*.spec.ts',
  use: { baseURL: 'http://127.0.0.1:5173', channel: process.env.CHROME_CHANNEL },
  webServer: { command: 'pnpm dev --host 127.0.0.1 --strictPort', url: 'http://127.0.0.1:5173' },
})
