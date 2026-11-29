import { and, desc, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { db, pool, schema } from '../../db/client';
import { encryptSecret, generateApiKey, hashApiKey } from '../../lib/crypto';
import { badRequest, notFound } from '../../lib/errors';
import { clearMemory } from '../../runtime/memory';
import type { AppEnv } from '../auth';
import { validate } from '../validate';

export const accountRoutes = new Hono<AppEnv>();

// ---------- Sessões / memória ----------
accountRoutes.get('/sessions', validate('query', z.object({ agent_id: z.string().uuid() })), async (c) => {
  const { agent_id } = c.req.valid('query');
  const rows = await db.select({
    id: schema.sessions.id, external_id: schema.sessions.externalId, created_at: schema.sessions.createdAt,
    messages: sql<number>`(select count(*)::int from messages m where m.session_id = ${schema.sessions.id})`,
  }).from(schema.sessions)
    .where(and(eq(schema.sessions.tenantId, c.get('tenant').id), eq(schema.sessions.agentId, agent_id)))
    .orderBy(desc(schema.sessions.createdAt)).limit(200);
  return c.json({ sessions: rows });
});

// `:id` é o id da sessão; ou o session_id do canal, junto de ?agent_id=.
accountRoutes.delete('/sessions/:id/memory', async (c) => {
  const tenant = c.get('tenant');
  const id = c.req.param('id');
  const agentId = c.req.query('agent_id');
  const isUuid = /^[0-9a-f-]{36}$/i.test(id);
  const [session] = await db.select().from(schema.sessions).where(and(
    eq(schema.sessions.tenantId, tenant.id),
    isUuid && !agentId ? eq(schema.sessions.id, id) : and(eq(schema.sessions.externalId, id), agentId ? eq(schema.sessions.agentId, agentId) : undefined),
  ));
  if (!session) throw notFound('Sessão');
  return c.json({ ok: true, deleted_messages: await clearMemory(session.id) });
});

// ---------- Segredos (valores nunca são devolvidos) ----------
accountRoutes.get('/secrets', async (c) => {
  const rows = await db.select({ name: schema.secrets.name, created_at: schema.secrets.createdAt }).from(schema.secrets)
    .where(eq(schema.secrets.tenantId, c.get('tenant').id)).orderBy(schema.secrets.name);
  return c.json({ secrets: rows });
});

accountRoutes.put('/secrets/:name', validate('json', z.object({ value: z.string().min(1) })), async (c) => {
  const name = c.req.param('name');
  if (!/^[A-Za-z0-9_.-]{1,80}$/.test(name)) throw badRequest('nome do segredo: letras, números, _ . - (até 80)');
  const ciphertext = encryptSecret(c.req.valid('json').value);
  await db.insert(schema.secrets).values({ tenantId: c.get('tenant').id, name, ciphertext })
    .onConflictDoUpdate({ target: [schema.secrets.tenantId, schema.secrets.name], set: { ciphertext } });
  return c.json({ ok: true, name });
});

accountRoutes.delete('/secrets/:name', async (c) => {
  const deleted = await db.delete(schema.secrets)
    .where(and(eq(schema.secrets.tenantId, c.get('tenant').id), eq(schema.secrets.name, c.req.param('name')))).returning({ id: schema.secrets.id });
  if (!deleted.length) throw notFound('Segredo');
  return c.json({ ok: true });
});

// ---------- Tenant ----------
accountRoutes.get('/tenant', (c) => {
  const t = c.get('tenant');
  return c.json({ id: t.id, name: t.name, settings: t.settings, created_at: t.createdAt });
});

// Limites (rpm, tokens/dia, max_steps) são definidos pelo operador via CLI; o tenant só controla o mascaramento.
accountRoutes.patch('/tenant', validate('json', z.object({ mask_pii: z.boolean() })), async (c) => {
  const t = c.get('tenant');
  const settings = { ...t.settings, mask_pii: c.req.valid('json').mask_pii };
  await db.update(schema.tenants).set({ settings }).where(eq(schema.tenants.id, t.id));
  return c.json({ ok: true, settings });
});

accountRoutes.post('/tenant/rotate-key', async (c) => {
  const apiKey = generateApiKey();
  await db.update(schema.tenants).set({ apiKeyHash: hashApiKey(apiKey) }).where(eq(schema.tenants.id, c.get('tenant').id));
  return c.json({ api_key: apiKey, note: 'Guarde agora: a chave anterior deixou de funcionar e esta não será exibida de novo.' });
});

// ---------- Preços por modelo (custo das execuções) ----------
accountRoutes.get('/model-prices', async (c) => {
  const rows = await db.select().from(schema.modelPrices).where(eq(schema.modelPrices.tenantId, c.get('tenant').id));
  return c.json({ prices: rows.map((r) => ({ provider: r.provider, model: r.model, input_per_mtok: Number(r.inputPerMtok), output_per_mtok: Number(r.outputPerMtok) })) });
});

accountRoutes.put('/model-prices', validate('json', z.object({
  provider: z.string().min(1), model: z.string().min(1), input_per_mtok: z.number().min(0), output_per_mtok: z.number().min(0),
})), async (c) => {
  const b = c.req.valid('json');
  const values = { tenantId: c.get('tenant').id, provider: b.provider, model: b.model, inputPerMtok: String(b.input_per_mtok), outputPerMtok: String(b.output_per_mtok) };
  await db.insert(schema.modelPrices).values(values)
    .onConflictDoUpdate({ target: [schema.modelPrices.tenantId, schema.modelPrices.provider, schema.modelPrices.model], set: { inputPerMtok: values.inputPerMtok, outputPerMtok: values.outputPerMtok } });
  return c.json({ ok: true });
});

// ---------- Painel: execuções, erros, tokens, custo, p95 e tools mais chamadas ----------
const statsQuery = z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional(), agent_id: z.string().uuid().optional() });

