// Runs the JoFotara simulator as its own process, for the end-to-end tests:
//   JOFOTARA_MOCK_PORT=4290 npx tsx apps/api/test/jofotara-mock-server.ts
import { startJofotaraMock } from './jofotara-mock.js';

// JOFOTARA_MOCK_HOST=0.0.0.0 lets Docker containers reach it (CI release check).
const mock = await startJofotaraMock(undefined, Number(process.env.JOFOTARA_MOCK_PORT ?? 4290), process.env.JOFOTARA_MOCK_HOST ?? '127.0.0.1');
console.log(`jofotara simulator on ${mock.url}`);
