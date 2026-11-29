import { PgBoss } from 'pg-boss';
import { config } from '../config';
import { pool } from '../db/client';
import { processDocument } from '../knowledge/ingest';

const INGEST = 'kb-ingest';
const RETENTION = 'retention-cleanup';

let boss: PgBoss | null = null;

/** Limpeza diária: run_steps por 90 dias, runs por 1 ano. */
export async function cleanupRetention(): Promise<{ steps: number; runs: number }> {
  const steps = await pool.query(`delete from run_steps where created_at < now() - interval '90 days'`);
  const runs = await pool.query(`delete from runs where started_at < now() - interval '1 year'`);
  return { steps: steps.rowCount ?? 0, runs: runs.rowCount ?? 0 };
}

export async function startQueue(): Promise<void> {
  boss = new PgBoss(process.env.TEST_DATABASE_URL ?? config.DATABASE_URL);
  boss.on('error', (err) => console.error('[queue]', err.message));
  await boss.start();
  await boss.createQueue(INGEST, { retryLimit: 2, retryDelay: 10, retryBackoff: true });
  await boss.createQueue(RETENTION);

  if (config.QUEUE_WORKER) {
    await boss.work<{ documentId: string }>(INGEST, async (jobs) => {
      for (const job of jobs) await processDocument(job.data.documentId);
    });
    await boss.work(RETENTION, async () => {
      const removed = await cleanupRetention();
      console.log(`[retention] removidos ${removed.steps} passos e ${removed.runs} execuções`);
    });
    await boss.schedule(RETENTION, '0 3 * * *');
  }
}

export async function stopQueue(): Promise<void> {
  await boss?.stop({ graceful: true, timeout: 10_000 }).catch(() => {});
  boss = null;
}

/** Enfileira a ingestão. Sem fila iniciada (ex.: testes), processa na hora em segundo plano. */
export async function enqueueIngestion(documentId: string): Promise<void> {
  if (boss) { await boss.send(INGEST, { documentId }); return; }
  setImmediate(() => { processDocument(documentId).catch((e) => console.error('[ingest]', e.message)); });
}
