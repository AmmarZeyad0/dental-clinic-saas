import { config } from './config.js';
import { closePool } from './db.js';
import { runEinvoiceQueue } from './einvoicing.js';
import { runReminders } from './reminders.js';

let stopping = false;

async function loop() {
  while (!stopping) {
    const started = Date.now();
    try {
      const stats = await runReminders();
      console.log(JSON.stringify({ level: 'info', msg: 'reminder run', ms: Date.now() - started, ...stats }));
    } catch (err) {
      console.error(JSON.stringify({ level: 'error', msg: 'reminder loop error', error: (err as Error).message }));
    }
    try {
      // E-invoices the API could not send right away (JoFotara down, API restarted mid-send).
      const stats = await runEinvoiceQueue();
      if (stats.clinics) console.log(JSON.stringify({ level: 'info', msg: 'einvoice run', ...stats }));
    } catch (err) {
      console.error(JSON.stringify({ level: 'error', msg: 'einvoice loop error', error: (err as Error).message }));
    }
    await new Promise((r) => setTimeout(r, config.workerIntervalMs));
  }
  await closePool();
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    stopping = true;
    setTimeout(() => process.exit(0), 10_000).unref();
  });
}

console.log(JSON.stringify({ level: 'info', msg: 'worker started', sms: config.sms.driver, intervalMs: config.workerIntervalMs }));
void loop();
