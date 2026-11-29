import { jsonSchema, tool, type Tool } from 'ai';
import { createMCPClient } from '@ai-sdk/mcp';
import { config } from '../../config';
import { searchKnowledgeBase } from '../../knowledge/search';
import { assertPublicUrl, safeFetch } from '../../lib/ssrf';
import { referencedSecrets, renderTemplate } from '../../lib/template';
import {
  agentToolConfig, builtinToolConfig, httpToolConfig, knowledgeBaseToolConfig, mcpToolConfig, type ToolType,
} from '../../schemas';
import type { ToolRow } from '../agent-store';
import { loadSecrets } from '../secrets';
import { instrument } from './instrument';
import type { ToolContext } from './types';

type JsonObject = Record<string, unknown>;

const objectSchema = (schema: JsonObject | null | undefined, fallback: JsonObject): JsonObject => {
  if (schema && typeof schema === 'object' && schema.type === 'object') return schema;
  return fallback;
};
const stringArg = (name: string, description: string): JsonObject => ({
  type: 'object', properties: { [name]: { type: 'string', description } }, required: [name], additionalProperties: false,
});

function knowledgeBaseTool(row: ToolRow, ctx: ToolContext): Tool {
  const cfg = knowledgeBaseToolConfig.parse(row.config);
  return tool({
    description: row.description,
    inputSchema: jsonSchema(objectSchema(row.inputSchema, stringArg('query', 'Pergunta ou termos a buscar na base'))),
    execute: instrument(ctx, row.name, async (input) => {
      const query = String((input as JsonObject).query ?? '').trim();
      if (!query) return { error: 'informe "query" com o que deseja buscar' };
      const hits = await searchKnowledgeBase({ tenantId: ctx.tenantId, kbId: cfg.kb_id, query, topK: cfg.top_k, minScore: cfg.min_score });
      if (!hits.length) return { results: [], note: 'Nenhuma informação relevante encontrada na base.' };
      return { results: hits.map((h) => ({ content: h.content, score: Math.round(h.score * 1000) / 1000, metadata: h.metadata })) };
    }),
  } as never);
}

const stripCrlf = (v: string) => v.replace(/[\r\n]+/g, ' ');

function httpTool(row: ToolRow, ctx: ToolContext): Tool {
  const cfg = httpToolConfig.parse(row.config);
  return tool({
    description: row.description,
    inputSchema: jsonSchema(objectSchema(row.inputSchema, { type: 'object', properties: {}, additionalProperties: true })),
    execute: instrument(ctx, row.name, async (input, options) => {
      const args = (input ?? {}) as JsonObject;
      const secrets = await loadSecrets(ctx.tenantId, referencedSecrets(cfg.url, cfg.body_template, ...Object.values(cfg.headers)));
      const tctx = { args, metadata: ctx.metadata, secrets };

      const url = renderTemplate(cfg.url, tctx, 'url');
      const headers = Object.fromEntries(Object.entries(cfg.headers).map(([k, v]) => [k, stripCrlf(renderTemplate(v, tctx, 'raw'))]));
      const hasBody = cfg.body_template !== undefined && cfg.method !== 'GET';
      const body = hasBody ? renderTemplate(cfg.body_template!, tctx, 'json') : undefined;
      if (hasBody && !Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json';

      const res = await safeFetch(url, {
        method: cfg.method, headers, body, allowedHosts: cfg.allowed_hosts,
        timeoutMs: cfg.timeout_ms ?? config.TOOL_TIMEOUT_MS, signal: options.abortSignal,
      });

      // Segredos nunca podem voltar ao modelo, mesmo que a API de destino os ecoe.
      let text = res.body.length > 20_000 ? res.body.slice(0, 20_000) : res.body;
      for (const secret of Object.values(secrets)) if (secret.length >= 4) text = text.split(secret).join('[segredo]');
      let parsed: unknown = text;
      if (res.contentType?.includes('json')) { try { parsed = JSON.parse(text); } catch { /* corpo truncado: devolve como texto */ } }
      return { status: res.status, ok: res.status >= 200 && res.status < 300, truncated: res.truncated || res.body.length > 20_000, body: parsed };
    }),
  } as never);
}

function agentTool(row: ToolRow, ctx: ToolContext): Tool {
  const cfg = agentToolConfig.parse(row.config);
  return tool({
    description: row.description,
    inputSchema: jsonSchema(objectSchema(row.inputSchema, stringArg('input', 'Mensagem ou tarefa para o outro agente'))),
    execute: instrument(ctx, row.name, async (input) => {
      const args = (input ?? {}) as JsonObject;
      const text = typeof args.input === 'string' ? args.input : JSON.stringify(args);
      const reply = await ctx.runSubAgent({ agentId: cfg.agent_id, input: text, shareSession: cfg.share_session });
      return { reply };
    }),
  } as never);
}

function builtinTool(row: ToolRow, ctx: ToolContext): Tool {
  const { name } = builtinToolConfig.parse(row.config);
  const reasonSchema = { type: 'object', properties: { reason: { type: 'string', description: 'Motivo' } }, additionalProperties: false };
  if (name === 'current_datetime') {
    return tool({
      description: row.description,
      inputSchema: jsonSchema({ type: 'object', properties: {}, additionalProperties: false }),
      execute: instrument(ctx, row.name, async () => {
        const now = new Date();
        return { iso: now.toISOString(), local: now.toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'full', timeStyle: 'short' }) };
      }),
    } as never);
  }
  return tool({
    description: row.description,
    inputSchema: jsonSchema(objectSchema(row.inputSchema, reasonSchema)),
    execute: instrument(ctx, row.name, async (input) => {
      const reason = typeof (input as JsonObject)?.reason === 'string' ? (input as JsonObject).reason as string : undefined;
      ctx.actions.push({ type: name, reason });
      return { ok: true, action: name };
    }),
  } as never);
}

