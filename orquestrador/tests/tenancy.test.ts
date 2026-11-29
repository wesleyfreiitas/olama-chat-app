import { afterAll, describe, expect, it } from 'vitest';
import { searchKnowledgeBase } from '../src/knowledge/search';
import { createAgent, createTenant, createTool, db, deleteTenant, schema, scriptedModel, useModels, waitFor } from './helpers';
import { eq } from 'drizzle-orm';

const tenants: string[] = [];
afterAll(async () => { for (const id of tenants) await deleteTenant(id); });

describe('isolamento entre tenants', () => {
  it('um tenant nunca enxerga nem altera agentes, tools, bases, execuções e segredos de outro', async () => {
    const A = await createTenant(); const B = await createTenant();
    tenants.push(A.tenant.id, B.tenant.id);
    useModels(scriptedModel(() => ({ text: 'ok' })).model);

    // Tenant A cria de tudo.
    const kb = (await A.api.post('/knowledge-bases', { name: 'segredos de A' })).json;
    const doc = (await A.api.post(`/knowledge-bases/${kb.id}/documents`, { name: 'a.txt', text: 'código secreto do cofre da empresa A é 4711' })).json;
    await waitFor(async () => (await A.api.get(`/knowledge-bases/${kb.id}/documents/${doc.id}`)).json.status === 'ready');
    const tool = await createTool(A.api, { type: 'knowledge_base', name: 'cofre', description: 'x', config: { kb_id: kb.id } });
    const agent = await createAgent(A.api, { tool_ids: [tool.id] });
    const run = (await A.api.post(`/agents/${agent.id}/chat`, { session_id: 's', message: 'oi' })).json;
    await A.api.put('/secrets/CHAVE_A', { value: 'valor-de-A' });

    // Tenant B tenta alcançar tudo isso: sempre 404.
    for (const path of [
      `/agents/${agent.id}`, `/tools/${tool.id}`, `/knowledge-bases/${kb.id}`, `/knowledge-bases/${kb.id}/documents`,
      `/knowledge-bases/${kb.id}/documents/${doc.id}`, `/runs/${run.run_id}`,
    ]) expect((await B.api.get(path)).status, `GET ${path}`).toBe(404);
    expect((await B.api.post(`/agents/${agent.id}/chat`, { session_id: 's', message: 'oi' })).status).toBe(404);
    expect((await B.api.patch(`/agents/${agent.id}`, { name: 'invadido' })).status).toBe(404);
    expect((await B.api.del(`/agents/${agent.id}`)).status).toBe(404);
    expect((await B.api.patch(`/tools/${tool.id}`, { description: 'invadido' })).status).toBe(404);
    expect((await B.api.del(`/tools/${tool.id}`)).status).toBe(404);
    expect((await B.api.post(`/tools/${tool.id}/test`, { args: { query: 'cofre' } })).status).toBe(404);
    expect((await B.api.post(`/knowledge-bases/${kb.id}/search`, { query: 'código secreto cofre' })).status).toBe(404);
    expect((await B.api.del(`/knowledge-bases/${kb.id}`)).status).toBe(404);
    expect((await B.api.del(`/sessions/s/memory?agent_id=${agent.id}`)).status).toBe(404);

    // Listagens de B vêm vazias.
    expect((await B.api.get('/agents')).json.agents).toEqual([]);
    expect((await B.api.get('/tools')).json.tools).toEqual([]);
    expect((await B.api.get('/knowledge-bases')).json.knowledge_bases).toEqual([]);
    expect((await B.api.get('/runs')).json.runs).toEqual([]);
    expect((await B.api.get('/secrets')).json.secrets).toEqual([]);
    expect((await B.api.get('/stats')).json.totals.runs).toBe(0);

    // B não consegue referenciar recursos de A ao criar os seus.
    expect((await B.api.post('/tools', { type: 'knowledge_base', name: 'roubo', description: 'x', config: { kb_id: kb.id } })).status).toBe(400);
    expect((await B.api.post('/tools', { type: 'agent', name: 'roubo_agente', description: 'x', config: { agent_id: agent.id } })).status).toBe(400);
    expect((await B.api.post('/agents', { name: 'x', system_prompt: 'x', model: { provider: 'ollama', model: 'm' }, tool_ids: [tool.id] })).status).toBe(400);
    const own = await createAgent(B.api);
    expect((await B.api.put(`/agents/${own.id}/tools`, { tool_ids: [tool.id] })).status).toBe(400);

    // Mesmo chamando a função de busca direto, a base de A não responde para B.
    await expect(searchKnowledgeBase({ tenantId: B.tenant.id, kbId: kb.id, query: 'cofre' })).rejects.toThrow(/não encontrad/);

    // Nada mudou para A.
    const stillA = (await A.api.get(`/agents/${agent.id}`)).json;
    expect(stillA.name).toBe('agente');
    expect(stillA.tools).toHaveLength(1);
    expect((await A.api.get('/secrets')).json.secrets).toHaveLength(1);
  });

  it('mesmo session_id em tenants diferentes não compartilha memória', async () => {
    const A = await createTenant(); const B = await createTenant();
    tenants.push(A.tenant.id, B.tenant.id);
    const m = scriptedModel(() => ({ text: 'ok' }));
    useModels(m.model);
    const agentA = await createAgent(A.api); const agentB = await createAgent(B.api);
    await A.api.post(`/agents/${agentA.id}/chat`, { session_id: '5548999990000', message: 'informação confidencial de A' });
    await B.api.post(`/agents/${agentB.id}/chat`, { session_id: '5548999990000', message: 'oi do B' });
    expect(JSON.stringify(m.prompts[1])).not.toContain('confidencial');
  });

  it('o banco tem RLS ligado em todas as tabelas de negócio (segunda barreira no Supabase)', async () => {
    const rows = await db.execute<{ relname: string; relrowsecurity: boolean }>(
      (await import('drizzle-orm')).sql`select relname, relrowsecurity from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace and relname <> '_migrations'`);
    expect(rows.rows.length).toBeGreaterThanOrEqual(13);
    expect(rows.rows.filter((r) => !r.relrowsecurity).map((r) => r.relname)).toEqual([]);
  });
});

