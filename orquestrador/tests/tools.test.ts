import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { createAgent, createTenant, createTool, deleteTenant, scriptedModel, startEchoServer, useModels, waitFor, type Api } from './helpers';

const tenants: string[] = [];
const newTenant = async () => { const t = await createTenant(); tenants.push(t.tenant.id); return t; };
afterAll(async () => { for (const id of tenants) await deleteTenant(id); });

const chat = (api: Api, agentId: string, session: string, message: string) => api.post(`/agents/${agentId}/chat`, { session_id: session, message });

describe('tool knowledge_base (RAG)', () => {
  it('ingere um documento pela fila, busca por similaridade e responde usando o trecho', async () => {
    const { api } = await newTenant();
    const kb = (await api.post('/knowledge-bases', { name: 'Produtos' })).json;
    expect(kb).toMatchObject({ embedding_model: 'qwen3-embedding:0.6b', dimensions: 1024 });

    const doc = (await api.post(`/knowledge-bases/${kb.id}/documents`, {
      name: 'planos.md',
      text: '# Planos\n\nO plano Uppchannel Plus custa R$ 99 por mês e inclui três atendentes.\n\nO plano Upphone custa R$ 49 e inclui telefonia VoIP.\n\nHorário de suporte: segunda a sexta, das 8h às 18h.',
    })).json;
    expect(doc.status).toBe('pending');
    const ready = await waitFor(async () => { const d = (await api.get(`/knowledge-bases/${kb.id}/documents/${doc.id}`)).json; return d.status === 'ready' ? d : d.status === 'error' ? Promise.reject(new Error(d.error)) : false; });
    expect(ready.chunk_count).toBeGreaterThan(0);

    const search = (await api.post(`/knowledge-bases/${kb.id}/search`, { query: 'quanto custa o plano Upphone telefonia', top_k: 2 })).json;
    expect(search.results[0].content).toContain('Upphone');
    expect(search.results[0].score).toBeGreaterThan(search.results[1]?.score ?? 0);

    const tool = await createTool(api, {
      type: 'knowledge_base', name: 'consultar_produtos', description: 'Consulta preços e planos dos produtos.', config: { kb_id: kb.id, top_k: 2 },
    });
    const m = scriptedModel(({ call }) => call === 0 ? { tools: [{ name: 'consultar_produtos', args: { query: 'preço plano Upphone' } }] } : { text: 'O Upphone custa R$ 49.' });
    useModels(m.model);
    const agent = await createAgent(api, { tool_ids: [tool.id] });

    const res = await chat(api, agent.id, 'rag', 'quanto custa o Upphone?');
    expect(res.json.reply).toBe('O Upphone custa R$ 49.');
    const run = (await api.get(`/runs/${res.json.run_id}`)).json;
    expect(run.steps.map((s: any) => `${s.kind}:${s.name}`)).toEqual(['llm:fake:1b', 'tool:consultar_produtos', 'llm:fake:1b']);
    expect(run.steps[1].output.results[0].content).toContain('Upphone');
    expect(run.tokens_in).toBe(20); // duas chamadas ao modelo
    // regra anti-vazamento da Sofia chega ao modelo quando há tool de conhecimento
    expect(JSON.stringify(m.prompts[0])).toContain('similaridade');
  });

  it('min_score filtra resultados fracos', async () => {
    const { api } = await newTenant();
    const kb = (await api.post('/knowledge-bases', { name: 'x' })).json;
    const doc = (await api.post(`/knowledge-bases/${kb.id}/documents`, { name: 'a.txt', text: 'gatos dormem muito durante o dia' })).json;
    await waitFor(async () => (await api.get(`/knowledge-bases/${kb.id}/documents/${doc.id}`)).json.status === 'ready');
    const tool = await createTool(api, { type: 'knowledge_base', name: 'buscar', description: 'busca', config: { kb_id: kb.id, min_score: 0.9 } });
    const out = (await api.post(`/tools/${tool.id}/test`, { args: { query: 'foguetes espaciais quânticos' } })).json.output;
    expect(out.results).toEqual([]);
  });

  it('aceita upload multipart e marca erro em formato não suportado', async () => {
    const { api, key } = await newTenant();
    const kb = (await api.post('/knowledge-bases', { name: 'up' })).json;
    const send = async (name: string, content: string, type: string) => {
      const form = new FormData();
      form.set('file', new File([content], name, { type }));
      const { app } = await import('./helpers');
      const res = await app.request(`/v1/knowledge-bases/${kb.id}/documents`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form });
      return res.json() as Promise<any>;
    };
    const good = await send('manual.md', '# Manual\n\nPara reiniciar o roteador, desligue-o por 30 segundos.', 'text/markdown');
    const bad = await send('planilha.xlsx', 'binário qualquer', 'application/octet-stream');
    expect((await waitFor(async () => { const d = (await api.get(`/knowledge-bases/${kb.id}/documents/${good.id}`)).json; return d.status === 'ready' && d; })).chunk_count).toBe(1);
    const failed = await waitFor(async () => { const d = (await api.get(`/knowledge-bases/${kb.id}/documents/${bad.id}`)).json; return d.status === 'error' && d; });
    expect(failed.error).toContain('formato não suportado');
  });
});

