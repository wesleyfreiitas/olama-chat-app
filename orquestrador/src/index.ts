import { serve } from '@hono/node-server';
import { createApp } from './api/app';
import { config } from './config';
import { pool } from './db/client';
import { migrate } from './db/migrate';
import { startQueue, stopQueue } from './queue/queue';

const applied = await migrate();
if (applied.length) console.log(`[db] migrations aplicadas: ${applied.join(', ')}`);

await startQueue();

const server = serve({ fetch: createApp().fetch, port: config.PORT }, (info) => {
  console.log(`Orquestrador em http://localhost:${info.port}  (admin: /admin, saúde: /health)`);
});

async function shutdown(signal: string) {
  console.log(`\n[${signal}] encerrando…`);
  server.close();
  await stopQueue();
  await pool.end().catch(() => {});
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
