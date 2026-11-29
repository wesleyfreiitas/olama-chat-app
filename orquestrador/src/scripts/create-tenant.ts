// Uso: npm run tenant:create -- "Nome" [--rpm 60] [--tokens-per-day 500000] [--max-steps-cap 15] [--mask-pii]
import { db, pool, schema } from '../db/client';
import { migrate } from '../db/migrate';
import { generateApiKey, hashApiKey } from '../lib/crypto';
import type { TenantSettings } from '../schemas';

const args = process.argv.slice(2);
const name = args.find((a) => !a.startsWith('--'));
if (!name) {
  console.error('uso: npm run tenant:create -- "Nome" [--rpm N] [--tokens-per-day N] [--max-steps-cap N] [--mask-pii]');
  process.exit(1);
}
const flag = (f: string) => { const i = args.indexOf(f); return i >= 0 ? Number(args[i + 1]) : undefined; };

const settings: TenantSettings = {
  ...(flag('--rpm') && { rpm: flag('--rpm') }),
  ...(flag('--tokens-per-day') && { tokens_per_day: flag('--tokens-per-day') }),
  ...(flag('--max-steps-cap') && { max_steps_cap: flag('--max-steps-cap') }),
  ...(args.includes('--mask-pii') && { mask_pii: true }),
};

await migrate();
const apiKey = generateApiKey();
const [tenant] = await db.insert(schema.tenants).values({ name, apiKeyHash: hashApiKey(apiKey), settings }).returning();
console.log(`Tenant criado: ${tenant.name} (${tenant.id})`);
console.log(`API key (exibida só agora): ${apiKey}`);
await pool.end();