describe('trava de sessão', () => {
  it('mensagens seguidas da mesma conversa são respondidas uma de cada vez, cada uma vendo as anteriores', async () => {
    const T = await createTenant();
    tenants.push(T.tenant.id);
    const m = scriptedModel(({ call }) => ({ text: `resposta ${call}` }), { delayMs: 80 });
    useModels(m.model);
    const agent = await createAgent(T.api);

    // Três mensagens "picadas" disparadas ao mesmo tempo.
    const results = await Promise.all(['um', 'dois', 'três'].map((msg) => T.api.post(`/agents/${agent.id}/chat`, { session_id: 'mesma', message: msg })));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200]);

    // Sem trava, as chamadas ao modelo se sobreporiam e algumas não veriam as anteriores.
    // Com a trava, a n-ésima chamada enxerga exatamente as n-1 trocas anteriores: 2*(n-1) mensagens + a nova.
    const nonSystem = m.prompts.map((p) => p.filter((x) => x.role !== 'system').length);
    expect(nonSystem).toEqual([1, 3, 5]);

    // Memória gravada em pares user/assistant, sem intercalar execuções.
    const [session] = await db.select().from(schema.sessions).where(eq(schema.sessions.agentId, agent.id));
    const stored = await db.select().from(schema.messages).where(eq(schema.messages.sessionId, session.id)).orderBy(schema.messages.id);
    expect(stored.map((r) => r.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'user', 'assistant']);
  });

  it('conversas diferentes rodam em paralelo (a trava é por sessão)', async () => {
    const T = await createTenant();
    tenants.push(T.tenant.id);
    useModels(scriptedModel(() => ({ text: 'ok' }), { delayMs: 300 }).model);
    const agent = await createAgent(T.api);
    const started = Date.now();
    await Promise.all(['a', 'b', 'c'].map((s) => T.api.post(`/agents/${agent.id}/chat`, { session_id: s, message: 'oi' })));
    expect(Date.now() - started).toBeLessThan(800); // serial seria ~900 ms
  });
});
