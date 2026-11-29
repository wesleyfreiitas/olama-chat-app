import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { TOOL_TYPES, type Tool, type ToolType } from '../types';
import {
  Badge, Card, confirmAction, Empty, ErrorBox, errMsg, Field, fmtMs, go, KeyValueEditor, Link, Notice, PageHeader,
  parseJsonObject, pretty, Spinner, useAsync,
} from '../ui';

const typeLabel = (t: ToolType) => TOOL_TYPES.find((x) => x.value === t)?.label ?? t;

export function ToolsList() {
  const { data, error, loading, reload } = useAsync(() => api.tools(), []);
  const [msg, setMsg] = useState<string | null>(null);
  const del = async (t: Tool) => {
    if (!confirmAction(`Excluir a tool "${t.name}"? Ela será removida dos agentes que a usam.`)) return;
    try { await api.deleteTool(t.id); reload(true); } catch (e) { setMsg(errMsg(e)); }
  };
  return (
    <>
      <PageHeader title="Tools"><Link to="tools/novo" className="btn primary">Nova tool</Link></PageHeader>
      {msg && <Notice kind="error">{msg}</Notice>}
      {error && <ErrorBox message={error} onRetry={() => reload()} />}
      {loading && !data && <Spinner />}
      {data && data.length === 0 && <Empty>Nenhuma tool cadastrada.</Empty>}
      {data && data.length > 0 && (
        <Card><div className="table-wrap"><table>
          <thead><tr><th>Nome</th><th>Tipo</th><th>Descrição</th><th /></tr></thead>
          <tbody>{data.map((t) => (
            <tr key={t.id}>
              <td><Link to={`tools/${t.id}`} className="mono">{t.name}</Link></td>
              <td><Badge kind="info">{typeLabel(t.type)}</Badge></td>
              <td>{t.description.length > 120 ? `${t.description.slice(0, 120)}…` : t.description}</td>
              <td className="right"><button className="btn small danger" onClick={() => void del(t)}>Excluir</button></td>
            </tr>
          ))}</tbody>
        </table></div></Card>
      )}
    </>
  );
}

// ---------- Config por tipo ----------
interface Cfg {
  kb_id: string; top_k: string; min_score: string;
  method: string; url: string; headers: [string, string][]; body_template: string; allowed_hosts: string; timeout_ms: string;
  agent_id: string; share_session: boolean;
  mcp_url: string; auth_secret: string; allow_tools: string; prefix: boolean;
  builtin: string;
}
const EMPTY_CFG: Cfg = {
  kb_id: '', top_k: '5', min_score: '0', method: 'GET', url: '', headers: [], body_template: '', allowed_hosts: '', timeout_ms: '',
  agent_id: '', share_session: false, mcp_url: '', auth_secret: '', allow_tools: '', prefix: true, builtin: 'current_datetime',
};
const lines = (s: string) => s.split('\n').map((x) => x.trim()).filter(Boolean);

function cfgFromTool(t: Tool): Cfg {
  const c = t.config as Record<string, unknown>;
  const s = (v: unknown) => (v === undefined || v === null ? '' : String(v));
  const hdrs = (v: unknown): [string, string][] => Object.entries((v as Record<string, string>) ?? {});
  const base = { ...EMPTY_CFG };
  switch (t.type) {
    case 'knowledge_base': return { ...base, kb_id: s(c.kb_id), top_k: s(c.top_k ?? 5), min_score: s(c.min_score ?? 0) };
    case 'http': return { ...base, method: s(c.method ?? 'GET'), url: s(c.url), headers: hdrs(c.headers), body_template: s(c.body_template), allowed_hosts: ((c.allowed_hosts as string[]) ?? []).join('\n'), timeout_ms: s(c.timeout_ms) };
    case 'agent': return { ...base, agent_id: s(c.agent_id), share_session: c.share_session === true };
    case 'mcp': {
      const auth = c.auth as { secret?: string } | undefined;
      return { ...base, mcp_url: s(c.url), auth_secret: auth?.secret ?? '', headers: hdrs(c.headers), allow_tools: ((c.allow_tools as string[]) ?? []).join('\n'), prefix: c.prefix !== false };
    }
    case 'builtin': return { ...base, builtin: s(c.name || 'current_datetime') };
  }
}

