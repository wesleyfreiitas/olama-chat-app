import { and, count, desc, eq, inArray, ne } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { db, schema } from '../../db/client';
import { badRequest, notFound } from '../../lib/errors';
import { invalidateAgent } from '../../runtime/agent-store';
import { agentCreateSchema, agentUpdateSchema } from '../../schemas';
import type { AppEnv } from '../auth';
import { serializeAgent } from '../serialize';
import { validate } from '../validate';

export const agentRoutes = new Hono<AppEnv>();

async function assertToolsBelong(tenantId: string, toolIds: string[]) {
  if (!toolIds.length) return;
  const found = await db.select({ id: schema.tools.id }).from(schema.tools)
    .where(and(eq(schema.tools.tenantId, tenantId), inArray(schema.tools.id, toolIds)));
  if (found.length !== new Set(toolIds).size) throw badRequest('tool_ids contém tools que não existem neste tenant');
}

async function setAgentTools(agentId: string, toolIds: string[]) {
  await db.delete(schema.agentTools).where(eq(schema.agentTools.agentId, agentId));
  if (toolIds.length) await db.insert(schema.agentTools).values([...new Set(toolIds)].map((toolId) => ({ agentId, toolId })));
}

async function agentWithTools(tenantId: string, id: string) {
  const [agent] = await db.select().from(schema.agents).where(and(eq(schema.agents.id, id), eq(schema.agents.tenantId, tenantId)));
  if (!agent) throw notFound('Agente');
  const rows = await db.select({ tool: schema.tools }).from(schema.agentTools)
    .innerJoin(schema.tools, eq(schema.tools.id, schema.agentTools.toolId))
    .where(eq(schema.agentTools.agentId, id));
  return serializeAgent(agent, rows.map((r) => r.tool));
}

agentRoutes.get('/agents', validate('query', z.object({ include_archived: z.enum(['true', 'false']).optional() })), async (c) => {
  const tenant = c.get('tenant');
  const { include_archived } = c.req.valid('query');
  const rows = await db.select().from(schema.agents)
    .where(and(eq(schema.agents.tenantId, tenant.id), include_archived === 'true' ? undefined : ne(schema.agents.status, 'archived')))
    .orderBy(desc(schema.agents.updatedAt));
  const counts = await db.select({ agentId: schema.agentTools.agentId, n: count() }).from(schema.agentTools)
    .where(inArray(schema.agentTools.agentId, rows.map((r) => r.id).concat('00000000-0000-0000-0000-000000000000')))
    .groupBy(schema.agentTools.agentId);
  const byAgent = new Map(counts.map((r) => [r.agentId, r.n]));
  return c.json({ agents: rows.map((a) => ({ ...serializeAgent(a), tool_count: byAgent.get(a.id) ?? 0 })) });
});

agentRoutes.post('/agents', validate('json', agentCreateSchema), async (c) => {
  const tenant = c.get('tenant');
  const { tool_ids, ...body } = c.req.valid('json');
  if (tenant.settings?.max_steps_cap && body.max_steps > tenant.settings.max_steps_cap) {
    throw badRequest(`max_steps acima do máximo permitido para este tenant (${tenant.settings.max_steps_cap})`);
  }
  await assertToolsBelong(tenant.id, tool_ids ?? []);
  const [agent] = await db.insert(schema.agents).values({
    tenantId: tenant.id, name: body.name, systemPrompt: body.system_prompt, model: body.model, memory: body.memory,
    maxSteps: body.max_steps, fallbackReply: body.fallback_reply ?? null,
  }).returning();
  await setAgentTools(agent.id, tool_ids ?? []);
  return c.json(await agentWithTools(tenant.id, agent.id), 201);
});

agentRoutes.get('/agents/:id', async (c) => c.json(await agentWithTools(c.get('tenant').id, c.req.param('id'))));

// Editar incrementa `version`: cada execução registra a versão do prompt que a gerou.
agentRoutes.patch('/agents/:id', validate('json', agentUpdateSchema), async (c) => {
  const tenant = c.get('tenant');
  const id = c.req.param('id');
  const { tool_ids, ...body } = c.req.valid('json');
  const [current] = await db.select().from(schema.agents).where(and(eq(schema.agents.id, id), eq(schema.agents.tenantId, tenant.id)));
  if (!current) throw notFound('Agente');
  if (tenant.settings?.max_steps_cap && (body.max_steps ?? 0) > tenant.settings.max_steps_cap) {
    throw badRequest(`max_steps acima do máximo permitido para este tenant (${tenant.settings.max_steps_cap})`);
  }
  if (tool_ids) { await assertToolsBelong(tenant.id, tool_ids); await setAgentTools(id, tool_ids); }

  await db.update(schema.agents).set({
    ...(body.name !== undefined && { name: body.name }),
    ...(body.system_prompt !== undefined && { systemPrompt: body.system_prompt }),
    ...(body.model !== undefined && { model: body.model }),
    ...(body.memory !== undefined && { memory: body.memory }),
    ...(body.max_steps !== undefined && { maxSteps: body.max_steps }),
    ...(body.fallback_reply !== undefined && { fallbackReply: body.fallback_reply }),
    ...(body.status !== undefined && { status: body.status }),
    version: current.version + 1, updatedAt: new Date(),
  }).where(eq(schema.agents.id, id));
  invalidateAgent(id);
  return c.json(await agentWithTools(tenant.id, id));
});

agentRoutes.put('/agents/:id/tools', validate('json', z.object({ tool_ids: z.array(z.string().uuid()) })), async (c) => {
  const tenant = c.get('tenant');
  const id = c.req.param('id');
  const { tool_ids } = c.req.valid('json');
  const [current] = await db.select().from(schema.agents).where(and(eq(schema.agents.id, id), eq(schema.agents.tenantId, tenant.id)));
  if (!current) throw notFound('Agente');
  await assertToolsBelong(tenant.id, tool_ids);
  await setAgentTools(id, tool_ids);
  await db.update(schema.agents).set({ version: current.version + 1, updatedAt: new Date() }).where(eq(schema.agents.id, id));
  invalidateAgent(id);
  return c.json(await agentWithTools(tenant.id, id));
});

// "Excluir" arquiva: execuções e sessões antigas continuam consultáveis.
agentRoutes.delete('/agents/:id', async (c) => {
  const tenant = c.get('tenant');
  const id = c.req.param('id');
  const [updated] = await db.update(schema.agents).set({ status: 'archived', updatedAt: new Date() })
    .where(and(eq(schema.agents.id, id), eq(schema.agents.tenantId, tenant.id))).returning({ id: schema.agents.id });
  if (!updated) throw notFound('Agente');
  invalidateAgent(id);
  return c.json({ ok: true });
});
