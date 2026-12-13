import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: '../stories',
  testMatch: '**/*.integration.ts',
  use: { baseURL: 'http://127.0.0.1:6007', channel: process.env.CHROME_CHANNEL },
  webServer: {
    cwd: '..',
    command:
      'pnpm exec vite preview --outDir storybook-static --host 127.0.0.1 --port 6007 --strictPort',
    url: 'http://127.0.0.1:6007',
  },
})
