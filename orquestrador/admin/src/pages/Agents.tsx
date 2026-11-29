import { useMemo, useRef, useState, type FormEvent } from 'react';
import { api } from '../api';
import { checkToolMentions } from '../lib/toolMentions';
import { PROVIDERS, type Agent, type AgentPayload, type Provider } from '../types';
import {
  Badge, Card, confirmAction, Empty, ErrorBox, errMsg, Field, fmtDate, go, Link, Notice, PageHeader, Spinner, useAsync,
} from '../ui';
import { Playground } from './Playground';

export function AgentsList() {
  const [archived, setArchived] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const { data, error, loading, reload } = useAsync(() => api.agents(archived), [archived]);
  const restore = async (a: Agent) => {
    try { await api.updateAgent(a.id, { status: 'active' }); setMsg(null); reload(true); } catch (e) { setMsg(errMsg(e)); }
  };
  return (
    <>
      <PageHeader title="Agentes">
        <label className="check"><input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} /> Mostrar arquivados</label>
        <Link to="agentes/novo" className="btn primary">Novo agente</Link>
      </PageHeader>
      {msg && <Notice kind="error">{msg}</Notice>}
      {error && <ErrorBox message={error} onRetry={() => reload()} />}
      {loading && !data && <Spinner />}
      {data && data.length === 0 && <Empty>Nenhum agente ainda. Crie o primeiro.</Empty>}
      {data && data.length > 0 && (
        <Card>
          <div className="table-wrap"><table>
            <thead><tr><th>Nome</th><th>Modelo</th><th className="num">Versão</th><th className="num">Tools</th><th>Status</th><th>Atualizado</th><th /></tr></thead>
            <tbody>{data.map((a) => (
              <tr key={a.id}>
                <td><Link to={`agentes/${a.id}`}>{a.name}</Link></td>
                <td><span className="mono">{a.model.provider}/{a.model.model}</span></td>
                <td className="num">v{a.version}</td>
                <td className="num">{a.tool_count ?? 0}</td>
                <td>{a.status === 'active' ? <Badge kind="ok">Ativo</Badge> : <Badge kind="muted">Arquivado</Badge>}</td>
                <td>{fmtDate(a.updated_at)}</td>
                <td className="right">{a.status === 'archived' && <button className="btn small" onClick={() => void restore(a)}>Restaurar</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        </Card>
      )}
    </>
  );
}

interface FormState {
  name: string; system_prompt: string; provider: Provider; model: string; base_url: string; temperature: string;
  max_tokens: string; num_ctx: string; think: boolean; api_key_secret: string; memory_size: string; max_steps: string;
  fallback_reply: string; tool_ids: string[];
}
const EMPTY: FormState = {
  name: '', system_prompt: '', provider: 'ollama', model: '', base_url: '', temperature: '', max_tokens: '', num_ctx: '', think: false,
  api_key_secret: '', memory_size: '20', max_steps: '10', fallback_reply: '', tool_ids: [],
};
const fromAgent = (a: Agent): FormState => ({
  name: a.name, system_prompt: a.system_prompt, provider: a.model.provider, model: a.model.model, base_url: a.model.base_url ?? '',
  temperature: a.model.temperature?.toString() ?? '', max_tokens: a.model.max_tokens?.toString() ?? '', num_ctx: a.model.num_ctx?.toString() ?? '', think: a.model.think ?? false,
  api_key_secret: a.model.api_key_secret ?? '', memory_size: String(a.memory.size), max_steps: String(a.max_steps),
  fallback_reply: a.fallback_reply ?? '', tool_ids: (a.tools ?? []).map((t) => t.id),
});

function toPayload(f: FormState): AgentPayload {
  const num = (s: string, label: string, int: boolean): number | undefined => {
    if (!s.trim()) return undefined;
    const n = Number(s.replace(',', '.'));
    if (!Number.isFinite(n) || (int && !Number.isInteger(n))) throw new Error(`${label}: número inválido`);
    return n;
  };
  const model: AgentPayload['model'] = { provider: f.provider, model: f.model.trim() };
  if (f.base_url.trim()) model.base_url = f.base_url.trim();
  const temp = num(f.temperature, 'Temperatura', false); if (temp !== undefined) model.temperature = temp;
  const mt = num(f.max_tokens, 'Máx. tokens', true); if (mt !== undefined) model.max_tokens = mt;
  if (f.provider === 'ollama') {
    model.think = f.think;
    const nc = num(f.num_ctx, 'Janela de contexto', true); if (nc !== undefined) model.num_ctx = nc;
  }
  if (f.api_key_secret.trim()) model.api_key_secret = f.api_key_secret.trim();
  return {
    name: f.name.trim(), system_prompt: f.system_prompt, model,
    memory: { type: 'window', size: num(f.memory_size, 'Memória', true) ?? 0 },
    max_steps: num(f.max_steps, 'Máx. passos', true) ?? 10,
    fallback_reply: f.fallback_reply.trim() ? f.fallback_reply : null,
    tool_ids: f.tool_ids,
  };
}

export function AgentPage({ id }: { id: string }) {
  const isNew = id === 'novo';
  const agent = useAsync(() => (isNew ? Promise.resolve(null) : api.agent(id)), [id]);
  const tools = useAsync(() => api.tools(), []);
  const secrets = useAsync(() => api.secrets(), []);
  const tenant = useAsync(() => api.tenant(), []);
  if (!isNew && agent.loading && !agent.data) return <Spinner />;
  if (agent.error) return <ErrorBox message={agent.error} onRetry={() => agent.reload()} />;
  const cap = tenant.data?.settings?.max_steps_cap;
  const a = agent.data;
  return (
    <>
      <PageHeader title={isNew ? 'Novo agente' : a?.name ?? 'Agente'} back={{ to: 'agentes', label: 'Agentes' }}>
        {a && <Badge kind={a.status === 'active' ? 'ok' : 'muted'}>{a.status === 'active' ? `Ativo · v${a.version}` : `Arquivado · v${a.version}`}</Badge>}
        {a && <Link to={`execucoes`} className="btn">Execuções</Link>}
      </PageHeader>
      <div className={isNew ? '' : 'split'}>
        <AgentForm
          key={a?.id ?? "new"}
          agent={a} allTools={tools.data ?? []} toolsError={tools.error} secretNames={(secrets.data ?? []).map((s) => s.name)}
          cap={cap} onSaved={() => agent.reload(true)}
        />
        {a && (
          <div>
            <Playground agent={a} />
          </div>
        )}
      </div>
    </>
  );
}

function AgentForm({ agent, allTools, toolsError, secretNames, cap, onSaved }: {
  agent: Agent | null; allTools: { id: string; name: string; type: string }[]; toolsError: string | null; secretNames: string[];
  cap?: number; onSaved: () => void;
}) {
  const [f, setF] = useState<FormState>(agent ? fromAgent(agent) : EMPTY);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => { setF((p) => ({ ...p, [k]: v })); setOk(false); };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null); setOk(false);
    try {
      const payload = toPayload(f);
      if (agent) { await api.updateAgent(agent.id, payload); setOk(true); onSaved(); }
      else { const created = await api.createAgent(payload); go(`agentes/${created.id}`); }
    } catch (err) { setError(errMsg(err)); } finally { setBusy(false); }
  };
  const archive = async () => {
    if (!agent || !confirmAction(`Arquivar o agente "${agent.name}"? Execuções e sessões antigas continuam consultáveis.`)) return;
    try { await api.archiveAgent(agent.id); onSaved(); } catch (err) { setError(errMsg(err)); }
  };
  const restore = async () => {
    if (!agent) return;
    try { await api.updateAgent(agent.id, { status: 'active' }); onSaved(); } catch (err) { setError(errMsg(err)); }
  };
  const toggleTool = (tid: string) => set('tool_ids', f.tool_ids.includes(tid) ? f.tool_ids.filter((x) => x !== tid) : [...f.tool_ids, tid]);

  // O nome da tool é o que o modelo vê (como no n8n): o prompt deve citá-lo exatamente.
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const lastCursor = useRef<number | null>(null);
  const mentions = useMemo(() => checkToolMentions(f.system_prompt, f.tool_ids, allTools), [f.system_prompt, f.tool_ids, allTools]);
  const insertToolName = (name: string) => {
    const el = promptRef.current;
    const at = lastCursor.current ?? f.system_prompt.length;
    const next = f.system_prompt.slice(0, at) + name + f.system_prompt.slice(at);
    set('system_prompt', next);
    lastCursor.current = at + name.length;
    requestAnimationFrame(() => { if (el) { el.focus(); el.setSelectionRange(at + name.length, at + name.length); } });
  };

  return (
    <form onSubmit={(e) => void submit(e)}>
      {error && <Notice kind="error">{error}</Notice>}
      {ok && <Notice kind="ok">Agente salvo. Cada edição gera uma nova versão.</Notice>}
      <Card title="Geral">
        <Field label="Nome" htmlFor="ag-name"><input id="ag-name" required maxLength={120} value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label="System prompt" htmlFor="ag-prompt" hint={<>Use <code>{'{{metadata.campo}}'}</code> para valores enviados em <code>metadata</code> no chat e <code>{'{{now}}'}</code> para a data/hora atual.</>}>
          <textarea id="ag-prompt" ref={promptRef} className="big" required value={f.system_prompt}
            onChange={(e) => { lastCursor.current = e.target.selectionStart; set('system_prompt', e.target.value); }}
            onSelect={(e) => { lastCursor.current = e.currentTarget.selectionStart; }} />
        </Field>
        <Field label="Resposta de contingência (fallback)" htmlFor="ag-fb" hint="Enviada ao usuário quando a execução falha. Opcional.">
          <textarea id="ag-fb" rows={2} maxLength={2000} value={f.fallback_reply} onChange={(e) => set('fallback_reply', e.target.value)} />
        </Field>
      </Card>
      <Card title="Modelo">
        <div className="row">
          <Field label="Provedor" htmlFor="ag-prov">
            <select id="ag-prov" value={f.provider} onChange={(e) => set('provider', e.target.value as Provider)}>
              {PROVIDERS.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </Field>
          <Field label="Modelo" htmlFor="ag-model"><input id="ag-model" required placeholder="ex.: qwen3:8b" value={f.model} onChange={(e) => set('model', e.target.value)} /></Field>
        </div>
        <Field label="URL base (opcional)" htmlFor="ag-url" hint="Necessária para openai_compatible; no Ollama, só se não for o servidor padrão.">
          <input id="ag-url" type="url" placeholder="http://localhost:11434" value={f.base_url} onChange={(e) => set('base_url', e.target.value)} />
        </Field>
        <div className="row">
          <Field label="Temperatura (0 a 2)" htmlFor="ag-temp"><input id="ag-temp" inputMode="decimal" value={f.temperature} onChange={(e) => set('temperature', e.target.value)} /></Field>
          <Field label="Máx. tokens de saída" htmlFor="ag-mt"><input id="ag-mt" inputMode="numeric" value={f.max_tokens} onChange={(e) => set('max_tokens', e.target.value)} /></Field>
        </div>
        {f.provider === 'ollama' && (
          <Field label="Janela de contexto (num_ctx)" htmlFor="ag-nc" hint="Só Ollama. Sem valor, o Ollama usa o padrão dele (2048 a 4096) e corta prompts longos. Use 8192 para a Sofia.">
            <input id="ag-nc" inputMode="numeric" placeholder="8192" value={f.num_ctx} onChange={(e) => set('num_ctx', e.target.value)} />
          </Field>
        )}
        {f.provider === 'ollama' && (
          <Field label="Raciocínio (think)" hint="Só Ollama. Desligado é bem mais rápido em CPU (cerca de 15x).">
            <label className="check"><input type="checkbox" checked={f.think} onChange={(e) => set('think', e.target.checked)} /> Ativar raciocínio</label>
          </Field>
        )}
        <Field label="Segredo com a API key (opcional)" htmlFor="ag-secret" hint="Cole aqui só o NOME do segredo (ex.: openai), cadastrado antes em Configurações. Nunca cole a chave neste campo.">
          <input id="ag-secret" list="secret-names" value={f.api_key_secret} onChange={(e) => set('api_key_secret', e.target.value)} />
          <datalist id="secret-names">{secretNames.map((n) => <option key={n} value={n} />)}</datalist>
        </Field>
      </Card>
      <Card title="Memória e limites">
        <div className="row">
          <Field label="Memória: mensagens na janela" htmlFor="ag-mem" hint="0 desliga a memória."><input id="ag-mem" inputMode="numeric" required value={f.memory_size} onChange={(e) => set('memory_size', e.target.value)} /></Field>
          <Field label="Máx. de passos" htmlFor="ag-steps" hint={cap ? `De 1 a 50. Limite do seu tenant: ${cap}.` : 'De 1 a 50.'}>
            <input id="ag-steps" inputMode="numeric" required value={f.max_steps} onChange={(e) => set('max_steps', e.target.value)} />
          </Field>
        </div>
      </Card>
      <Card title="Tools">
        {toolsError && <Notice kind="error">{toolsError}</Notice>}
        <p className="hint">O nome da tool é o que o modelo vê. Cite-o no prompt exatamente assim, por exemplo: <em>chame <code>consultar_base</code> antes de ensinar um item</em>. Use <strong>Inserir no prompt</strong> para colocar o nome onde está o cursor.</p>
        {mentions.citedNotLinked.length > 0 && (
          <Notice kind="warn">O prompt cita {mentions.citedNotLinked.map((t, i) => <span key={t.id}>{i > 0 && ', '}<code>{t.name}</code></span>)}, mas {mentions.citedNotLinked.length > 1 ? 'essas tools não estão ligadas' : 'essa tool não está ligada'} ao agente: o modelo não {mentions.citedNotLinked.length > 1 ? 'as' : 'a'} recebe.</Notice>
        )}
        {mentions.linkedNotCited.length > 0 && (
          <Notice kind="info">Ligada{mentions.linkedNotCited.length > 1 ? 's' : ''} mas não citada{mentions.linkedNotCited.length > 1 ? 's' : ''} no prompt: {mentions.linkedNotCited.map((t, i) => <span key={t.id}>{i > 0 && ', '}<code>{t.name}</code></span>)}. Modelos pequenos raramente usam uma tool que o prompt não cita pelo nome.</Notice>
        )}
        {allTools.length === 0 ? <Empty>Nenhuma tool cadastrada. <Link to="tools/novo">Criar tool</Link></Empty> : (
          <div className="checklist" role="group" aria-label="Tools do agente">
            {allTools.map((t) => (
              <label key={t.id} className="check">
                <input type="checkbox" checked={f.tool_ids.includes(t.id)} onChange={() => toggleTool(t.id)} />
                <span><span className="mono">{t.name}</span> <Badge kind="muted">{t.type}</Badge></span>
                {f.tool_ids.includes(t.id) && (t.type === 'mcp'
                  ? <span className="hint">nomes vêm do servidor MCP ({t.name}__&lt;tool&gt; com prefixo)</span>
                  : <button type="button" className="btn small" onClick={(e) => { e.preventDefault(); insertToolName(t.name); }}>Inserir no prompt</button>)}
              </label>
            ))}
          </div>
        )}
      </Card>
      <div className="actions" style={{ marginBottom: '1.5rem' }}>
        <button className="btn primary" disabled={busy}>{busy ? 'Salvando…' : agent ? 'Salvar alterações' : 'Criar agente'}</button>
        {agent && agent.status === 'active' && <button type="button" className="btn danger" onClick={() => void archive()}>Arquivar</button>}
        {agent && agent.status === 'archived' && <button type="button" className="btn" onClick={() => void restore()}>Restaurar</button>}
      </div>
    </form>
  );
}
