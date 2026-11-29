import { readFileSync } from 'node:fs';
import pg from 'pg';
import { config } from './config.js';

export function sslOptions(): pg.ClientConfig['ssl'] {
  if (!config.databaseSsl) return undefined;
  return {
    rejectUnauthorized: true,
    ca: config.databaseSslCaFile ? readFileSync(config.databaseSslCaFile, 'utf8') : undefined,
  };
}

// Return NUMERIC as string (exact money values) and DATE as plain 'YYYY-MM-DD'.
pg.types.setTypeParser(1082, (v) => v);

export type Db = pg.PoolClient;

let pool: pg.Pool | null = null;

export function getPool(): pg.Pool {
  if (!pool) {
    pool = new pg.Pool({
      connectionString: config.databaseUrl,
      ssl: sslOptions(),
      max: 10,
    });
  }
  return pool;
}

export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
  }
}

/**
 * Runs fn inside a transaction scoped to one clinic. Row-Level Security
 * uses app.clinic_id, so every query in fn only ever sees this clinic's rows,
 * even if a WHERE clause is forgotten.
 */
export async function withTenant<T>(
  clinicId: string,
  userId: string | null,
  fn: (db: Db) => Promise<T>,
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('begin');
    await client.query(
      "select set_config('app.clinic_id', $1, true), set_config('app.user_id', $2, true)",
      [clinicId, userId ?? ''],
    );
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Runs fn without tenant context. Only SECURITY DEFINER auth functions return rows here. */
export async function withoutTenant<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}