describe('tool http', () => {
  it('injeta argumentos (codificados) e segredos; o segredo nunca chega ao modelo nem aos logs', async () => {
    const { api } = await newTenant();
    const echo = await startEchoServer();
    try {
      await api.put('/secrets/API_TOKEN', { value: 'tok-super-secreto-123' });
      const tool = await createTool(api, {
        type: 'http', name: 'buscar_item', description: 'Busca um item pelo id',
        input_schema: { type: 'object', properties: { id: { type: 'string' }, nota: { type: 'string' } }, required: ['id'] },
        config: {
          method: 'POST', url: `${echo.url}/itens/{{args.id}}?origem={{metadata.channel}}`,
          headers: { Authorization: 'Bearer {{secret:API_TOKEN}}' },
          body_template: '{"nota":"{{args.nota}}"}', allowed_hosts: ['127.0.0.1'],
        },
      });
      const m = scriptedModel(({ call }) => call === 0 ? { tools: [{ name: 'buscar_item', args: { id: 'a b/c', nota: 'diz "oi"' } }] } : { text: 'Encontrei.' });
      useModels(m.model);
      const agent = await createAgent(api, { tool_ids: [tool.id] });

      const res = await api.post(`/agents/${agent.id}/chat`, { session_id: 'h', message: 'busca', metadata: { channel: 'helena' } });
      expect(res.json.reply).toBe('Encontrei.');

      const seen = echo.requests[0];
      expect(seen.method).toBe('POST');
      expect(seen.url).toBe('/itens/a%20b%2Fc?origem=helena');
      expect(seen.headers.authorization).toBe('Bearer tok-super-secreto-123');
      expect(JSON.parse(seen.body)).toEqual({ nota: 'diz "oi"' });

      const run = (await api.get(`/runs/${res.json.run_id}`)).json;
      const toolStep = run.steps.find((s: any) => s.kind === 'tool');
      expect(toolStep.output.status).toBe(200);
      expect(toolStep.output.body.token_seen).toBe('Bearer [segredo]'); // a API ecoou o segredo; foi redigido
      expect(JSON.stringify(run)).not.toContain('tok-super-secreto-123');
      expect(JSON.stringify(m.prompts)).not.toContain('tok-super-secreto-123');
    } finally { await echo.close(); }
  });

  it('erro de tool volta ao modelo como resultado e não derruba a execução', async () => {
    const { api } = await newTenant();
    const tool = await createTool(api, {
      type: 'http', name: 'externa', description: 'API externa',
      config: { method: 'GET', url: 'https://api.nao-permitida.example/dados', allowed_hosts: ['api.permitida.example'] },
    });
    const m = scriptedModel(({ call }) => call === 0 ? { tools: [{ name: 'externa', args: {} }] } : { text: 'Não consegui consultar agora.' });
    useModels(m.model);
    const agent = await createAgent(api, { tool_ids: [tool.id] });

    const res = await chat(api, agent.id, 'err', 'consulta');
    expect(res.status).toBe(200);
    expect(res.json.reply).toBe('Não consegui consultar agora.');
    expect(JSON.stringify(m.prompts[1])).toContain('allowed_hosts'); // o modelo viu o erro
    const run = (await api.get(`/runs/${res.json.run_id}`)).json;
    expect(run.status).toBe('success');
    expect(run.steps.find((s: any) => s.kind === 'tool').error).toContain('allowed_hosts');
  });

  it('estourar o timeout da tool devolve erro ao modelo', async () => {
    const { api } = await newTenant();
    const echo = await startEchoServer();
    try {
      const tool = await createTool(api, { type: 'http', name: 'lenta', description: 'lenta', config: { url: `${echo.url}/slow`, allowed_hosts: ['127.0.0.1'] } });
      const out = (await api.post(`/tools/${tool.id}/test`, { args: {} })).json.output;
      expect(out.error).toMatch(/tempo limite/);
    } finally { await echo.close(); }
  }, 15_000);

  it('bloqueia redirecionamento para fora de allowed_hosts (ex.: metadata da nuvem)', async () => {
    const { api } = await newTenant();
    const echo = await startEchoServer();
    try {
      const tool = await createTool(api, { type: 'http', name: 'redir', description: 'x', config: { url: `${echo.url}/redirect`, allowed_hosts: ['127.0.0.1'] } });
      const out = (await api.post(`/tools/${tool.id}/test`, { args: {} })).json.output;
      expect(out.error).toContain('allowed_hosts');
    } finally { await echo.close(); }
  });

  it('bloqueia IPs privados (SSRF) quando HTTP_TOOL_ALLOW_PRIVATE está desligado', async () => {
    const { api } = await newTenant();
    const echo = await startEchoServer();
    config.HTTP_TOOL_ALLOW_PRIVATE = false;
    try {
      const byIp = await createTool(api, { type: 'http', name: 'por_ip', description: 'x', config: { url: `${echo.url}/x`, allowed_hosts: ['127.0.0.1'] } });
      expect((await api.post(`/tools/${byIp.id}/test`, { args: {} })).json.output.error).toContain('bloqueado');
      const byName = await createTool(api, { type: 'http', name: 'por_nome', description: 'x', config: { url: `http://localhost:${echo.port}/x`, allowed_hosts: ['localhost'] } });
      expect((await api.post(`/tools/${byName.id}/test`, { args: {} })).json.output.error).toMatch(/bloqueado/);
      expect(echo.requests).toHaveLength(0); // nem chegou a conectar
    } finally { config.HTTP_TOOL_ALLOW_PRIVATE = true; await echo.close(); }
  });

  it('exige allowed_hosts e valida o config na criação', async () => {
    const { api } = await newTenant();
    expect((await api.post('/tools', { type: 'http', name: 'sem_hosts', description: 'x', config: { url: 'https://x.com', allowed_hosts: [] } })).status).toBe(400);
    expect((await api.post('/tools', { type: 'http', name: 'Nome Inválido', description: 'x', config: { url: 'https://x.com', allowed_hosts: ['x.com'] } })).status).toBe(400);
    await createTool(api, { type: 'builtin', name: 'unica', description: 'x', config: { name: 'current_datetime' } });
    expect((await api.post('/tools', { type: 'builtin', name: 'unica', description: 'x', config: { name: 'current_datetime' } })).status).toBe(409);
  });
});

