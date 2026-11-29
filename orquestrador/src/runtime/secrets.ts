import { and, eq, inArray } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { decryptSecret } from '../lib/crypto';

/** Descriptografa segredos do tenant. Nunca devolva estes valores ao modelo nem aos logs. */
export async function loadSecrets(tenantId: string, names: string[]): Promise<Record<string, string>> {
  if (!names.length) return {};
  const rows = await db.select().from(schema.secrets)
    .where(and(eq(schema.secrets.tenantId, tenantId), inArray(schema.secrets.name, names)));
  return Object.fromEntries(rows.map((r) => [r.name, decryptSecret(r.ciphertext)]));
}

export async function getSecretValue(tenantId: string, name: string): Promise<string> {
  const found = await loadSecrets(tenantId, [name]);
  if (found[name] === undefined) throw new Error(`segredo "${name}" não encontrado`);
  return found[name];
}
