import type { AgentRow, ToolRow } from '../runtime/agent-store';
import type { schema } from '../db/client';

// A API fala snake_case (como o restante do contrato); o Drizzle usa camelCase.
export const serializeAgent = (a: AgentRow, tools?: ToolRow[]) => ({
  id: a.id, name: a.name, system_prompt: a.systemPrompt, model: a.model, memory: a.memory,
  max_steps: a.maxSteps, fallback_reply: a.fallbackReply, version: a.version, status: a.status,
  created_at: a.createdAt, updated_at: a.updatedAt,
  ...(tools ? { tools: tools.map(serializeTool) } : {}),
});

export const serializeTool = (t: ToolRow) => ({
  id: t.id, type: t.type, name: t.name, description: t.description, input_schema: t.inputSchema, config: t.config, created_at: t.createdAt,
});

export const serializeKb = (k: typeof schema.knowledgeBases.$inferSelect) => ({
  id: k.id, name: k.name, embedding_model: k.embeddingModel, dimensions: k.dimensions, created_at: k.createdAt,
});

export const serializeDocument = (d: Omit<typeof schema.kbDocuments.$inferSelect, 'raw'>) => ({
  id: d.id, kb_id: d.kbId, name: d.name, mime: d.mime, status: d.status, error: d.error,
  chunk_count: d.chunkCount, created_at: d.createdAt, updated_at: d.updatedAt,
});

export const serializeRun = (r: typeof schema.runs.$inferSelect) => ({
  id: r.id, agent_id: r.agentId, agent_version: r.agentVersion, session_id: r.sessionId, parent_run_id: r.parentRunId,
  status: r.status, input: r.input, output: r.output, error: r.error,
  tokens_in: r.tokensIn, tokens_out: r.tokensOut, cost_usd: r.costUsd === null ? null : Number(r.costUsd),
  started_at: r.startedAt, finished_at: r.finishedAt,
  duration_ms: r.finishedAt ? r.finishedAt.getTime() - r.startedAt.getTime() : null,
});

export const serializeStep = (s: typeof schema.runSteps.$inferSelect) => ({
  id: s.id, idx: s.idx, kind: s.kind, name: s.name, input: s.input, output: s.output,
  tokens_in: s.tokensIn, tokens_out: s.tokensOut, latency_ms: s.latencyMs, error: s.error,
});