describe('tool builtin', () => {
  it('transferir para humano aparece em "actions" da resposta', async () => {
    const { api } = await newTenant();
    const tool = await createTool(api, { type: 'builtin', name: 'transferir_humano', description: 'Passa a conversa para um atendente', config: { name: 'transfer_to_human' } });
    useModels(scriptedModel(({ call }) => call === 0 ? { tools: [{ name: 'transferir_humano', args: { reason: 'cliente irritado' } }] } : { text: 'Vou te transferir.' }).model);
    const agent = await createAgent(api, { tool_ids: [tool.id] });
    const res = await chat(api, agent.id, 'hum', 'quero falar com uma pessoa');
    expect(res.json.reply).toBe('Vou te transferir.');
    expect(res.json.actions).toEqual([{ type: 'transfer_to_human', reason: 'cliente irritado' }]);
  });
});

describe('tool agent (multiagente)', () => {
  it('um agente chama outro e a execução filha fica ligada à principal', async () => {
    const { api } = await newTenant();
    const specialist = await createAgent(api, { name: 'especialista', model: { provider: 'ollama', model: 'especialista' } });
    const tool = await createTool(api, { type: 'agent', name: 'perguntar_especialista', description: 'Pergunta ao especialista', config: { agent_id: specialist.id } });
    const orchestrator = await createAgent(api, { name: 'principal', model: { provider: 'ollama', model: 'principal' }, tool_ids: [tool.id] });

    useModels({
      especialista: scriptedModel(() => ({ text: 'Resposta do especialista.' })).model,
      principal: scriptedModel(({ call }) => call === 0 ? { tools: [{ name: 'perguntar_especialista', args: { input: 'dúvida técnica' } }] } : { text: 'O especialista disse: ok.' }).model,
    });

    const res = await chat(api, orchestrator.id, 'multi', 'preciso de ajuda técnica');
    expect(res.json.reply).toBe('O especialista disse: ok.');
    const run = (await api.get(`/runs/${res.json.run_id}`)).json;
    expect(run.child_run_ids).toHaveLength(1);
    const child = (await api.get(`/runs/${run.child_run_ids[0]}`)).json;
    expect(child).toMatchObject({ parent_run_id: res.json.run_id, agent_id: specialist.id, input: 'dúvida técnica', output: 'Resposta do especialista.' });
    expect(run.steps.find((s: any) => s.kind === 'tool').output).toEqual({ reply: 'Resposta do especialista.' });
  });

  it('detecta ciclos (agente chamando a si mesmo) e devolve o erro ao modelo', async () => {
    const { api } = await newTenant();
    const agent = await createAgent(api);
    const tool = await createTool(api, { type: 'agent', name: 'chamar_a_mim', description: 'recursão', config: { agent_id: agent.id } });
    await api.put(`/agents/${agent.id}/tools`, { tool_ids: [tool.id] });
    useModels(scriptedModel(({ call }) => call === 0 ? { tools: [{ name: 'chamar_a_mim', args: { input: 'oi' } }] } : { text: 'Evitei o ciclo.' }).model);

    const res = await chat(api, agent.id, 'ciclo', 'teste');
    expect(res.json.reply).toBe('Evitei o ciclo.');
    const run = (await api.get(`/runs/${res.json.run_id}`)).json;
    expect(run.steps.find((s: any) => s.kind === 'tool').error).toContain('ciclo');
    expect(run.child_run_ids).toHaveLength(0);
  });
});

