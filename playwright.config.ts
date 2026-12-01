import { defineConfig, devices } from '@playwright/test';

// End-to-end tests: a production build of the web app, the real API and a
// throwaway Postgres database. Run with `npm run e2e`.
const admin = new URL(process.env.E2E_PG_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres');
const dbHost = `${admin.hostname}:${admin.port || 5432}`;
const API_PORT = 4100;
const WEB_PORT = 5180;
const external = !!process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 4,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  use: {
    baseURL: process.env.E2E_BASE_URL ?? `http://localhost:${WEB_PORT}`,
    trace: 'off',
    screenshot: 'only-on-failure',
    locale: 'en-GB',
    timezoneId: 'Asia/Amman',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1366, height: 860 } }, testIgnore: /layout\.spec/ },
    { name: 'layout', testMatch: /layout\.spec/ },
  ],
  webServer: [
    {
      // Stand-in for JoFotara, which has no test environment.
      command: 'npx tsx apps/api/test/jofotara-mock-server.ts',
      url: 'http://127.0.0.1:4290/health',
      reuseExistingServer: false,
      timeout: 60_000,
      env: { JOFOTARA_MOCK_PORT: '4290', JOFOTARA_MOCK_HOST: process.env.JOFOTARA_MOCK_HOST ?? '127.0.0.1' },
    },
    // With E2E_BASE_URL the app is already running (CI release check: the production
    // Docker images via docker-compose.ci.yml), so only the simulator is started here.
    ...(external ? [] : [
      {
        command: 'node e2e/prepare-db.mjs && npx tsx apps/api/src/server.ts',
        url: `http://localhost:${API_PORT}/api/health`,
        reuseExistingServer: false,
        timeout: 120_000,
        env: {
          PORT: String(API_PORT),
          NODE_ENV: 'development',
          DATABASE_URL: `postgres://clinic_e2e_api:e2e_only@${dbHost}/clinic_e2e`,
          E2E_PG_ADMIN_URL: admin.toString(),
          STORAGE_LOCAL_DIR: '/tmp/clinic-e2e-uploads',
          SMS_DRIVER: 'console',
          AUTH_RATE_LIMIT: '10000',
          JOFOTARA_URL: 'http://127.0.0.1:4290',
        },
      },
      {
        // The real production bundle, not the dev server.
        command: `npm run build -w apps/web && npx vite preview apps/web --port ${WEB_PORT} --strictPort`,
        url: `http://localhost:${WEB_PORT}/login`,
        reuseExistingServer: false,
        timeout: 180_000,
        env: { API_PROXY: `http://localhost:${API_PORT}` },
      },
    ]),
  ],
});
