// Importa o agente Sofia do app antigo (../server.mjs) para o Orquestrador:
//   prompt + modelo → agente "Sofia";  material de treinamento → base "Base Sofia" (re-embedada com qwen3-embedding)
//   + tool knowledge_base ligada ao agente.
//
// Uso: npm run import:sofia -- --tenant "Nome do tenant" [--source sqlite|supabase] [--force]
//   --source  de onde ler a configuração antiga. Padrão: supabase, se ../.env tiver SUPABASE_URL e a chave; senão sqlite.
//   --force   apaga e recria o agente/base/tool "Sofia" já importados.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { and, eq } from 'drizzle-orm';
import { config, rootDir } from '../config';
import { db, pool, schema } from '../db/client';
import { migrate } from '../db/migrate';
import { processDocument } from '../knowledge/ingest';
import { ollamaApiUrl } from '../runtime/models';

const args = process.argv.slice(2);
const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const legacyDir = join(rootDir, '..');

function legacyEnv(): Record<string, string> {
  try {
    const out: Record<string, string> = {};
    for (const line of readFileSync(join(legacyDir, '.env'), 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
    return out;
  } catch { return {}; }
}

interface LegacyConfig { prompt: string; training: string; model: string; temperature?: number; num_predict?: number; num_ctx?: number; thinking?: string }

function fromSqlite(): LegacyConfig {
  const sqlite = new DatabaseSync(join(legacyDir, 'llama-chat.sqlite'), { readOnly: true });
  const rows = sqlite.prepare('select key, value from agent_config').all() as Array<{ key: string; value: string }>;
  let map: Record<string, string> = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  if (!rows.length) {
    // Como o app antigo: sem configuração no SQLite, valia o agent-config.json.
    try { map = JSON.parse(readFileSync(join(legacyDir, 'agent-config.json'), 'utf8')); } catch { /* sem arquivo legado */ }
  }
  return { prompt: map.prompt ?? '', training: map.training ?? '', model: map.model ?? 'qwen3:8b', temperature: map.temperature ? Number(map.temperature) : undefined, num_predict: map.num_predict ? Number(map.num_predict) : undefined, num_ctx: map.num_ctx ? Number(map.num_ctx) : undefined, thinking: map.thinking };
}

async function fromSupabase(env: Record<string, string>): Promise<LegacyConfig> {
  const base = env.SUPABASE_URL.replace(/\/$/, '');
  const key = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  const get = async (path: string) => {
    const res = await fetch(`${base}/rest/v1/${path}`, { headers: { apikey: key, Authorization: `Bearer ${key}` } });
    if (!res.ok) throw new Error(`Supabase HTTP ${res.status}`);
    return res.json() as Promise<any[]>;
  };
  const map = Object.fromEntries((await get('agent_config?select=key,value')).map((r) => [r.key, r.value]));
  const [material] = await get('training_material?select=content&active=eq.true&order=updated_at.desc&limit=1');
  return { prompt: map.prompt ?? '', training: material?.content ?? '', model: map.model ?? 'qwen3:8b', temperature: map.temperature ? Number(map.temperature) : undefined, num_predict: map.num_predict ? Number(map.num_predict) : undefined, num_ctx: map.num_ctx ? Number(map.num_ctx) : undefined, thinking: map.thinking };
}

async function installedModels(): Promise<string[]> {
  try {
    const res = await fetch(`${ollamaApiUrl()}/tags`);
    return ((await res.json()) as { models: Array<{ name: string }> }).models.map((m) => m.name);
  } catch { return []; }
}

const tenantName = opt('--tenant');
if (!tenantName) { console.error('uso: npm run import:sofia -- --tenant "Nome do tenant" [--source sqlite|supabase] [--force]'); process.exit(1); }

await migrate();
const [tenant] = await db.select().from(schema.tenants).where(eq(schema.tenants.name, tenantName));
if (!tenant) { console.error(`tenant "${tenantName}" não existe. Crie com: npm run tenant:create -- "${tenantName}"`); process.exit(1); }

const env = legacyEnv();
const hasSupabase = Boolean(env.SUPABASE_URL && (env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY));
const source = opt('--source') ?? (hasSupabase ? 'supabase' : 'sqlite');
console.log(`Lendo a configuração antiga de: ${source}`);
const legacy = source === 'supabase' ? await fromSupabase(env) : fromSqlite();
if (!legacy.prompt.trim()) { console.error('a configuração antiga não tem prompt; nada para importar'); process.exit(1); }

const [existing] = await db.select().from(schema.agents).where(and(eq(schema.agents.tenantId, tenant.id), eq(schema.agents.name, 'Sofia')));
if (existing && !args.includes('--force')) { console.error('o agente "Sofia" já existe neste tenant (use --force para recriar)'); process.exit(1); }
if (existing) {
  await db.delete(schema.agents).where(eq(schema.agents.id, existing.id));
  await db.delete(schema.tools).where(and(eq(schema.tools.tenantId, tenant.id), eq(schema.tools.name, 'consultar_base_sofia')));
  await db.delete(schema.knowledgeBases).where(and(eq(schema.knowledgeBases.tenantId, tenant.id), eq(schema.knowledgeBases.name, 'Base Sofia')));
}

// O modelo antigo pode não estar instalado (era llama3.2:1b por padrão); a spec recomenda qwen3:8b.
const installed = await installedModels();
let model = legacy.model;
if (installed.length && !installed.includes(model) && !installed.includes(`${model}:latest`)) {
  console.warn(`aviso: o modelo "${model}" não está instalado no Ollama; usando qwen3:8b`);
  model = 'qwen3:8b';
}

const [kb] = await db.insert(schema.knowledgeBases).values({ tenantId: tenant.id, name: 'Base Sofia', embeddingModel: config.DEFAULT_EMBEDDING_MODEL, dimensions: 1024 }).returning();
const [tool] = await db.insert(schema.tools).values({
  tenantId: tenant.id, type: 'knowledge_base', name: 'consultar_base_sofia',
  description: 'Consulta a base de conhecimento interna (roteiro de onboarding, produtos e respostas padrão). Use sempre que precisar de informações para responder o cliente.',
  config: { kb_id: kb.id, top_k: 5, min_score: 0 },
}).returning();
const [agent] = await db.insert(schema.agents).values({
  tenantId: tenant.id, name: 'Sofia', systemPrompt: legacy.prompt, model: { provider: 'ollama', model, temperature: legacy.temperature ?? 0.3, max_tokens: legacy.num_predict ?? 512, think: legacy.thinking === 'on', num_ctx: legacy.num_ctx ?? 8192 },
  memory: { type: 'window', size: 20 }, maxSteps: 6, fallbackReply: 'Desculpe, tive um problema para responder agora. Vou pedir para um atendente falar com você.',
}).returning();
await db.insert(schema.agentTools).values({ agentId: agent.id, toolId: tool.id });

if (legacy.training.trim()) {
  const [doc] = await db.insert(schema.kbDocuments).values({
    kbId: kb.id, tenantId: tenant.id, name: 'material-sofia.md', mime: 'text/markdown', raw: Buffer.from(legacy.training, 'utf8'),
  }).returning();
  console.log(`Gerando embeddings de ${legacy.training.length} caracteres com ${kb.embeddingModel}…`);
  await processDocument(doc.id);
  const [done] = await db.select().from(schema.kbDocuments).where(eq(schema.kbDocuments.id, doc.id));
  console.log(`Material importado: ${done.chunkCount} trechos.`);
} else {
  console.log('O material de treinamento antigo está vazio: a base foi criada sem documentos.');
}

console.log(`\nPronto. Agente Sofia: ${agent.id}  (modelo ${model})`);
console.log(`Teste: POST /v1/agents/${agent.id}/chat  {"session_id":"teste","message":"Olá"}`);
await pool.end();