describe('tool mcp', () => {
  let tenantApi: Api;
  beforeAll(async () => { tenantApi = (await newTenant()).api; });

  it('valida o config e desativa a tool com erro claro quando o servidor MCP não responde', async () => {
    const tool = await createTool(tenantApi, { type: 'mcp', name: 'helena', description: 'MCP da Helena', config: { url: 'http://127.0.0.1:9/mcp', allow_tools: ['enviar_texto'] } });
    const res = await tenantApi.post(`/tools/${tool.id}/test`, { args: {} });
    expect(res.status).toBe(400); // nenhuma tool pôde ser montada
    expect(res.json.error.message).toContain('não foi possível montar a tool');
    expect((await tenantApi.post('/tools', { type: 'mcp', name: 'ruim', description: 'x', config: { url: 'não-é-url' } })).status).toBe(400);
  });
});

describe('renomear tool citada no prompt', () => {
  it('avisa quais agentes ainda citam o nome antigo, sem alterar o prompt', async () => {
    const { api } = await newTenant();
    const tool = await createTool(api, { type: 'builtin', name: 'agora', description: 'Data e hora atuais.', config: { name: 'current_datetime' } });
    const outra = await createTool(api, { type: 'builtin', name: 'humano', description: 'Transfere.', config: { name: 'transfer_to_human' } });
    const citando = await createAgent(api, { name: 'cita', system_prompt: 'Sempre chame agora antes de responder.', tool_ids: [tool.id, outra.id] });
    await createAgent(api, { name: 'nao-cita', system_prompt: 'Responda curto. agora_mesmo não é tool.', tool_ids: [tool.id] });

    const res = await api.patch(`/tools/${tool.id}`, { name: 'data_hora' });
    expect(res.status).toBe(200);
    expect(res.json.name).toBe('data_hora');
    expect(res.json.warnings).toEqual([expect.objectContaining({ agent_id: citando.id, agent_name: 'cita' })]);
    expect((await api.get(`/agents/${citando.id}`)).json.system_prompt).toContain('chame agora');

    const semAviso = await api.patch(`/tools/${outra.id}`, { name: 'atendente' });
    expect(semAviso.json.warnings).toBeUndefined();
    expect((await api.patch(`/tools/${tool.id}`, { description: 'Só a descrição.' })).json.warnings).toBeUndefined();
  });
});
