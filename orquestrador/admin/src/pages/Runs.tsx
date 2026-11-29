import { useEffect, useState } from 'react';
import { api } from '../api';
import type { Run, RunDetail, RunStatus, RunStep } from '../types';
import {
  Badge, Card, Empty, ErrorBox, errMsg, fmtDate, fmtMs, fmtNum, fmtUsd, Json, Link, oneLine, PageHeader, Spinner, useAsync,
} from '../ui';

const STATUS_BADGE: Record<RunStatus, { label: string; kind: 'ok' | 'error' | 'info' }> = {
  success: { label: 'Sucesso', kind: 'ok' }, error: { label: 'Erro', kind: 'error' }, running: { label: 'Executando', kind: 'info' },
};
const StatusBadge = ({ s }: { s: RunStatus }) => <Badge kind={STATUS_BADGE[s].kind}>{STATUS_BADGE[s].label}</Badge>;
const toIso = (local: string): string | undefined => (local ? new Date(local).toISOString() : undefined);

export function RunsList() {
  const agents = useAsync(() => api.agents(true), []);
  const [agentId, setAgentId] = useState('');
  const [status, setStatus] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [rows, setRows] = useState<Run[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async (before?: string) => {
    setLoading(true); setError(null);
    try {
      const r = await api.runs({ agent_id: agentId || undefined, status: status || undefined, from: toIso(from), to: toIso(to), before, limit: 50 });
      setRows((p) => (before ? [...p, ...r.runs] : r.runs));
      setNext(r.next_before);
    } catch (e) { setError(errMsg(e)); } finally { setLoading(false); }
  };
  useEffect(() => { void load(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agentId, status, from, to]);

  return (
    <>
      <PageHeader title="Execuções"><button className="btn" onClick={() => void load()}>Atualizar</button></PageHeader>
      <Card>
        <div className="row">
          <div className="field"><label htmlFor="f-agent">Agente</label>
            <select id="f-agent" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
              <option value="">Todos</option>{(agents.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select></div>
          <div className="field"><label htmlFor="f-status">Status</label>
            <select id="f-status" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">Todos</option><option value="success">Sucesso</option><option value="error">Erro</option><option value="running">Executando</option>
            </select></div>
          <div className="field"><label htmlFor="f-from">De</label><input id="f-from" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="field"><label htmlFor="f-to">Até</label><input id="f-to" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} /></div>
        </div>
      </Card>
      {error && <ErrorBox message={error} onRetry={() => void load()} />}
      {loading && rows.length === 0 && <Spinner />}
      {!loading && !error && rows.length === 0 && <Empty>Nenhuma execução encontrada.</Empty>}
      {rows.length > 0 && (
        <Card>
          <div className="table-wrap"><table>
            <thead><tr><th>Quando</th><th>Status</th><th>Agente</th><th className="num">Versão</th><th>Entrada</th><th className="num">Duração</th><th className="num">Tokens</th><th className="num">Custo</th></tr></thead>
            <tbody>{rows.map((r) => (
              <tr key={r.id} className="clickable">
                <td><Link to={`execucoes/${r.id}`}>{fmtDate(r.started_at)}</Link></td>
                <td><StatusBadge s={r.status} /></td>
                <td>{r.agent_name ?? r.agent_id}</td>
                <td className="num">v{r.agent_version}</td>
                <td>{oneLine(r.input, 70)}{r.parent_run_id && <> <Badge kind="muted">sub-agente</Badge></>}</td>
                <td className="num">{fmtMs(r.duration_ms)}</td>
                <td className="num">{fmtNum((r.tokens_in ?? 0) + (r.tokens_out ?? 0))}</td>
                <td className="num">{fmtUsd(r.cost_usd)}</td>
              </tr>
            ))}</tbody>
          </table></div>
          {next && <div style={{ marginTop: '.8rem', textAlign: 'center' }}><button className="btn" disabled={loading} onClick={() => void load(next)}>{loading ? 'Carregando…' : 'Carregar mais'}</button></div>}
        </Card>
      )}
    </>
  );
}

function Step({ s }: { s: RunStep }) {
  const tokens = (s.tokens_in ?? 0) + (s.tokens_out ?? 0);
  return (
    <li className={`step ${s.kind}${s.error ? ' err' : ''}`}>
      <div className="step-body">
        <div className="step-head">
          <strong>{s.idx + 1}.</strong>
          <Badge kind={s.kind === 'llm' ? 'info' : 'warn'}>{s.kind === 'llm' ? 'LLM' : 'Tool'}</Badge>
          {s.name && <span className="mono">{s.name}</span>}
          <span className="muted">{fmtMs(s.latency_ms)}</span>
          {tokens > 0 && <span className="muted">{fmtNum(s.tokens_in)} → {fmtNum(s.tokens_out)} tokens</span>}
          {s.error && <Badge kind="error">erro</Badge>}
        </div>
        {s.error && <div className="step-error">{s.error}</div>}
        <Json label="Entrada" value={s.input} />
        <Json label="Saída" value={s.output} />
      </div>
    </li>
  );
}

export function RunPage({ id }: { id: string }) {
  const { data: r, error, loading, reload } = useAsync(() => api.run(id), [id]);
  const running = r?.status === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => reload(true), 2000);
    return () => clearInterval(t);
  }, [running, reload]);
  const agent = useAsync(() => (r ? api.agent(r.agent_id) : Promise.resolve(null)), [r?.agent_id]);
  if (loading && !r) return <Spinner />;
  if (error && !r) return <ErrorBox message={error} onRetry={() => reload()} />;
  if (!r) return null;
  return <RunView r={r} agentName={agent.data?.name} />;
}

