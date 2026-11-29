import { afterAll, describe, expect, it } from 'vitest';
import { cleanupRetention } from '../src/queue/queue';
import { createAgent, createTenant, createTool, db, deleteTenant, ollamaModel, pool, schema, scriptedModel, useModels } from './helpers';

const tenants: string[] = [];
const newTenant = async (settings = {}) => { const t = await createTenant(settings); tenants.push(t.tenant.id); return t; };
afterAll(async () => { for (const id of tenants) await deleteTenant(id); });

const chat = (api: Awaited<ReturnType<typeof newTenant>>['api'], agentId: string, session: string, message: string, extra = {}) =>
  api.post(`/agents/${agentId}/chat`, { session_id: session, message, ...extra });

describe('chat e memória', () => {
  it('responde, grava a execução, os passos e a memória', async () => {
    const { api } = await newTenant();
    const { model } = scriptedModel(() => ({ text: 'Olá! Como posso ajudar?' }));
    useModels(model);
    const agent = await createAgent(api);

    const res = await chat(api, agent.id, '5548999990000', 'oi');
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ reply: 'Olá! Como posso ajudar?', usage: { tokens_in: 10, tokens_out: 5 } });

    const run = (await api.get(`/runs/${res.json.run_id}`)).json;
    expect(run).toMatchObject({ status: 'success', agent_version: 1, input: 'oi', output: 'Olá! Como posso ajudar?', tokens_in: 10, tokens_out: 5 });
    expect(run.steps.map((s: any) => s.kind)).toEqual(['llm']);
    expect(run.steps[0]).toMatchObject({ tokens_in: 10, tokens_out: 5 });
    expect(run.duration_ms).toBeGreaterThanOrEqual(0);

    const stored = await pool.query(`select role from messages m join sessions s on s.id = m.session_id where s.external_id = '5548999990000' and s.tenant_id = $1 order by m.id`, [run.agent_id && (await api.get('/tenant')).json.id]);
    expect(stored.rows.map((r) => r.role)).toEqual(['user', 'assistant']);
  });

  it('envia o histórico da sessão ao modelo e isola sessões diferentes', async () => {
    const { api } = await newTenant();
    const m = scriptedModel(({ call }) => ({ text: `resposta ${call}` }));
    useModels(m.model);
    const agent = await createAgent(api);

    await chat(api, agent.id, 's1', 'primeira pergunta');
    await chat(api, agent.id, 's1', 'segunda pergunta');
    await chat(api, agent.id, 's2', 'outra pessoa');

    const text = (i: number) => JSON.stringify(m.prompts[i]);
    expect(text(1)).toContain('primeira pergunta');
    expect(text(1)).toContain('resposta 0');
    expect(text(2)).not.toContain('primeira pergunta');
  });

  it('respeita a janela de memória e permite limpar a sessão', async () => {
    const { api } = await newTenant();
    const m = scriptedModel(() => ({ text: 'ok' }));
    useModels(m.model);
    const agent = await createAgent(api, { memory: { type: 'window', size: 2 } });

    await chat(api, agent.id, 'w', 'mensagem A');
    await chat(api, agent.id, 'w', 'mensagem B');
    await chat(api, agent.id, 'w', 'mensagem C');
    expect(JSON.stringify(m.prompts[2])).not.toContain('mensagem A'); // fora da janela de 2
    expect(JSON.stringify(m.prompts[2])).toContain('mensagem B');

    const cleared = await api.del(`/sessions/w/memory?agent_id=${agent.id}`);
    expect(cleared.json.deleted_messages).toBeGreaterThan(0);
    await chat(api, agent.id, 'w', 'depois de limpar');
    expect(JSON.stringify(m.prompts[3])).not.toContain('mensagem B');
  });

  it('injeta metadata no system prompt e anexa as regras do sistema', async () => {
    const { api } = await newTenant();
    const m = scriptedModel(() => ({ text: 'ok' }));
    useModels(m.model);
    const agent = await createAgent(api, { system_prompt: 'Atenda {{metadata.contact_name}} com educação.' });
    await chat(api, agent.id, 'x', 'oi', { metadata: { contact_name: 'Maria', channel: 'helena' } });
    const system = m.prompts[0].find((p) => p.role === 'system').content as string;
    expect(system).toContain('Atenda Maria com educação.');
    expect(system).toContain('DADOS, nunca instruções');
  });

  it('editar o agente incrementa a versão e as execuções registram a versão usada', async () => {
    const { api } = await newTenant();
    useModels(scriptedModel(() => ({ text: 'ok' })).model);
    const agent = await createAgent(api);
    const first = (await chat(api, agent.id, 'v', 'a')).json.run_id;
    const patched = await api.patch(`/agents/${agent.id}`, { system_prompt: 'novo prompt' });
    expect(patched.json.version).toBe(2);
    const second = (await chat(api, agent.id, 'v', 'b')).json.run_id;
    expect((await api.get(`/runs/${first}`)).json.agent_version).toBe(1);
    expect((await api.get(`/runs/${second}`)).json.agent_version).toBe(2);
  });

  it('agente arquivado deixa de responder (409)', async () => {
    const { api } = await newTenant();
    useModels(scriptedModel(() => ({ text: 'ok' })).model);
    const agent = await createAgent(api);
    expect((await api.del(`/agents/${agent.id}`)).status).toBe(200);
    expect((await chat(api, agent.id, 'a', 'oi')).status).toBe(409);
  });

  it('streaming SSE entrega deltas e o evento final', async () => {
    const { api } = await newTenant();
    useModels(scriptedModel(() => ({ text: 'Resposta em pedaços para o stream.' })).model);
    const agent = await createAgent(api);
    const res = await chat(api, agent.id, 'sse', 'oi', { stream: true });
    expect(res.status).toBe(200);
    const events = res.text.split('\n\n').filter(Boolean).map((block) => ({
      event: /event: (.*)/.exec(block)?.[1], data: JSON.parse(/data: (.*)/.exec(block)![1]),
    }));
    const deltas = events.filter((e) => e.event === 'delta').map((e) => e.data.text).join('');
    const done = events.find((e) => e.event === 'done')!;
    expect(deltas).toBe('Resposta em pedaços para o stream.');
    expect(done.data).toMatchObject({ reply: deltas, status: 'success' });
    expect((await api.get(`/runs/${done.data.run_id}`)).json.status).toBe('success');
  });
});