function cfgToConfig(type: ToolType, f: Cfg): Record<string, unknown> {
  const num = (s: string, label: string, int = false) => {
    const n = Number(s.replace(',', '.'));
    if (!s.trim() || !Number.isFinite(n) || (int && !Number.isInteger(n))) throw new Error(`${label}: número inválido`);
    return n;
  };
  const hdrs = () => Object.fromEntries(f.headers.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v]));
  switch (type) {
    case 'knowledge_base':
      if (!f.kb_id) throw new Error('Selecione a base de conhecimento');
      return { kb_id: f.kb_id, top_k: num(f.top_k, 'top_k', true), min_score: num(f.min_score, 'min_score') };
    case 'http': {
      const hosts = lines(f.allowed_hosts);
      if (!hosts.length) throw new Error('Informe ao menos um host em allowed_hosts');
      return {
        method: f.method, url: f.url.trim(), headers: hdrs(), allowed_hosts: hosts,
        ...(f.body_template.trim() ? { body_template: f.body_template } : {}),
        ...(f.timeout_ms.trim() ? { timeout_ms: num(f.timeout_ms, 'timeout_ms', true) } : {}),
      };
    }
    case 'agent':
      if (!f.agent_id) throw new Error('Selecione o agente');
      return { agent_id: f.agent_id, share_session: f.share_session };
    case 'mcp': {
      const allow = lines(f.allow_tools);
      return {
        url: f.mcp_url.trim(), headers: hdrs(), prefix: f.prefix,
        ...(f.auth_secret ? { auth: { type: 'bearer', secret: f.auth_secret } } : {}),
        ...(allow.length ? { allow_tools: allow } : {}),
      };
    }
    case 'builtin': return { name: f.builtin };
  }
}

