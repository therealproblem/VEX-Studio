import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  fullyParallel: true,
  use: { baseURL: 'http://localhost:51010', viewport: { width: 1280, height: 800 } },
  webServer: { command: 'npm run dev -- --strictPort', port: 51010, reuseExistingServer: true },
})
