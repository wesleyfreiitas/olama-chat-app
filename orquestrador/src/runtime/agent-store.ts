import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { HttpError, notFound } from '../lib/errors';

export type AgentRow = typeof schema.agents.$inferSelect;
export type ToolRow = typeof schema.tools.$inferSelect;
export interface LoadedAgent { agent: AgentRow; tools: ToolRow[] }

// Cache para não consultar o banco a cada mensagem. Edições feitas por esta instância o invalidam na hora;
// edições feitas por outra instância valem após o TTL.
const TTL_MS = 30_000;
const cache = new Map<string, { value: LoadedAgent; expires: number }>();

export function invalidateAgent(agentId: string) { for (const key of cache.keys()) if (key.endsWith(`:${agentId}`)) cache.delete(key); }
export function invalidateAllAgents() { cache.clear(); }

export async function loadAgent(tenantId: string, agentId: string): Promise<LoadedAgent> {
  const key = `${tenantId}:${agentId}`;
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;

  const [agent] = await db.select().from(schema.agents).where(and(eq(schema.agents.id, agentId), eq(schema.agents.tenantId, tenantId)));
  if (!agent) throw notFound('Agente');
  if (agent.status !== 'active') throw new HttpError(409, 'agent_archived', 'Agente arquivado');

  const links = await db.select({ toolId: schema.agentTools.toolId }).from(schema.agentTools).where(eq(schema.agentTools.agentId, agentId));
  const tools = links.length
    ? await db.select().from(schema.tools).where(and(eq(schema.tools.tenantId, tenantId), inArray(schema.tools.id, links.map((l) => l.toolId))))
    : [];
  const value = { agent, tools };
  cache.set(key, { value, expires: Date.now() + TTL_MS });
  return value;
}