function ConfigForm({ type, f, set, kbs, agents, secrets }: {
  type: ToolType; f: Cfg; set: <K extends keyof Cfg>(k: K, v: Cfg[K]) => void;
  kbs: { id: string; name: string }[]; agents: { id: string; name: string }[]; secrets: string[];
}) {
  switch (type) {
    case 'knowledge_base': return (
      <>
        <Field label="Base de conhecimento" htmlFor="c-kb">
          <select id="c-kb" required value={f.kb_id} onChange={(e) => set('kb_id', e.target.value)}>
            <option value="">Selecione…</option>{kbs.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
          </select>
        </Field>
        <div className="row">
          <Field label="top_k (1 a 20)" htmlFor="c-topk"><input id="c-topk" inputMode="numeric" value={f.top_k} onChange={(e) => set('top_k', e.target.value)} /></Field>
          <Field label="min_score (0 a 1)" htmlFor="c-min"><input id="c-min" inputMode="decimal" value={f.min_score} onChange={(e) => set('min_score', e.target.value)} /></Field>
        </div>
      </>
    );
    case 'http': return (
      <>
        <div className="row">
          <Field label="Método" htmlFor="c-method">
            <select id="c-method" value={f.method} onChange={(e) => set('method', e.target.value)}>
              {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => <option key={m}>{m}</option>)}
            </select>
          </Field>
          <Field label="Timeout (ms, opcional)" htmlFor="c-to"><input id="c-to" inputMode="numeric" placeholder="até 120000" value={f.timeout_ms} onChange={(e) => set('timeout_ms', e.target.value)} /></Field>
        </div>
        <Field label="URL" htmlFor="c-url" hint={<>Aceita templates: <code>{'{{args.campo}}'}</code> (argumento escolhido pelo modelo), <code>{'{{metadata.campo}}'}</code> (metadata do chat) e <code>{'{{secret:NOME}}'}</code> (segredo do tenant).</>}>
          <input id="c-url" required placeholder="https://api.exemplo.com/pedidos/{{args.id}}" value={f.url} onChange={(e) => set('url', e.target.value)} />
        </Field>
        <div className="field"><span className="field-label">Headers</span>
          <KeyValueEditor value={f.headers} onChange={(v) => set('headers', v)} />
          <div className="hint">Ex.: Authorization = Bearer {'{{secret:MEU_TOKEN}}'}</div>
        </div>
        <Field label="Body template (opcional)" htmlFor="c-body" hint={<>Mesmos templates da URL, ex.: <code>{'{"cliente": "{{metadata.cliente_id}}", "q": "{{args.q}}"}'}</code></>}>
          <textarea id="c-body" rows={4} value={f.body_template} onChange={(e) => set('body_template', e.target.value)} />
        </Field>
        <Field label="Hosts permitidos (um por linha)" htmlFor="c-hosts" hint="Obrigatório: a requisição só é feita para estes hosts.">
          <textarea id="c-hosts" rows={3} placeholder="api.exemplo.com" value={f.allowed_hosts} onChange={(e) => set('allowed_hosts', e.target.value)} />
        </Field>
      </>
    );
    case 'agent': return (
      <>
        <Field label="Agente" htmlFor="c-agent">
          <select id="c-agent" required value={f.agent_id} onChange={(e) => set('agent_id', e.target.value)}>
            <option value="">Selecione…</option>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </Field>
        <label className="check"><input type="checkbox" checked={f.share_session} onChange={(e) => set('share_session', e.target.checked)} /> Compartilhar a sessão (memória) com o sub-agente</label>
      </>
    );
    case 'mcp': return (
      <>
        <Field label="URL do servidor MCP" htmlFor="c-murl"><input id="c-murl" type="url" required value={f.mcp_url} onChange={(e) => set('mcp_url', e.target.value)} /></Field>
        <Field label="Autenticação bearer (segredo)" htmlFor="c-auth" hint="Opcional. O valor do segredo é enviado como Authorization: Bearer.">
          <select id="c-auth" value={f.auth_secret} onChange={(e) => set('auth_secret', e.target.value)}>
            <option value="">Sem autenticação</option>{secrets.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </Field>
        <div className="field"><span className="field-label">Headers extras</span><KeyValueEditor value={f.headers} onChange={(v) => set('headers', v)} /></div>
        <Field label="Tools permitidas (uma por linha, opcional)" htmlFor="c-allow" hint="Vazio expõe todas as tools do servidor.">
          <textarea id="c-allow" rows={3} value={f.allow_tools} onChange={(e) => set('allow_tools', e.target.value)} />
        </Field>
        <label className="check"><input type="checkbox" checked={f.prefix} onChange={(e) => set('prefix', e.target.checked)} /> Prefixar o nome das tools com o nome desta tool</label>
      </>
    );
    case 'builtin': return (
      <Field label="Tool nativa" htmlFor="c-builtin">
        <select id="c-builtin" value={f.builtin} onChange={(e) => set('builtin', e.target.value)}>
          <option value="current_datetime">current_datetime</option>
          <option value="transfer_to_human">transfer_to_human</option>
          <option value="end_conversation">end_conversation</option>
        </select>
      </Field>
    );
  }
}

export function ToolPage({ id }: { id: string }) {
  const isNew = id === 'novo';
  const tool = useAsync(() => (isNew ? Promise.resolve(null) : api.tool(id)), [id]);
  const kbs = useAsync(() => api.kbs(), []);
  const agents = useAsync(() => api.agents(), []);
  const secrets = useAsync(() => api.secrets(), []);
  if (!isNew && tool.loading && !tool.data) return <Spinner />;
  if (tool.error) return <ErrorBox message={tool.error} onRetry={() => tool.reload()} />;
  const t = tool.data;
  return (
    <>
      <PageHeader title={isNew ? 'Nova tool' : t?.name ?? 'Tool'} back={{ to: 'tools', label: 'Tools' }} />
      <div className={isNew ? '' : 'split'}>
        <ToolForm key={t?.id ?? 'new'} tool={t} kbs={kbs.data ?? []} agents={agents.data ?? []} secrets={(secrets.data ?? []).map((s) => s.name)} onSaved={() => tool.reload(true)} />
        {t && <TestPanel tool={t} />}
      </div>
    </>
  );
}

function ToolForm({ tool, kbs, agents, secrets, onSaved }: {
  tool: Tool | null; kbs: { id: string; name: string }[]; agents: { id: string; name: string }[]; secrets: string[]; onSaved: () => void;
}) {
  const [type, setType] = useState<ToolType>(tool?.type ?? 'http');
  const [name, setName] = useState(tool?.name ?? '');
  const [description, setDescription] = useState(tool?.description ?? '');
  const [schemaText, setSchemaText] = useState(tool?.input_schema ? pretty(tool.input_schema) : '');
  const [cfg, setCfg] = useState<Cfg>(tool ? cfgFromTool(tool) : EMPTY_CFG);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const set = <K extends keyof Cfg>(k: K, v: Cfg[K]) => { setCfg((p) => ({ ...p, [k]: v })); setOk(false); };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null); setOk(false); setWarnings([]);
    try {
      const input_schema = parseJsonObject(schemaText, 'input_schema') ?? null;
      const body = { type, name: name.trim(), description, input_schema, config: cfgToConfig(type, cfg) };
      if (tool) { const saved = await api.updateTool(tool.id, body); setWarnings((saved.warnings ?? []).map((w) => w.message)); setOk(true); onSaved(); }
      else { const c = await api.createTool(body); go(`tools/${c.id}`); }
    } catch (err) { setError(errMsg(err)); } finally { setBusy(false); }
  };
  const del = async () => {
    if (!tool || !confirmAction(`Excluir a tool "${tool.name}"?`)) return;
    try { await api.deleteTool(tool.id); go('tools'); } catch (err) { setError(errMsg(err)); }
  };

  return (
    <form onSubmit={(e) => void submit(e)}>
      {error && <Notice kind="error">{error}</Notice>}
      {ok && <Notice kind="ok">Tool salva.</Notice>}
      {warnings.length > 0 && (
        <Notice kind="warn">O nome da tool é o que o modelo vê, e estes prompts ainda citam o nome antigo. Atualize-os: {warnings.join('; ')}.</Notice>
      )}
      <Card title="Geral">
        <Field label="Tipo" htmlFor="t-type">
          <select id="t-type" value={type} onChange={(e) => { setType(e.target.value as ToolType); setOk(false); }}>
            {TOOL_TYPES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
          </select>
        </Field>
        <Field label="Nome (snake_case)" htmlFor="t-name" hint="Letras minúsculas, números e _, começando por letra. É o nome que o modelo enxerga.">
          <input id="t-name" required pattern="[a-z][a-z0-9_]{0,62}" value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Descrição" htmlFor="t-desc" hint="É isto que faz o modelo decidir quando usar a tool: explique o que ela faz e quando chamá-la.">
          <textarea id="t-desc" rows={3} required maxLength={2000} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="input_schema (JSON Schema, opcional)" htmlFor="t-schema" hint="Descreve os argumentos que o modelo deve enviar.">
          <textarea id="t-schema" rows={6} placeholder={'{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]}'} value={schemaText} onChange={(e) => setSchemaText(e.target.value)} />
        </Field>
      </Card>
      <Card title={`Configuração: ${typeLabel(type)}`}>
        <ConfigForm type={type} f={cfg} set={set} kbs={kbs} agents={agents} secrets={secrets} />
      </Card>
      <div className="actions" style={{ marginBottom: '1.5rem' }}>
        <button className="btn primary" disabled={busy}>{busy ? 'Salvando…' : tool ? 'Salvar alterações' : 'Criar tool'}</button>
        {tool && <button type="button" className="btn danger" onClick={() => void del()}>Excluir</button>}
      </div>
    </form>
  );
}

