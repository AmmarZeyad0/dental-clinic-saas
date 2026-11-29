import pg from 'pg';
import { testEnv } from './env.js';

export default async function setup() {
  Object.assign(process.env, testEnv);
  const admin = new pg.Client({ connectionString: testEnv.TEST_PG_ADMIN_URL });
  await admin.connect();
  await admin.query('drop database if exists clinic_test with (force)');
  await admin.query('create database clinic_test');
  await admin.query(`do $$ begin
      if not exists (select 1 from pg_roles where rolname = 'clinic_api_test') then
        create role clinic_api_test login password 'test';
      end if;
    end $$`);
  await admin.end();

  const { migrate } = await import('../src/migrate.js');
  await migrate(testEnv.MIGRATION_DATABASE_URL, () => {});

  const db = new pg.Client({ connectionString: testEnv.MIGRATION_DATABASE_URL });
  await db.connect();
  await db.query('grant clinic_app to clinic_api_test');
  await db.end();
}
