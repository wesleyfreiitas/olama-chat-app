import { afterEach, describe, expect, it, vi } from 'vitest';
import { modelDeps, ollamaApiUrl, providerOptionsFor } from '../src/runtime/models';

// Este arquivo não importa helpers.ts: usa a resolução REAL de modelos e intercepta o fetch.
afterEach(() => vi.unstubAllGlobals());

async function captureOllamaRequest(model: Record<string, unknown>) {
  let captured: { url: string; body: any } | undefined;
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    captured = { url: String(url), body: JSON.parse(init.body) };
    return new Response(JSON.stringify({
      model: 'x', created_at: new Date().toISOString(), message: { role: 'assistant', content: 'ok' },
      done: true, done_reason: 'stop', eval_count: 1, prompt_eval_count: 1,
    }), { headers: { 'content-type': 'application/json' } });
  });
  const config = { provider: 'ollama', model: 'qwen3:8b', ...model } as never;
  const lm: any = await modelDeps.languageModel(config, 'tenant');
  // O runtime repassa providerOptionsFor() ao loop do agente, que as envia em cada chamada ao modelo.
  await lm.doGenerate({ prompt: [{ role: 'user', content: [{ type: 'text', text: 'oi' }] }], providerOptions: providerOptionsFor(config) });
  return captured!;
}

describe('configuração do modelo Ollama', () => {
  it('envia num_ctx quando o agente define (senão o Ollama usa 4096 e corta o prompt)', async () => {
    const req = await captureOllamaRequest({ num_ctx: 8192 });
    expect(req.url).toMatch(/\/api\/chat$/);
    expect(req.body.options?.num_ctx).toBe(8192);
  });

  it('não envia num_ctx quando não definido e mantém think desligado por padrão', async () => {
    const req = await captureOllamaRequest({});
    expect(req.body.options?.num_ctx).toBeUndefined();
    expect(req.body.think).toBe(false);
  });

  it('think pode ser ligado explicitamente', async () => {
    expect((await captureOllamaRequest({ think: true })).body.think).toBe(true);
  });

  it('normaliza a URL base do Ollama', () => {
    expect(ollamaApiUrl('http://host:11434')).toBe('http://host:11434/api');
    expect(ollamaApiUrl('http://host:11434/')).toBe('http://host:11434/api');
    expect(ollamaApiUrl('http://host:11434/api')).toBe('http://host:11434/api');
  });
});

describe('api_key_secret', () => {
  it('rejeita uma chave colada no lugar do nome do segredo', async () => {
    const { modelSchema } = await import('../src/schemas');
    expect(modelSchema.safeParse({ provider: 'openai', model: 'x', api_key_secret: 'sk-proj-abc123/+=' }).success).toBe(false);
    expect(modelSchema.safeParse({ provider: 'openai', model: 'x', api_key_secret: 'sk-proj-AbC123_dEf-456' }).success).toBe(false);
    expect(modelSchema.safeParse({ provider: 'openai', model: 'x', api_key_secret: 'openai' }).success).toBe(true);
  });
});
