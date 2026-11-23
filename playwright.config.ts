import { defineConfig } from '@playwright/test';

// UI smoke test against test/e2e/serve.ts (fixture data, no GitHub).
// Needs the built web app: npm run build:web first.
export default defineConfig({
  testDir: 'test/e2e',
  timeout: 30_000,
  reporter: process.env.CI ? 'github' : 'list',
  use: { baseURL: 'http://localhost:18087', trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: 'npx tsx test/e2e/serve.ts',
    url: 'http://localhost:18087/healthz',
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
