import { createApp } from './app.js';
import { config } from './config.js';
import { closePool } from './db.js';

const server = createApp().listen(config.port, () => {
  console.log(JSON.stringify({ level: 'info', msg: `api listening on ${config.port}`, env: config.env }));
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    server.close(() => void closePool().then(() => process.exit(0)));
    setTimeout(() => process.exit(1), 10_000).unref();
  });
}
