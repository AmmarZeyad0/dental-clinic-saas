import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { config } from './config.js';
import { sslOptions } from './db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// Works from src/ (tsx) and dist/ (compiled).
const migrationsDir = path.resolve(here, '..', 'migrations');

/**
 * Creates (or updates the password of) the login role the API uses, and makes
 * it a member of clinic_app so it is subject to Row-Level Security.
 * Runs only when APP_DB_USER and APP_DB_PASSWORD are set (ECS migrate task, docker-compose).
 */
async function ensureAppRole(client: pg.Client, log: (m: string) => void) {
  const user = process.env.APP_DB_USER;
  const password = process.env.APP_DB_PASSWORD;
  if (!user || !password) return;
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(user)) throw new Error('APP_DB_USER must be a simple lowercase identifier');
  const exists = (await client.query('select 1 from pg_roles where rolname = $1', [user])).rowCount;
  const pw = client.escapeLiteral(password);
  await client.query(exists ? `alter role ${user} with login password ${pw}` : `create role ${user} login password ${pw}`);
  await client.query(`grant clinic_app to ${user}`);
  log(`app role ${user} ready`);
}

export async function migrate(connectionString = config.migrationDatabaseUrl, log = console.log): Promise<void> {
  const client = new pg.Client({
    connectionString,
    ssl: sslOptions(),
  });
  await client.connect();
  try {
    await client.query('select pg_advisory_lock(727274)');
    await client.query(
      'create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())',
    );
    const applied = new Set(
      (await client.query<{ name: string }>('select name from schema_migrations')).rows.map((r) => r.name),
    );
    const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = await readFile(path.join(migrationsDir, file), 'utf8');
      log(`applying ${file}`);
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into schema_migrations (name) values ($1)', [file]);
        await client.query('commit');
      } catch (err) {
        await client.query('rollback');
        throw err;
      }
    }
    log('migrations up to date');
    await ensureAppRole(client, log);
  } finally {
    await client.query('select pg_advisory_unlock(727274)').catch(() => {});
    await client.end();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  migrate().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
