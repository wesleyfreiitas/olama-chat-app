import { useMemo, useState } from 'react';
import { api } from '../api';
import type { Stats } from '../types';
import { Card, Empty, ErrorBox, fmtMs, fmtNum, fmtUsd, Link, PageHeader, Spinner, useAsync } from '../ui';

const PERIODS = [
  { value: '24h', label: 'Últimas 24 horas', ms: 86_400_000 },
  { value: '7d', label: 'Últimos 7 dias', ms: 7 * 86_400_000 },
  { value: '30d', label: 'Últimos 30 dias', ms: 30 * 86_400_000 },
];

const dayKey = (d: Date): string => d.toISOString().slice(0, 10);

function DayChart({ stats }: { stats: Stats }) {
  const days = useMemo(() => {
    const map = new Map(stats.per_day.map((d) => [d.day, d]));
    const keys = new Set(map.keys());
    const end = new Date(stats.range.to);
    for (let t = new Date(stats.range.from); t <= end; t = new Date(t.getTime() + 86_400_000)) keys.add(dayKey(t));
    return [...keys].sort().map((k) => map.get(k) ?? { day: k, runs: 0, errors: 0, tokens: 0, cost_usd: 0 });
  }, [stats]);
  const W = 720, H = 220, L = 36, B = 28, T = 10;
  const max = Math.max(1, ...days.map((d) => d.runs));
  const slot = (W - L) / days.length;
  const bw = Math.max(2, Math.min(36, slot * 0.7));
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const step = Math.ceil(days.length / 8);
  return (
    <>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Execuções e erros por dia">
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={L} x2={W} y1={y(max * f)} y2={y(max * f)} stroke="var(--border)" />
            <text x={L - 4} y={y(max * f) + 4} textAnchor="end">{Math.round(max * f)}</text>
          </g>
        ))}
        {days.map((d, i) => {
          const x = L + i * slot + (slot - bw) / 2;
          return (
            <g key={d.day}>
              <title>{`${d.day}: ${d.runs} execuções, ${d.errors} erros`}</title>
              <rect x={x} y={y(d.runs)} width={bw} height={H - B - y(d.runs)} fill="var(--primary)" rx="2" />
              {d.errors > 0 && <rect x={x} y={y(d.errors)} width={bw} height={H - B - y(d.errors)} fill="var(--err)" rx="2" />}
              {i % step === 0 && <text x={x + bw / 2} y={H - 10} textAnchor="middle">{d.day.slice(5).split('-').reverse().join('/')}</text>}
            </g>
          );
        })}
      </svg>
      <div className="legend"><span><i style={{ background: 'var(--primary)' }} />Execuções</span><span><i style={{ background: 'var(--err)' }} />Erros</span></div>
    </>
  );
}

export function Dashboard() {
  const [period, setPeriod] = useState('7d');
  const [agentId, setAgentId] = useState('');
  const agents = useAsync(() => api.agents(true), []);
  const stats = useAsync(() => {
    const to = new Date();
    const from = new Date(to.getTime() - (PERIODS.find((p) => p.value === period)?.ms ?? 0));
    return api.stats({ from: from.toISOString(), to: to.toISOString(), agent_id: agentId || undefined });
  }, [period, agentId]);
  const s = stats.data;
  return (
    <>
      <PageHeader title="Painel">
        <label className="sr-only" htmlFor="period" style={{ position: 'absolute', left: -9999 }}>Período</label>
        <select id="period" value={period} onChange={(e) => setPeriod(e.target.value)} style={{ width: 'auto' }}>
          {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </select>
        <label htmlFor="dash-agent" style={{ position: 'absolute', left: -9999 }}>Agente</label>
        <select id="dash-agent" value={agentId} onChange={(e) => setAgentId(e.target.value)} style={{ width: 'auto' }}>
          <option value="">Todos os agentes</option>
          {(agents.data ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <button className="btn" onClick={() => stats.reload()}>Atualizar</button>
      </PageHeader>
      {stats.error && <ErrorBox message={stats.error} onRetry={() => stats.reload()} />}
      {stats.loading && !s && <Spinner />}
      {s && (
        <>
          <div className="grid cols-4" style={{ marginBottom: '1rem' }}>
            <div className="card stat"><div className="label">Execuções</div><div className="value">{fmtNum(s.totals.runs)}</div></div>
            <div className="card stat"><div className="label">Taxa de erro</div><div className="value">{(s.totals.error_rate * 100).toFixed(1).replace('.', ',')}%</div><div className="sub">{fmtNum(s.totals.errors)} com erro</div></div>
            <div className="card stat"><div className="label">Tokens</div><div className="value">{fmtNum(s.totals.tokens_in + s.totals.tokens_out)}</div><div className="sub">{fmtNum(s.totals.tokens_in)} entrada · {fmtNum(s.totals.tokens_out)} saída</div></div>
            <div className="card stat"><div className="label">Custo</div><div className="value">{fmtUsd(s.totals.cost_usd)}</div></div>
            <div className="card stat"><div className="label">Latência p95</div><div className="value">{fmtMs(s.totals.p95_latency_ms)}</div></div>
          </div>
          <Card title="Execuções por dia">
            {s.totals.runs === 0 ? <Empty>Nenhuma execução no período.</Empty> : <DayChart stats={s} />}
          </Card>
          <div className="grid cols-2">
            <Card title="Por agente">
              {s.per_agent.length === 0 ? <Empty>Sem dados.</Empty> : (
                <div className="table-wrap"><table>
                  <thead><tr><th>Agente</th><th className="num">Exec.</th><th className="num">Erros</th><th className="num">Tokens</th><th className="num">Custo</th></tr></thead>
                  <tbody>{s.per_agent.map((a) => (
                    <tr key={a.agent_id}><td><Link to={`agentes/${a.agent_id}`}>{a.name}</Link></td><td className="num">{fmtNum(a.runs)}</td><td className="num">{fmtNum(a.errors)}</td><td className="num">{fmtNum(a.tokens)}</td><td className="num">{fmtUsd(a.cost_usd)}</td></tr>
                  ))}</tbody>
                </table></div>
              )}
            </Card>
            <Card title="Tools mais chamadas">
              {s.top_tools.length === 0 ? <Empty>Nenhuma tool chamada no período.</Empty> : (
                <div className="table-wrap"><table>
                  <thead><tr><th>Tool</th><th className="num">Chamadas</th><th className="num">Erros</th><th className="num">Latência média</th></tr></thead>
                  <tbody>{s.top_tools.map((t) => (
                    <tr key={t.name}><td className="mono">{t.name}</td><td className="num">{fmtNum(t.calls)}</td><td className="num">{fmtNum(t.errors)}</td><td className="num">{fmtMs(t.avg_ms)}</td></tr>
                  ))}</tbody>
                </table></div>
              )}
            </Card>
          </div>
        </>
      )}
    </>
  );
}
