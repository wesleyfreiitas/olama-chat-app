import { and, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { db, schema } from '../../db/client';
import { badRequest, HttpError, notFound } from '../../lib/errors';
import { invalidateAllAgents, type ToolRow } from '../../runtime/agent-store';
import { runAgent } from '../../runtime/agent-runtime';
import { RunLogger } from '../../runtime/run-logger';
import { buildTools } from '../../runtime/tools/registry';
import type { ToolContext } from '../../runtime/tools/types';
import { parseToolConfig, toolCreateSchema, toolUpdateSchema, type ToolType } from '../../schemas';
import type { AppEnv } from '../auth';
import { serializeTool } from '../serialize';
import { validate } from '../validate';

export const toolRoutes = new Hono<AppEnv>();

/** Valida o config por tipo e garante que base/agente referenciados pertencem ao mesmo tenant. */
async function normalizeConfig(tenantId: string, type: ToolType, config: unknown): Promise<Record<string, unknown>> {
  let parsed: Record<string, unknown>;
  try { parsed = parseToolConfig(type, config); } catch (err) {
    throw badRequest(`config inválido para tool "${type}": ${(err as Error).message}`);
  }
  if (type === 'knowledge_base') {
    const [kb] = await db.select({ id: schema.knowledgeBases.id }).from(schema.knowledgeBases)
      .where(and(eq(schema.knowledgeBases.id, parsed.kb_id as string), eq(schema.knowledgeBases.tenantId, tenantId)));
    if (!kb) throw badRequest('kb_id não existe neste tenant');
  }
  if (type === 'agent') {
    const [agent] = await db.select({ id: schema.agents.id }).from(schema.agents)
      .where(and(eq(schema.agents.id, parsed.agent_id as string), eq(schema.agents.tenantId, tenantId)));
    if (!agent) throw badRequest('agent_id não existe neste tenant');
  }
  return parsed;
}

async function getTool(tenantId: string, id: string): Promise<ToolRow> {
  const [row] = await db.select().from(schema.tools).where(and(eq(schema.tools.id, id), eq(schema.tools.tenantId, tenantId)));
  if (!row) throw notFound('Tool');
  return row;
}

// O Drizzle embrulha o erro do driver; o código do Postgres fica em `cause`.
const isUniqueViolation = (e: unknown) => [e, (e as { cause?: unknown })?.cause].some((x) => (x as { code?: string })?.code === '23505');

toolRoutes.get('/tools', async (c) => {
  const rows = await db.select().from(schema.tools).where(eq(schema.tools.tenantId, c.get('tenant').id)).orderBy(desc(schema.tools.createdAt));
  return c.json({ tools: rows.map(serializeTool) });
});

toolRoutes.post('/tools', validate('json', toolCreateSchema), async (c) => {
  const tenant = c.get('tenant');
  const body = c.req.valid('json');
  const config = await normalizeConfig(tenant.id, body.type, body.config);
  try {
    const [row] = await db.insert(schema.tools).values({
      tenantId: tenant.id, type: body.type, name: body.name, description: body.description, inputSchema: body.input_schema ?? null, config,
    }).returning();
    return c.json(serializeTool(row), 201);
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, 'conflict', `já existe uma tool chamada "${body.name}"`);
    throw err;
  }
});

toolRoutes.get('/tools/:id', async (c) => c.json(serializeTool(await getTool(c.get('tenant').id, c.req.param('id')))));

/**
 * O nome da tool é o identificador que o modelo vê, e o prompt o cita pelo nome (como no n8n).
 * Ao renomear, lista os agentes ligados à tool cujo prompt ainda cita o nome antigo. O prompt não é alterado.
 */
async function agentsCitingName(tenantId: string, toolId: string, oldName: string) {
  const linked = await db.select({ id: schema.agents.id, name: schema.agents.name, prompt: schema.agents.systemPrompt })
    .from(schema.agentTools).innerJoin(schema.agents, eq(schema.agents.id, schema.agentTools.agentId))
    .where(and(eq(schema.agentTools.toolId, toolId), eq(schema.agents.tenantId, tenantId)));
  const word = new RegExp(`(^|[^A-Za-z0-9_])${oldName}(?![A-Za-z0-9_])`);
  return linked.filter((a) => word.test(a.prompt))
    .map((a) => ({ agent_id: a.id, agent_name: a.name, message: `o prompt de "${a.name}" ainda cita "${oldName}"` }));
}

toolRoutes.patch('/tools/:id', validate('json', toolUpdateSchema), async (c) => {
  const tenant = c.get('tenant');
  const current = await getTool(tenant.id, c.req.param('id'));
  const body = c.req.valid('json');
  const type = (body.type ?? current.type) as ToolType;
  const config = body.config !== undefined || body.type !== undefined
    ? await normalizeConfig(tenant.id, type, body.config ?? current.config) : undefined;
  try {
    const [row] = await db.update(schema.tools).set({
      ...(body.type !== undefined && { type: body.type }),
      ...(body.name !== undefined && { name: body.name }),
      ...(body.description !== undefined && { description: body.description }),
      ...(body.input_schema !== undefined && { inputSchema: body.input_schema }),
      ...(config !== undefined && { config }),
    }).where(eq(schema.tools.id, current.id)).returning();
    invalidateAllAgents();
    const warnings = body.name !== undefined && body.name !== current.name
      ? await agentsCitingName(tenant.id, current.id, current.name) : [];
    return c.json({ ...serializeTool(row), ...(warnings.length && { warnings }) });
  } catch (err) {
    if (isUniqueViolation(err)) throw new HttpError(409, 'conflict', `já existe uma tool chamada "${body.name}"`);
    throw err;
  }
});

toolRoutes.delete('/tools/:id', async (c) => {
  const tool = await getTool(c.get('tenant').id, c.req.param('id'));
  await db.delete(schema.tools).where(eq(schema.tools.id, tool.id));
  invalidateAllAgents();
  return c.json({ ok: true });
});

// Executa a tool isolada, sem modelo. Para tools `mcp` (que expõem várias), informe `tool_name`.
toolRoutes.post('/tools/:id/test', validate('json', z.object({
  args: z.record(z.string(), z.unknown()).default({}),
  tool_name: z.string().optional(),
})), async (c) => {
  const tenant = c.get('tenant');
  const row = await getTool(tenant.id, c.req.param('id'));
  const { args, tool_name } = c.req.valid('json');

  const ctx: ToolContext = {
    tenantId: tenant.id, runId: 'test', logger: new RunLogger(false), depth: 0, chain: [], metadata: {},
    externalSessionId: `test:${crypto.randomUUID()}`, actions: [],
    runSubAgent: async ({ agentId, input }) => (await runAgent({
      tenantId: tenant.id, agentId, message: input, sessionExternalId: `test:${crypto.randomUUID()}`,
    })).reply,
  };
  const built = await buildTools([row], ctx);
  try {
    const names = Object.keys(built.tools);
    const name = tool_name ?? names[0];
    const target = name ? built.tools[name] as { execute?: (a: unknown, o: unknown) => Promise<unknown> } | undefined : undefined;
    if (!target?.execute) throw badRequest(names.length ? `tool_name inválido; disponíveis: ${names.join(', ')}` : 'não foi possível montar a tool (veja os logs do servidor)');
    const started = performance.now();
    const output = await target.execute(args, { toolCallId: 'test', messages: [], abortSignal: AbortSignal.timeout(30_000) });
    return c.json({ output, latency_ms: Math.round(performance.now() - started) });
  } finally {
    await built.close();
  }
});
