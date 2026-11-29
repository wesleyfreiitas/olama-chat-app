import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { simulateReadableStream } from 'ai';
import { MockEmbeddingModelV3, MockLanguageModelV3 } from 'ai/test';
import { eq } from 'drizzle-orm';
import { createApp } from '../src/api/app';
import { db, pool, schema } from '../src/db/client';
import { generateApiKey, hashApiKey } from '../src/lib/crypto';
import { modelDeps } from '../src/runtime/models';
import type { TenantSettings } from '../src/schemas';

export const app = createApp();

// ---------- Modelo de linguagem falso ----------
export type Reply = { text: string } | { tools: Array<{ name: string; args: Record<string, unknown> }> };
const usage = (i: number, o: number) => ({
  inputTokens: { total: i, noCache: i, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: o, text: o, reasoning: 0 },
});

/** Modelo roteirizado: `script` decide a resposta de cada chamada (10 tokens de entrada, 5 de saída por chamada). */
export function scriptedModel(script: (c: { call: number; prompt: any[] }) => Reply | Promise<Reply>, opts: { delayMs?: number } = {}) {
  let call = 0;
  const prompts: any[][] = [];
  const next = async (prompt: any[], signal?: AbortSignal) => {
    const i = call++;
    prompts.push(prompt);
    // Como um provedor real, respeita o cancelamento (timeout da execução).
    if (opts.delayMs) await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, opts.delayMs);
      signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason ?? new Error('abortado')); }, { once: true });
    });
    return { i, reply: await script({ call: i, prompt }) };
  };
  const model = new MockLanguageModelV3({
    doGenerate: async (options) => {
      const { i, reply } = await next(options.prompt, options.abortSignal);
      if ('text' in reply) return { finishReason: { unified: 'stop', raw: 'stop' }, usage: usage(10, 5), content: [{ type: 'text', text: reply.text }], warnings: [] } as any;
      return {
        finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: usage(10, 5), warnings: [],
        content: reply.tools.map((t, n) => ({ type: 'tool-call', toolCallId: `c${i}_${n}`, toolName: t.name, input: JSON.stringify(t.args) })),
      } as any;
    },
    doStream: async (options) => {
      const { i, reply } = await next(options.prompt, options.abortSignal);
      const chunks: any[] = [{ type: 'stream-start', warnings: [] }];
      if ('text' in reply) {
        chunks.push({ type: 'text-start', id: 't1' });
        for (const part of reply.text.match(/.{1,6}/g) ?? []) chunks.push({ type: 'text-delta', id: 't1', delta: part });
        chunks.push({ type: 'text-end', id: 't1' }, { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage: usage(10, 5) });
      } else {
        reply.tools.forEach((t, n) => chunks.push({ type: 'tool-call', toolCallId: `c${i}_${n}`, toolName: t.name, input: JSON.stringify(t.args) }));
        chunks.push({ type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: usage(10, 5) });
      }
      return { stream: simulateReadableStream({ chunks }) } as any;
    },
  });
  return { model, prompts, calls: () => call };
}

/** Um modelo para todos os agentes, ou um mapa nome-do-modelo → modelo (para testar vários agentes). */
export function useModels(models: MockLanguageModelV3 | Record<string, MockLanguageModelV3>) {
  modelDeps.languageModel = async (m) => (models instanceof MockLanguageModelV3 ? models : models[m.model]) as never;
}

// Embedding falso: saco de palavras por hash em 1024 dimensões (textos com palavras em comum ficam próximos).
function fakeVector(text: string): number[] {
  const v = new Array(1024).fill(0);
  for (const word of text.toLowerCase().match(/[a-zà-ú0-9]+/g) ?? []) {
    let h = 7;
    for (const ch of word) h = (h * 31 + ch.charCodeAt(0)) % 1024;
    v[h] += 1;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}
modelDeps.embeddingModel = () => new MockEmbeddingModelV3({
  maxEmbeddingsPerCall: 100,
  doEmbed: async ({ values }) => ({ embeddings: values.map(fakeVector), usage: { tokens: values.length }, warnings: [] }),
}) as any;

// ---------- Tenants e requisições ----------
export async function createTenant(settings: TenantSettings = {}) {
  const key = generateApiKey();
  const [tenant] = await db.insert(schema.tenants).values({ name: `t-${crypto.randomUUID().slice(0, 8)}`, apiKeyHash: hashApiKey(key), settings }).returning();
  return { tenant, key, api: client(key) };
}

export async function deleteTenant(id: string) {
  await db.delete(schema.tenants).where(eq(schema.tenants.id, id));
}

export function client(key: string) {
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${key}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* SSE ou vazio */ }
    return { status: res.status, json, text };
  };
  return {
    get: (p: string) => call('GET', p),
    post: (p: string, b?: unknown) => call('POST', p, b ?? {}),
    put: (p: string, b?: unknown) => call('PUT', p, b ?? {}),
    patch: (p: string, b?: unknown) => call('PATCH', p, b ?? {}),
    del: (p: string) => call('DELETE', p),
  };
}
export type Api = ReturnType<typeof client>;

export const ollamaModel = { provider: 'ollama', model: 'fake:1b' } as const;

export async function createAgent(api: Api, over: Record<string, unknown> = {}) {
  const res = await api.post('/agents', { name: 'agente', system_prompt: 'Você é um assistente.', model: ollamaModel, ...over });
  if (res.status !== 201) throw new Error(`criar agente falhou: ${res.text}`);
  return res.json as { id: string; version: number };
}

export async function createTool(api: Api, body: Record<string, unknown>) {
  const res = await api.post('/tools', body);
  if (res.status !== 201) throw new Error(`criar tool falhou: ${res.text}`);
  return res.json as { id: string; name: string };
}

export async function waitFor<T>(fn: () => Promise<T | undefined | false>, timeoutMs = 10_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeoutMs) throw new Error('waitFor: tempo esgotado');
    await new Promise((r) => setTimeout(r, 100));
  }
}

/** Servidor HTTP local para testar a tool http (registra o que recebeu). */
export async function startEchoServer(): Promise<{ url: string; port: number; requests: Array<{ method: string; url: string; headers: IncomingMessage['headers']; body: string }>; close(): Promise<void> }> {
  const requests: Array<{ method: string; url: string; headers: IncomingMessage['headers']; body: string }> = [];
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });
      if (req.url?.startsWith('/slow')) return; // nunca responde: testa o timeout da tool
      if (req.url?.startsWith('/redirect')) { res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' }); return res.end(); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, echo: req.url, token_seen: req.headers.authorization ?? null }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, port, requests, close: () => new Promise((r) => server.close(() => r())) };
}

export { db, pool, schema };