async function mcpTools(row: ToolRow, ctx: ToolContext, closers: Array<() => Promise<void>>): Promise<Record<string, Tool>> {
  const cfg = mcpToolConfig.parse(row.config);
  await assertPublicUrl(cfg.url);
  const headers: Record<string, string> = { ...cfg.headers };
  if (cfg.auth) headers.Authorization = `Bearer ${(await loadSecrets(ctx.tenantId, [cfg.auth.secret]))[cfg.auth.secret] ?? ''}`;

  const client = await createMCPClient({ transport: { type: 'http', url: cfg.url, headers, redirect: 'error' } });
  closers.push(() => client.close());
  const remote = await client.tools();

  const out: Record<string, Tool> = {};
  for (const [remoteName, def] of Object.entries(remote)) {
    if (cfg.allow_tools && !cfg.allow_tools.includes(remoteName)) continue;
    const exposed = cfg.prefix ? `${row.name}__${remoteName}` : remoteName;
    const original = (def as unknown as { execute?: (...a: any[]) => unknown }).execute;
    if (!original) continue;
    out[exposed] = {
      ...(def as object),
      execute: instrument(ctx, exposed, async (input, options) => {
        const result = original(input, options) as any;
        // `execute` pode devolver um iterável assíncrono (resultados parciais): vale o último valor.
        if (result && typeof result[Symbol.asyncIterator] === 'function') {
          let last: unknown;
          for await (const value of result) last = value;
          return last;
        }
        return result;
      }),
    } as unknown as Tool;
  }
  return out;
}

export interface BuiltTools {
  tools: Record<string, Tool>;
  hasKnowledge: boolean;
  close(): Promise<void>;
}

/** Transforma os registros de `tools` em tools do AI SDK. Falhas ao montar uma tool a desativam sem derrubar o agente. */
export async function buildTools(rows: ToolRow[], ctx: ToolContext): Promise<BuiltTools> {
  const tools: Record<string, Tool> = {};
  const closers: Array<() => Promise<void>> = [];
  let hasKnowledge = false;

  for (const row of rows) {
    try {
      switch (row.type as ToolType) {
        case 'knowledge_base': tools[row.name] = knowledgeBaseTool(row, ctx); hasKnowledge = true; break;
        case 'http': tools[row.name] = httpTool(row, ctx); break;
        case 'agent': tools[row.name] = agentTool(row, ctx); break;
        case 'builtin': tools[row.name] = builtinTool(row, ctx); break;
        case 'mcp': Object.assign(tools, await mcpTools(row, ctx, closers)); break;
      }
    } catch (err) {
      console.error(`[tools] tool "${row.name}" desativada nesta execução:`, (err as Error).message);
      ctx.logger.addTool({ name: row.name, input: null, output: null, error: `falha ao montar a tool: ${(err as Error).message}` });
    }
  }
  return { tools, hasKnowledge, close: async () => { await Promise.allSettled(closers.map((c) => c())); } };
}
