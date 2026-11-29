import { and, eq } from 'drizzle-orm';
import { db, schema } from '../db/client';

/** Custo em USD a partir de model_prices (por milhão de tokens). Ollama é local e custa 0; sem preço cadastrado → null. */
export async function computeCost(tenantId: string, provider: string, model: string, tokensIn: number, tokensOut: number): Promise<number | null> {
  if (provider === 'ollama') return 0;
  const [price] = await db.select().from(schema.modelPrices).where(and(
    eq(schema.modelPrices.tenantId, tenantId), eq(schema.modelPrices.provider, provider), eq(schema.modelPrices.model, model),
  ));
  if (!price) return null;
  const cost = (tokensIn * Number(price.inputPerMtok) + tokensOut * Number(price.outputPerMtok)) / 1_000_000;
  return Math.round(cost * 1e6) / 1e6;
}