function TestPanel({ tool }: { tool: Tool }) {
  const [args, setArgs] = useState('{}');
  const [toolName, setToolName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ output: unknown; latency_ms: number } | null>(null);
  const run = async () => {
    setBusy(true); setError(null); setResult(null);
    try {
      const a = parseJsonObject(args, 'Argumentos') ?? {};
      setResult(await api.testTool(tool.id, { args: a, ...(toolName.trim() ? { tool_name: toolName.trim() } : {}) }));
    } catch (e) { setError(errMsg(e)); } finally { setBusy(false); }
  };
  return (
    <Card title="Testar">
      <p className="muted" style={{ marginTop: 0 }}>Executa a versão salva da tool, sem modelo.</p>
      <Field label="Argumentos (JSON)" htmlFor="test-args"><textarea id="test-args" rows={6} value={args} onChange={(e) => setArgs(e.target.value)} /></Field>
      {tool.type === 'mcp' && (
        <Field label="tool_name (tool do servidor MCP)" htmlFor="test-tn" hint="Se vazio, usa a primeira tool disponível. Com prefixo, use o nome completo.">
          <input id="test-tn" value={toolName} onChange={(e) => setToolName(e.target.value)} />
        </Field>
      )}
      <button className="btn primary" disabled={busy} onClick={() => void run()}>{busy ? 'Executando…' : 'Executar teste'}</button>
      <div style={{ marginTop: '1rem' }}>
        {error && <Notice kind="error">{error}</Notice>}
        {result && (
          <>
            <p><Badge kind="ok">Sucesso</Badge> <span className="muted">latência {fmtMs(result.latency_ms)}</span></p>
            <pre>{pretty(result.output)}</pre>
          </>
        )}
      </div>
    </Card>
  );
}