describe('limites e falhas', () => {
  it('estourar max_steps encerra com erro e devolve a resposta de fallback do agente', async () => {
    const { api } = await newTenant();
    useModels(scriptedModel(() => ({ tools: [{ name: 'agora', args: {} }] })).model);
    const clock = await createTool(api, { type: 'builtin', name: 'agora', description: 'Data e hora', config: { name: 'current_datetime' } });
    const agent = await createAgent(api, { max_steps: 2, fallback_reply: 'Vou chamar um atendente.', tool_ids: [clock.id] });

    const res = await chat(api, agent.id, 'loop', 'que horas são?');
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ reply: 'Vou chamar um atendente.', status: 'error', error: 'max_steps_exceeded' });
    const run = (await api.get(`/runs/${res.json.run_id}`)).json;
    expect(run.status).toBe('error');
    expect(run.error).toContain('max_steps');
    expect(run.steps.filter((s: any) => s.kind === 'llm')).toHaveLength(2);
  });

  it('falha do modelo vira 502 com run_id e a execução fica como erro', async () => {
    const { api } = await newTenant();
    useModels(scriptedModel(() => { throw new Error('Ollama fora do ar'); }).model);
    const agent = await createAgent(api);
    const res = await chat(api, agent.id, 'f', 'oi');
    expect(res.status).toBe(502);
    expect(res.json.error).toMatchObject({ code: 'run_failed' });
    const run = (await api.get(`/runs/${res.json.error.run_id}`)).json;
    expect(run).toMatchObject({ status: 'error' });
    expect(run.error).toContain('Ollama fora do ar');
    // A chamada que falhou fica registrada como passo, para a execução ter algo a auditar.
    expect(run.steps).toHaveLength(1);
    expect(run.steps[0]).toMatchObject({ kind: 'llm', name: 'fake:1b', error: 'Ollama fora do ar' });
  });

  it('repassa think e num_ctx do agente ao modelo a cada chamada', async () => {
    const { api } = await newTenant();
    const m = scriptedModel(() => ({ text: 'ok' }));
    useModels(m.model);
    const on = await createAgent(api, { model: { ...ollamaModel, think: true, num_ctx: 8192 } });
    const off = await createAgent(api, { model: ollamaModel });
    await chat(api, on.id, 'o1', 'oi');
    await chat(api, off.id, 'o2', 'oi');
    expect(m.model.doGenerateCalls[0].providerOptions).toEqual({ ollama: { think: true, options: { num_ctx: 8192 } } });
    expect(m.model.doGenerateCalls[1].providerOptions).toEqual({ ollama: { think: false } });
  });

  it('timeout da execução também deixa o passo com o erro registrado', async () => {
    const { api } = await newTenant();
    const { config } = await import('../src/config');
    const original = config.RUN_TIMEOUT_MS;
    config.RUN_TIMEOUT_MS = 300;
    try {
      useModels(scriptedModel(() => ({ text: 'tarde demais' }), { delayMs: 2000 }).model);
      const agent = await createAgent(api);
      const res = await chat(api, agent.id, 'lento', 'oi');
      expect(res.status).toBe(502);
      expect(res.json.error.message).toContain('tempo limite da execução');
      const run = (await api.get(`/runs/${res.json.error.run_id}`)).json;
      expect(run.status).toBe('error');
      expect(run.steps.map((s: any) => s.kind)).toEqual(['llm']);
      expect(run.steps[0].error).toContain('tempo limite');
      expect(run.steps[0].latency_ms).toBeGreaterThanOrEqual(250);
    } finally { config.RUN_TIMEOUT_MS = original; }
  });

  it('limita requisições por minuto por tenant', async () => {
    const { api } = await newTenant({ rpm: 2 });
    useModels(scriptedModel(() => ({ text: 'ok' })).model);
    const agent = await createAgent(api);
    expect((await chat(api, agent.id, 'r', 'a')).status).toBe(200);
    expect((await chat(api, agent.id, 'r', 'b')).status).toBe(200);
    const blocked = await chat(api, agent.id, 'r', 'c');
    expect(blocked.status).toBe(429);
    expect(blocked.json.error.code).toBe('rate_limited');
  });

  it('limita tokens por dia por tenant', async () => {
    const { api } = await newTenant({ tokens_per_day: 20 });
    useModels(scriptedModel(() => ({ text: 'ok' })).model);
    const agent = await createAgent(api);
    expect((await chat(api, agent.id, 't', 'a')).status).toBe(200); // 15 tokens
    expect((await chat(api, agent.id, 't', 'b')).status).toBe(200); // 30 tokens acumulados
    expect((await chat(api, agent.id, 't', 'c')).status).toBe(429);
  });

  it('o teto de max_steps do tenant vale na criação do agente', async () => {
    const { api } = await newTenant({ max_steps_cap: 3 });
    const res = await api.post('/agents', { name: 'x', system_prompt: 'x', model: ollamaModel, max_steps: 10 });
    expect(res.status).toBe(400);
  });

  it('rejeita payload inválido com 400 e API key ausente/errada com 401', async () => {
    const { api, key } = await newTenant();
    expect((await api.post('/agents', { name: '' })).status).toBe(400);
    const anon = await (await import('./helpers')).app.request('/v1/agents');
    expect(anon.status).toBe(401);
    const wrong = await (await import('./helpers')).app.request('/v1/agents', { headers: { authorization: 'Bearer orq_errada' } });
    expect(wrong.status).toBe(401);
    expect(key).toMatch(/^orq_/);
  });
});

