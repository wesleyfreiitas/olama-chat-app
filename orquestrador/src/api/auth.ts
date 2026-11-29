import { eq, gte, sql, and } from 'drizzle-orm';
import type { MiddlewareHandler } from 'hono';
import { db, schema } from '../db/client';
import { hashApiKey } from '../lib/crypto';
import { HttpError } from '../lib/errors';

export type TenantRow = typeof schema.tenants.$inferSelect;
export type AppEnv = { Variables: { tenant: TenantRow } };

/** Autenticação por API key do tenant: `Authorization: Bearer <key>`. Só o hash fica no banco. */
export const authenticate: MiddlewareHandler<AppEnv> = async (c, next) => {
  const header = c.req.header('authorization') ?? '';
  const key = header.toLowerCase().startsWith('bearer ') ? header.slice(7).trim() : '';
  if (!key) throw new HttpError(401, 'unauthorized', 'Informe a API key em "Authorization: Bearer <key>"');
  const [tenant] = await db.select().from(schema.tenants).where(eq(schema.tenants.apiKeyHash, hashApiKey(key)));
  if (!tenant) throw new HttpError(401, 'unauthorized', 'API key inválida');
  c.set('tenant', tenant);
  await next();
};

// Janela deslizante de 1 minuto por tenant, em memória (vale por instância da API).
const windows = new Map<string, number[]>();

export function checkRateLimit(tenant: TenantRow): void {
  const rpm = tenant.settings?.rpm;
  if (!rpm) return;
  const now = Date.now();
  const recent = (windows.get(tenant.id) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= rpm) {
    windows.set(tenant.id, recent);
    throw new HttpError(429, 'rate_limited', `limite de ${rpm} requisições por minuto excedido`);
  }
  recent.push(now);
  windows.set(tenant.id, recent);
}

/** Limite diário de tokens (entrada + saída) do tenant, somando as execuções desde 00:00 UTC. */
export async function checkTokenBudget(tenant: TenantRow): Promise<void> {
  const limit = tenant.settings?.tokens_per_day;
  if (!limit) return;
  const startOfDay = new Date(); startOfDay.setUTCHours(0, 0, 0, 0);
  const [row] = await db.select({ used: sql<number>`coalesce(sum(coalesce(${schema.runs.tokensIn},0) + coalesce(${schema.runs.tokensOut},0)),0)::int` })
    .from(schema.runs).where(and(eq(schema.runs.tenantId, tenant.id), gte(schema.runs.startedAt, startOfDay)));
  if ((row?.used ?? 0) >= limit) throw new HttpError(429, 'token_budget_exceeded', `limite diário de ${limit} tokens excedido`);
}
