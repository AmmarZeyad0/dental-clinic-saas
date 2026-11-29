// Shared test database settings. Override with TEST_PG_HOST / TEST_PG_PASSWORD in CI.
const host = process.env.TEST_PG_HOST ?? 'localhost';
const port = process.env.TEST_PG_PORT ?? '5432';
const pw = process.env.TEST_PG_PASSWORD ?? 'postgres';

export const testEnv = {
  NODE_ENV: 'test',
  TEST_PG_ADMIN_URL: `postgres://postgres:${pw}@${host}:${port}/postgres`,
  MIGRATION_DATABASE_URL: `postgres://postgres:${pw}@${host}:${port}/clinic_test`,
  DATABASE_URL: `postgres://clinic_api_test:test@${host}:${port}/clinic_test`,
  STORAGE_LOCAL_DIR: '/tmp/clinic-test-uploads',
  SMS_DRIVER: 'console',
};