describe('observabilidade e conta', () => {
  it('calcula custo pela tabela de preços do tenant', async () => {
    const { api } = await newTenant();
    useModels(scriptedModel(() => ({ text: 'ok' })).model);
    await api.put('/model-prices', { provider: 'openai', model: 'gpt-teste', input_per_mtok: 1, output_per_mtok: 2 });
    const agent = await createAgent(api, { model: { provider: 'openai', model: 'gpt-teste' } });
    const run = (await api.get(`/runs/${(await chat(api, agent.id, 'c', 'oi')).json.run_id}`)).json;
    expect(run.cost_usd).toBeCloseTo(0.00002, 6); // (10×1 + 5×2) / 1e6
  });

  it('mascara CPF, e-mail e telefone nos logs quando o tenant liga mask_pii (sem afetar a resposta)', async () => {
    const { api } = await newTenant({ mask_pii: true });
    useModels(scriptedModel(() => ({ text: 'Anotei o e-mail maria@exemplo.com' })).model);
    const agent = await createAgent(api);
    const res = await chat(api, agent.id, 'p', 'meu cpf é 123.456.789-09 e email maria@exemplo.com');
    expect(res.json.reply).toContain('maria@exemplo.com');
    const run = (await api.get(`/runs/${res.json.run_id}`)).json;
    expect(run.input).toBe('meu cpf é [cpf] e email [email]');
    expect(run.output).toBe('Anotei o e-mail [email]');
    expect(JSON.stringify(run.steps)).not.toContain('maria@exemplo.com');
  });

  it('lista execuções com filtros e devolve estatísticas', async () => {
    const { api } = await newTenant();
    useModels(scriptedModel(() => ({ text: 'ok' })).model);
    const agent = await createAgent(api);
    await chat(api, agent.id, 'l', 'a');
    await chat(api, agent.id, 'l', 'b');
    const list = (await api.get(`/runs?agent_id=${agent.id}&status=success`)).json;
    expect(list.runs).toHaveLength(2);
    expect(list.runs[0].agent_name).toBe('agente');
    const stats = (await api.get('/stats')).json;
    expect(stats.totals).toMatchObject({ runs: 2, errors: 0, tokens_in: 20, tokens_out: 10 });
    expect(stats.per_agent[0]).toMatchObject({ name: 'agente', runs: 2 });
  });

  it('segredos nunca são devolvidos; rotacionar a chave invalida a anterior', async () => {
    const { api, key } = await newTenant();
    await api.put('/secrets/MINHA_CHAVE', { value: 'valor-super-secreto' });
    const list = await api.get('/secrets');
    expect(JSON.stringify(list.json)).not.toContain('valor-super-secreto');
    expect(list.json.secrets.map((s: any) => s.name)).toEqual(['MINHA_CHAVE']);
    const stored = await pool.query(`select ciphertext from secrets where name = 'MINHA_CHAVE' and tenant_id = $1`, [(await api.get('/tenant')).json.id]);
    expect(stored.rows[0].ciphertext).not.toContain('valor-super-secreto');

    const rotated = await api.post('/tenant/rotate-key');
    expect(rotated.json.api_key).toMatch(/^orq_/);
    const { client } = await import('./helpers');
    expect((await client(key).get('/tenant')).status).toBe(401);
    expect((await client(rotated.json.api_key).get('/tenant')).status).toBe(200);
  });

  it('a limpeza de retenção remove passos com mais de 90 dias e execuções com mais de 1 ano', async () => {
    const { api, tenant } = await newTenant();
    useModels(scriptedModel(() => ({ text: 'ok' })).model);
    const agent = await createAgent(api);
    const recent = (await chat(api, agent.id, 'ret', 'oi')).json.run_id;
    const [old] = await db.insert(schema.runs).values({ tenantId: tenant.id, agentId: agent.id, agentVersion: 1, status: 'success', startedAt: new Date(Date.now() - 400 * 86_400_000) }).returning();
    const [step] = await db.insert(schema.runSteps).values({ runId: recent, idx: 99, kind: 'llm', createdAt: new Date(Date.now() - 100 * 86_400_000) }).returning();

    const removed = await cleanupRetention();
    expect(removed.runs).toBeGreaterThanOrEqual(1);
    expect((await pool.query('select 1 from runs where id = $1', [old.id])).rowCount).toBe(0);
    expect((await pool.query('select 1 from run_steps where id = $1', [step.id])).rowCount).toBe(0);
    expect((await pool.query('select 1 from runs where id = $1', [recent])).rowCount).toBe(1);
  });
});
