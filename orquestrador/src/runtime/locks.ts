import { pool } from '../db/client';
import { HttpError } from '../lib/errors';

// Trava por conversa: mensagens da mesma sessão são processadas uma de cada vez, na ordem de chegada.
// - Fila em memória: preserva a ordem dentro do processo.
// - Advisory lock do Postgres: serializa entre várias instâncias da API.
const queues = new Map<string, Promise<unknown>>();

const LOCK_WAIT_MS = 120_000;

async function withAdvisoryLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(`set lock_timeout = ${LOCK_WAIT_MS}`);
    try {
      await client.query('select pg_advisory_lock(hashtextextended($1, 0))', [key]);
    } catch (err) {
      throw new HttpError(429, 'session_busy', `conversa ocupada: ${(err as Error).message}`);
    }
    try {
      return await fn();
    } finally {
      await client.query('select pg_advisory_unlock(hashtextextended($1, 0))', [key]).catch(() => {});
    }
  } finally {
    await client.query('reset lock_timeout').catch(() => {});
    client.release();
  }
}

export function withSessionLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
  const previous = queues.get(sessionId) ?? Promise.resolve();
  const run = previous.catch(() => {}).then(() => withAdvisoryLock(`session:${sessionId}`, fn));
  queues.set(sessionId, run);
  const cleanup = () => { if (queues.get(sessionId) === run) queues.delete(sessionId); };
  run.then(cleanup, cleanup);
  return run;
}
