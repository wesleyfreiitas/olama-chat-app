import { z } from 'zod';

// ---------- Configuração do agente (jsonb) ----------
export const modelSchema = z.object({
  provider: z.enum(['ollama', 'openai', 'anthropic', 'google', 'openai_compatible']),
  model: z.string().min(1),
  base_url: z.string().url().optional(),
  temperature: z.number().min(0).max(2).optional(),
  max_tokens: z.number().int().positive().max(32_000).optional(),
  /** Só Ollama: liga o "raciocínio" de modelos como o Qwen3. Padrão desligado: em CPU custa ~15x mais tempo por resposta. */
  think: z.boolean().optional(),
  /** Só Ollama: janela de contexto em tokens. Sem isso o Ollama usa 4096 e corta o início do prompt em silêncio quando o pedido é maior. */
  num_ctx: z.number().int().min(512).max(131_072).optional(),
  /** Nome de um segredo do tenant com a API key do provedor (alternativa às variáveis de ambiente). */
  api_key_secret: z.string().regex(/^[A-Za-z0-9_.-]{1,80}$/, 'api_key_secret deve ser o NOME de um segredo cadastrado (letras, números, _ . -), não a chave em si')
    .refine((v) => !/^(sk-|sk_|AIza)/i.test(v) && v.length <= 60, 'isso parece uma API key; cadastre-a em Configurações > Segredos e informe aqui só o nome do segredo').optional(),
});
export type AgentModel = z.infer<typeof modelSchema>;

export const memorySchema = z.object({
  type: z.literal('window'),
  size: z.number().int().min(0).max(200),
});
export type AgentMemory = z.infer<typeof memorySchema>;

export const tenantSettingsSchema = z.object({
  mask_pii: z.boolean().optional(),
  rpm: z.number().int().positive().optional(),
  tokens_per_day: z.number().int().positive().optional(),
  max_steps_cap: z.number().int().positive().optional(),
});
export type TenantSettings = z.infer<typeof tenantSettingsSchema>;

export const agentCreateSchema = z.object({
  name: z.string().min(1).max(120),
  system_prompt: z.string().min(1),
  model: modelSchema,
  memory: memorySchema.default({ type: 'window', size: 20 }),
  max_steps: z.number().int().min(1).max(50).default(10),
  fallback_reply: z.string().max(2000).nullish(),
  tool_ids: z.array(z.string().uuid()).optional(),
});
export const agentUpdateSchema = agentCreateSchema.partial().extend({
  status: z.enum(['active', 'archived']).optional(),
});

// ---------- Tools ----------
export const toolName = z.string().regex(/^[a-z][a-z0-9_]{0,62}$/, 'use snake_case (a-z, 0-9, _), começando por letra');

export const knowledgeBaseToolConfig = z.object({
  kb_id: z.string().uuid(),
  top_k: z.number().int().min(1).max(20).default(5),
  min_score: z.number().min(0).max(1).default(0),
});
export const httpToolConfig = z.object({
  method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']).default('GET'),
  url: z.string().min(1),
  headers: z.record(z.string(), z.string()).default({}),
  body_template: z.string().optional(),
  allowed_hosts: z.array(z.string().min(1)).min(1, 'informe ao menos um host em allowed_hosts'),
  timeout_ms: z.number().int().positive().max(120_000).optional(),
});
export const agentToolConfig = z.object({
  agent_id: z.string().uuid(),
  share_session: z.boolean().default(false),
});
export const mcpToolConfig = z.object({
  url: z.string().url(),
  auth: z.object({ type: z.literal('bearer'), secret: z.string().min(1) }).optional(),
  headers: z.record(z.string(), z.string()).default({}),
  allow_tools: z.array(z.string()).optional(),
  prefix: z.boolean().default(true),
});
export const builtinToolConfig = z.object({
  name: z.enum(['current_datetime', 'transfer_to_human', 'end_conversation']),
});

export const TOOL_TYPES = ['knowledge_base', 'http', 'agent', 'mcp', 'builtin'] as const;
export type ToolType = (typeof TOOL_TYPES)[number];

const configByType = {
  knowledge_base: knowledgeBaseToolConfig,
  http: httpToolConfig,
  agent: agentToolConfig,
  mcp: mcpToolConfig,
  builtin: builtinToolConfig,
} as const;

/** Valida e normaliza (aplica defaults) o `config` de uma tool conforme o tipo. */
export function parseToolConfig(type: ToolType, config: unknown): Record<string, unknown> {
  return configByType[type].parse(config) as Record<string, unknown>;
}

export const toolCreateSchema = z.object({
  type: z.enum(TOOL_TYPES),
  name: toolName,
  description: z.string().min(1).max(2000),
  input_schema: z.record(z.string(), z.unknown()).nullish(),
  config: z.record(z.string(), z.unknown()),
});
export const toolUpdateSchema = toolCreateSchema.partial();

// ---------- Chat ----------
export const chatSchema = z.object({
  session_id: z.string().min(1).max(200),
  message: z.string().min(1).max(50_000),
  metadata: z.record(z.string(), z.unknown()).optional(),
  stream: z.boolean().optional(),
});

export const kbCreateSchema = z.object({
  name: z.string().min(1).max(120),
  embedding_model: z.string().min(1).optional(),
});
export const kbTextDocumentSchema = z.object({
  name: z.string().min(1).max(200),
  text: z.string().min(1),
});
export const kbSearchSchema = z.object({
  query: z.string().min(1),
  top_k: z.number().int().min(1).max(50).default(5),
});
