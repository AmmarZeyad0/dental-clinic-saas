// Fresh database for an end-to-end run: drop, create, migrate (which also
// creates the RLS-bound login role the API uses). Called by playwright.config.ts.
import { execFileSync } from 'node:child_process';
import pg from 'pg';

const admin = process.env.E2E_PG_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5432/postgres';
const base = new URL(admin);

const c = new pg.Client({ connectionString: admin });
await c.connect();
await c.query('drop database if exists clinic_e2e with (force)');
await c.query('create database clinic_e2e');
await c.end();

base.pathname = '/clinic_e2e';
execFileSync('npx', ['tsx', 'apps/api/src/migrate.ts'], {
  stdio: 'inherit',
  env: { ...process.env, MIGRATION_DATABASE_URL: base.toString(), APP_DB_USER: 'clinic_e2e_api', APP_DB_PASSWORD: 'e2e_only' },
});
