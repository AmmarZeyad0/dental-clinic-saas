// Platform admin CLI for the SaaS operator (you), not for clinics.
// Uses the migration (table owner) connection, so it can see every clinic.
//
//   npm run admin -- clinics
//   npm run admin -- set-status <clinicId> active|past_due|cancelled|trialing
//   npm run admin -- extend-trial <clinicId> <days>
import pg from 'pg';
import { config } from './config.js';

const [cmd, ...args] = process.argv.slice(2);
const client = new pg.Client({
  connectionString: config.migrationDatabaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: true } : undefined,
});

async function main() {
  await client.connect();
  switch (cmd) {
    case 'clinics': {
      const { rows } = await client.query(
        `select c.id, c.name, c.plan, c.subscription_status, c.trial_ends_at::date as trial_ends,
                (select count(*) from users u where u.clinic_id = c.id and u.active) as staff,
                (select count(*) from patients p where p.clinic_id = c.id) as patients
           from clinics c order by c.created_at`);
      console.table(rows);
      break;
    }
    case 'set-status': {
      const [id, status] = args;
      if (!['trialing', 'active', 'past_due', 'cancelled'].includes(status)) throw new Error('Unknown status');
      const r = await client.query('update clinics set subscription_status = $2 where id = $1', [id, status]);
      console.log(r.rowCount ? 'updated' : 'clinic not found');
      break;
    }
    case 'extend-trial': {
      const [id, days] = args;
      const r = await client.query(
        `update clinics set trial_ends_at = greatest(trial_ends_at, now()) + make_interval(days => $2::int),
                subscription_status = 'trialing' where id = $1`, [id, Number(days)]);
      console.log(r.rowCount ? 'updated' : 'clinic not found');
      break;
    }
    default:
      console.log('Commands: clinics | set-status <id> <status> | extend-trial <id> <days>');
  }
}

main()
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  })
  .finally(() => client.end());