function RunView({ r, agentName }: { r: RunDetail; agentName?: string }) {
  return (
    <>
      <PageHeader title="Execução" back={{ to: 'execucoes', label: 'Execuções' }}><StatusBadge s={r.status} /></PageHeader>
      <Card>
        <div className="grid cols-4">
          <div><div className="muted">Agente</div><Link to={`agentes/${r.agent_id}`}>{agentName ?? r.agent_id}</Link> · v{r.agent_version}</div>
          <div><div className="muted">Início</div>{fmtDate(r.started_at)}</div>
          <div><div className="muted">Duração</div>{fmtMs(r.duration_ms)}</div>
          <div><div className="muted">Tokens</div>{fmtNum(r.tokens_in)} entrada · {fmtNum(r.tokens_out)} saída</div>
          <div><div className="muted">Custo</div>{fmtUsd(r.cost_usd)}</div>
          <div><div className="muted">Sessão</div><span className="mono">{r.session_id}</span></div>
          {r.parent_run_id && <div><div className="muted">Execução pai</div><Link to={`execucoes/${r.parent_run_id}`}>ver execução pai</Link></div>}
        </div>
        {r.error && <div className="alert error" style={{ marginTop: '1rem', marginBottom: 0 }}><span><strong>Erro:</strong> {r.error}</span></div>}
      </Card>
      <div className="grid cols-2">
        <Card title="Entrada"><pre>{typeof r.input === 'string' ? r.input : JSON.stringify(r.input, null, 2)}</pre></Card>
        <Card title="Saída">{r.output === null || r.output === undefined ? <span className="muted">Sem saída.</span> : <pre>{typeof r.output === 'string' ? r.output : JSON.stringify(r.output, null, 2)}</pre>}</Card>
      </div>
      <Card title="Linha do tempo">
        {r.steps.length === 0 ? <Empty>Nenhum passo registrado.</Empty> : <ol className="timeline">{r.steps.map((s) => <Step key={s.id} s={s} />)}</ol>}
      </Card>
      {r.child_run_ids.length > 0 && (
        <Card title="Execuções filhas (sub-agentes)">
          <ul>{r.child_run_ids.map((c) => <li key={c}><Link to={`execucoes/${c}`} className="mono">{c}</Link></li>)}</ul>
        </Card>
      )}
    </>
  );
}