accountRoutes.get('/stats', validate('query', statsQuery), async (c) => {
  const tenantId = c.get('tenant').id;
  const q = c.req.valid('query');
  const to = q.to ?? new Date();
  const from = q.from ?? new Date(to.getTime() - 7 * 86_400_000);
  const agentFilter = q.agent_id ?? null;
  const params = [tenantId, from, to, agentFilter];

  const totals = await pool.query(`
    select count(*)::int as runs,
           count(*) filter (where status = 'error')::int as errors,
           coalesce(sum(tokens_in), 0)::bigint as tokens_in,
           coalesce(sum(tokens_out), 0)::bigint as tokens_out,
           coalesce(sum(cost_usd), 0)::float as cost_usd,
           coalesce(percentile_cont(0.95) within group (order by extract(epoch from (finished_at - started_at)) * 1000), 0)::int as p95_ms
    from runs where tenant_id = $1 and started_at between $2 and $3 and ($4::uuid is null or agent_id = $4)`, params);

  const perDay = await pool.query(`
    select to_char(date_trunc('day', started_at), 'YYYY-MM-DD') as day, count(*)::int as runs,
           count(*) filter (where status = 'error')::int as errors,
           coalesce(sum(tokens_in + tokens_out), 0)::bigint as tokens, coalesce(sum(cost_usd), 0)::float as cost_usd
    from runs where tenant_id = $1 and started_at between $2 and $3 and ($4::uuid is null or agent_id = $4)
    group by 1 order by 1`, params);

  const perAgent = await pool.query(`
    select a.id as agent_id, a.name, count(*)::int as runs, count(*) filter (where r.status = 'error')::int as errors,
           coalesce(sum(r.tokens_in + r.tokens_out), 0)::bigint as tokens, coalesce(sum(r.cost_usd), 0)::float as cost_usd
    from runs r join agents a on a.id = r.agent_id
    where r.tenant_id = $1 and r.started_at between $2 and $3 and ($4::uuid is null or r.agent_id = $4)
    group by a.id, a.name order by runs desc`, params);

  const topTools = await pool.query(`
    select s.name, count(*)::int as calls, count(*) filter (where s.error is not null)::int as errors,
           coalesce(avg(s.latency_ms), 0)::int as avg_ms
    from run_steps s join runs r on r.id = s.run_id
    where s.kind = 'tool' and r.tenant_id = $1 and r.started_at between $2 and $3 and ($4::uuid is null or r.agent_id = $4)
    group by s.name order by calls desc limit 10`, params);

  const t = totals.rows[0];
  return c.json({
    range: { from, to },
    totals: { runs: t.runs, errors: t.errors, error_rate: t.runs ? t.errors / t.runs : 0, tokens_in: Number(t.tokens_in), tokens_out: Number(t.tokens_out), cost_usd: t.cost_usd, p95_latency_ms: t.p95_ms },
    per_day: perDay.rows.map((r) => ({ ...r, tokens: Number(r.tokens) })),
    per_agent: perAgent.rows.map((r) => ({ ...r, tokens: Number(r.tokens) })),
    top_tools: topTools.rows,
  });
});

