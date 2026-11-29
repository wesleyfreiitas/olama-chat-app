export type Provider = 'ollama' | 'openai' | 'anthropic' | 'google' | 'openai_compatible';
export const PROVIDERS: Provider[] = ['ollama', 'openai', 'anthropic', 'google', 'openai_compatible'];

export interface AgentModel {
  provider: Provider;
  model: string;
  base_url?: string;
  temperature?: number;
  max_tokens?: number;
  think?: boolean;
  num_ctx?: number;
  api_key_secret?: string;
}

export type ToolType = 'knowledge_base' | 'http' | 'agent' | 'mcp' | 'builtin';
export const TOOL_TYPES: { value: ToolType; label: string }[] = [
  { value: 'knowledge_base', label: 'Base de conhecimento' },
  { value: 'http', label: 'HTTP' },
  { value: 'agent', label: 'Sub-agente' },
  { value: 'mcp', label: 'Servidor MCP' },
  { value: 'builtin', label: 'Nativa' },
];

export interface Tool {
  id: string;
  type: ToolType;
  name: string;
  description: string;
  input_schema: Record<string, unknown> | null;
  config: Record<string, unknown>;
  created_at: string;
}

export interface Agent {
  id: string;
  name: string;
  system_prompt: string;
  model: AgentModel;
  memory: { type: 'window'; size: number };
  max_steps: number;
  fallback_reply: string | null;
  version: number;
  status: 'active' | 'archived';
  created_at: string;
  updated_at: string;
  tools?: Tool[];
  tool_count?: number;
}

export interface AgentPayload {
  name: string;
  system_prompt: string;
  model: AgentModel;
  memory: { type: 'window'; size: number };
  max_steps: number;
  fallback_reply: string | null;
  tool_ids: string[];
}

export interface Usage {
  tokens_in: number;
  tokens_out: number;
}
export interface RunAction {
  type: string;
  reason?: string;
}
export interface ChatResponse {
  reply: string;
  run_id: string;
  usage: Usage;
  actions?: RunAction[];
  status?: string;
  error?: string;
}

export interface KnowledgeBase {
  id: string;
  name: string;
  embedding_model: string;
  dimensions: number;
  created_at: string;
}
export type DocStatus = 'pending' | 'processing' | 'ready' | 'error';
export interface KbDocument {
  id: string;
  kb_id: string;
  name: string;
  mime: string | null;
  status: DocStatus;
  error: string | null;
  chunk_count: number;
  created_at: string;
  updated_at: string;
}
export interface KnowledgeBaseDetail extends KnowledgeBase {
  documents: KbDocument[];
}
export interface SearchResult {
  content: string;
  metadata: Record<string, unknown>;
  score: number;
}

export type RunStatus = 'running' | 'success' | 'error';
export interface Run {
  id: string;
  agent_id: string;
  agent_version: number;
  session_id: string;
  parent_run_id: string | null;
  status: RunStatus;
  input: unknown;
  output: unknown;
  error: string | null;
  tokens_in: number | null;
  tokens_out: number | null;
  cost_usd: number | null;
  started_at: string;
  finished_at: string | null;
  duration_ms: number | null;
  agent_name?: string;
}
export interface RunStep {
  id: string;
  idx: number;
  kind: 'llm' | 'tool';
  name: string | null;
  input: unknown;
  output: unknown;
  tokens_in: number | null;
  tokens_out: number | null;
  latency_ms: number | null;
  error: string | null;
}
export interface RunDetail extends Run {
  steps: RunStep[];
  child_run_ids: string[];
}
export interface RunList {
  runs: Run[];
  next_before: string | null;
}

export interface TenantSettings {
  mask_pii?: boolean;
  rpm?: number;
  tokens_per_day?: number;
  max_steps_cap?: number;
}
export interface Tenant {
  id: string;
  name: string;
  settings: TenantSettings | null;
  created_at: string;
}
export interface SecretInfo {
  name: string;
  created_at: string;
}
export interface ModelPrice {
  provider: string;
  model: string;
  input_per_mtok: number;
  output_per_mtok: number;
}

export interface Stats {
  range: { from: string; to: string };
  totals: {
    runs: number;
    errors: number;
    error_rate: number;
    tokens_in: number;
    tokens_out: number;
    cost_usd: number;
    p95_latency_ms: number;
  };
  per_day: { day: string; runs: number; errors: number; tokens: number; cost_usd: number }[];
  per_agent: { agent_id: string; name: string; runs: number; errors: number; tokens: number; cost_usd: number }[];
  top_tools: { name: string; calls: number; errors: number; avg_ms: number }[];
}
