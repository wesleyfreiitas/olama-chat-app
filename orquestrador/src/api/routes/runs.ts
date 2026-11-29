import { and, desc, eq, gte, lt, lte } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { db, schema } from '../../db/client';
import { notFound } from '../../lib/errors';
import type { AppEnv } from '../auth';
import { serializeRun, serializeStep } from '../serialize';
import { validate } from '../validate';

export const runRoutes = new Hono<AppEnv>();

const listQuery = z.object({
  agent_id: z.string().uuid().optional(),
  status: z.enum(['running', 'success', 'error']).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  before: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

runRoutes.get('/runs', validate('query', listQuery), async (c) => {
  const tenant = c.get('tenant');
  const q = c.req.valid('query');
  const rows = await db.select({ run: schema.runs, agentName: schema.agents.name }).from(schema.runs)
    .innerJoin(schema.agents, eq(schema.agents.id, schema.runs.agentId))
    .where(and(
      eq(schema.runs.tenantId, tenant.id),
      q.agent_id ? eq(schema.runs.agentId, q.agent_id) : undefined,
      q.status ? eq(schema.runs.status, q.status) : undefined,
      q.from ? gte(schema.runs.startedAt, q.from) : undefined,
      q.to ? lte(schema.runs.startedAt, q.to) : undefined,
      q.before ? lt(schema.runs.startedAt, q.before) : undefined,
    ))
    .orderBy(desc(schema.runs.startedAt))
    .limit(q.limit);
  const last = rows.at(-1);
  return c.json({
    runs: rows.map((r) => ({ ...serializeRun(r.run), agent_name: r.agentName })),
    next_before: rows.length === q.limit && last ? last.run.startedAt : null,
  });
});

runRoutes.get('/runs/:id', async (c) => {
  const tenant = c.get('tenant');
  const [run] = await db.select().from(schema.runs).where(and(eq(schema.runs.id, c.req.param('id')), eq(schema.runs.tenantId, tenant.id)));
  if (!run) throw notFound('Execução');
  const steps = await db.select().from(schema.runSteps).where(eq(schema.runSteps.runId, run.id)).orderBy(schema.runSteps.idx);
  const children = await db.select({ id: schema.runs.id }).from(schema.runs).where(eq(schema.runs.parentRunId, run.id));
  return c.json({ ...serializeRun(run), steps: steps.map(serializeStep), child_run_ids: children.map((r) => r.id) });
});
