import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { config, rootDir } from '../config';

/** Aplica migrations/*.sql em ordem, cada uma numa transação, registrando em _migrations. */
export async function migrate(connectionString: string = process.env.TEST_DATABASE_URL ?? config.DATABASE_URL): Promise<string[]> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query('select pg_advisory_lock(727274)');
    await client.query('create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())');
    const done = new Set((await client.query('select name from _migrations')).rows.map((r) => r.name as string));
    const dir = join(rootDir, 'migrations');
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(file)) continue;
      await client.query('begin');
      try {
        await client.query(readFileSync(join(dir, file), 'utf8'));
        await client.query('insert into _migrations (name) values ($1)', [file]);
        await client.query('commit');
        applied.push(file);
      } catch (err) {
        await client.query('rollback');
        throw new Error(`migration ${file} falhou: ${(err as Error).message}`);
      }
    }
  } finally {
    await client.query('select pg_advisory_unlock(727274)').catch(() => {});
    await client.end();
  }
  return applied;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  migrate()
    .then((applied) => { console.log(applied.length ? `migrations aplicadas: ${applied.join(', ')}` : 'banco já está atualizado'); })
    .catch((err) => { console.error(err.message); process.exit(1); });
}
