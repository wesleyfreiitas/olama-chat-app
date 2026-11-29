import { useState, type FormEvent } from 'react';
import { api, setKey } from '../api';
import type { ModelPrice } from '../types';
import { Card, confirmAction, CopyButton, Empty, ErrorBox, errMsg, Field, fmtDate, fmtNum, Notice, PageHeader, Spinner, useAsync } from '../ui';

function Secrets() {
  const { data, error, loading, reload } = useAsync(() => api.secrets(), []);
  const [name, setName] = useState('');
  const [value, setValue] = useState('');
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    try { await api.putSecret(name.trim(), value); setMsg({ kind: 'ok', text: `Segredo "${name.trim()}" salvo.` }); setName(''); setValue(''); reload(true); }
    catch (err) { setMsg({ kind: 'error', text: errMsg(err) }); }
  };
  const del = async (n: string) => {
    if (!confirmAction(`Excluir o segredo "${n}"? Tools e agentes que o usam deixarão de funcionar.`)) return;
    try { await api.deleteSecret(n); reload(true); } catch (err) { setMsg({ kind: 'error', text: errMsg(err) }); }
  };
  return (
    <Card title="Segredos">
      <p className="muted" style={{ marginTop: 0 }}>Use em tools HTTP com <code>{'{{secret:NOME}}'}</code>. O valor nunca é exibido de volta; para alterar, salve de novo com o mesmo nome.</p>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <form className="row" onSubmit={(e) => void save(e)} style={{ alignItems: 'flex-end' }}>
        <Field label="Nome" htmlFor="sec-name" hint="Letras, números, _ . - (até 80)"><input id="sec-name" required pattern="[A-Za-z0-9_.\-]{1,80}" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Valor" htmlFor="sec-val"><input id="sec-val" type="password" autoComplete="new-password" required value={value} onChange={(e) => setValue(e.target.value)} /></Field>
        <div className="field"><button className="btn primary">Salvar segredo</button></div>
      </form>
      {error && <ErrorBox message={error} onRetry={() => reload()} />}
      {loading && !data && <Spinner />}
      {data && data.length === 0 && <Empty>Nenhum segredo cadastrado.</Empty>}
      {data && data.length > 0 && (
        <div className="table-wrap"><table>
          <thead><tr><th>Nome</th><th>Criado em</th><th /></tr></thead>
          <tbody>{data.map((s) => (
            <tr key={s.name}><td className="mono">{s.name}</td><td>{fmtDate(s.created_at)}</td><td className="right"><button className="btn small danger" onClick={() => void del(s.name)}>Excluir</button></td></tr>
          ))}</tbody>
        </table></div>
      )}
    </Card>
  );
}

function Prices() {
  const { data, error, loading, reload } = useAsync(() => api.prices(), []);
  const [p, setP] = useState({ provider: '', model: '', input: '', output: '' });
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const i = Number(p.input.replace(',', '.')), o = Number(p.output.replace(',', '.'));
    if (!Number.isFinite(i) || !Number.isFinite(o) || i < 0 || o < 0 || !p.input.trim() || !p.output.trim()) { setMsg({ kind: 'error', text: 'Preços devem ser números maiores ou iguais a zero.' }); return; }
    try {
      await api.putPrice({ provider: p.provider.trim(), model: p.model.trim(), input_per_mtok: i, output_per_mtok: o });
      setMsg({ kind: 'ok', text: 'Preço salvo.' }); setP({ provider: '', model: '', input: '', output: '' }); reload(true);
    } catch (err) { setMsg({ kind: 'error', text: errMsg(err) }); }
  };
  const edit = (m: ModelPrice) => setP({ provider: m.provider, model: m.model, input: String(m.input_per_mtok), output: String(m.output_per_mtok) });
  return (
    <Card title="Preços de modelos">
      <p className="muted" style={{ marginTop: 0 }}>US$ por milhão de tokens. Usado para calcular o custo das execuções (modelos sem preço ficam sem custo).</p>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      <form className="row" onSubmit={(e) => void save(e)} style={{ alignItems: 'flex-end' }}>
        <Field label="Provedor" htmlFor="pr-prov"><input id="pr-prov" required list="providers" value={p.provider} onChange={(e) => setP({ ...p, provider: e.target.value })} />
          <datalist id="providers">{['ollama', 'openai', 'anthropic', 'google', 'openai_compatible'].map((x) => <option key={x} value={x} />)}</datalist></Field>
        <Field label="Modelo" htmlFor="pr-model"><input id="pr-model" required value={p.model} onChange={(e) => setP({ ...p, model: e.target.value })} /></Field>
        <Field label="Entrada (US$/Mtok)" htmlFor="pr-in"><input id="pr-in" inputMode="decimal" required value={p.input} onChange={(e) => setP({ ...p, input: e.target.value })} /></Field>
        <Field label="Saída (US$/Mtok)" htmlFor="pr-out"><input id="pr-out" inputMode="decimal" required value={p.output} onChange={(e) => setP({ ...p, output: e.target.value })} /></Field>
        <div className="field"><button className="btn primary">Salvar preço</button></div>
      </form>
      {error && <ErrorBox message={error} onRetry={() => reload()} />}
      {loading && !data && <Spinner />}
      {data && data.length === 0 && <Empty>Nenhum preço cadastrado.</Empty>}
      {data && data.length > 0 && (
        <div className="table-wrap"><table>
          <thead><tr><th>Provedor</th><th>Modelo</th><th className="num">Entrada</th><th className="num">Saída</th><th /></tr></thead>
          <tbody>{data.map((m) => (
            <tr key={`${m.provider}/${m.model}`}><td>{m.provider}</td><td className="mono">{m.model}</td><td className="num">{m.input_per_mtok}</td><td className="num">{m.output_per_mtok}</td>
              <td className="right"><button className="btn small" onClick={() => edit(m)}>Editar</button></td></tr>
          ))}</tbody>
        </table></div>
      )}
    </Card>
  );
}

function TenantCard() {
  const { data, error, loading, reload } = useAsync(() => api.tenant(), []);
  const [msg, setMsg] = useState<string | null>(null);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [rotating, setRotating] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [busy, setBusy] = useState(false);
  const toggle = async (v: boolean) => {
    try { await api.setMaskPii(v); setMsg(null); reload(true); } catch (e) { setMsg(errMsg(e)); }
  };
  const rotate = async () => {
    setBusy(true); setMsg(null);
    try {
      const r = await api.rotateKey();
      setKey(r.api_key); setNewKey(r.api_key); setRotating(false); setConfirmText('');
    } catch (e) { setMsg(errMsg(e)); } finally { setBusy(false); }
  };
  if (loading && !data) return <Spinner />;
  if (error && !data) return <ErrorBox message={error} onRetry={() => reload()} />;
  if (!data) return null;
  const s = data.settings ?? {};
  return (
    <>
      <Card title="Tenant">
        {msg && <Notice kind="error">{msg}</Notice>}
        <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '.4rem 1rem', margin: 0 }}>
          <dt className="muted">Nome</dt><dd style={{ margin: 0 }}>{data.name}</dd>
          <dt className="muted">ID</dt><dd style={{ margin: 0 }} className="mono">{data.id}</dd>
          <dt className="muted">Criado em</dt><dd style={{ margin: 0 }}>{fmtDate(data.created_at)}</dd>
          <dt className="muted">Requisições por minuto</dt><dd style={{ margin: 0 }}>{s.rpm ? fmtNum(s.rpm) : 'sem limite'}</dd>
          <dt className="muted">Tokens por dia</dt><dd style={{ margin: 0 }}>{s.tokens_per_day ? fmtNum(s.tokens_per_day) : 'sem limite'}</dd>
          <dt className="muted">Teto de max_steps</dt><dd style={{ margin: 0 }}>{s.max_steps_cap ? fmtNum(s.max_steps_cap) : 'sem limite'}</dd>
        </dl>
        <p className="hint">Os limites são definidos pelo operador e não podem ser alterados aqui.</p>
        <label className="check"><input type="checkbox" checked={s.mask_pii === true} onChange={(e) => void toggle(e.target.checked)} /> Mascarar dados pessoais (mask_pii) nos registros</label>
      </Card>
      <Card title="API key">
        {newKey ? (
          <>
            <Notice kind="warn">Esta é a sua nova chave. Ela não será exibida de novo e a chave anterior deixou de funcionar. Copie e guarde agora.</Notice>
            <div className="secret-box"><code>{newKey}</code><CopyButton text={newKey} /></div>
            <p className="hint">Este navegador já está usando a nova chave.</p>
            <button className="btn" onClick={() => setNewKey(null)}>Já guardei a chave</button>
          </>
        ) : rotating ? (
          <>
            <Notice kind="warn">A chave atual será invalidada imediatamente; integrações (n8n, Helena etc.) que a usam vão parar até serem atualizadas.</Notice>
            <Field label='Digite "ROTACIONAR" para confirmar' htmlFor="rot-confirm"><input id="rot-confirm" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} autoComplete="off" /></Field>
            <div className="actions">
              <button className="btn danger" disabled={busy || confirmText !== 'ROTACIONAR'} onClick={() => void rotate()}>{busy ? 'Rotacionando…' : 'Rotacionar chave'}</button>
              <button className="btn" onClick={() => { setRotating(false); setConfirmText(''); }}>Cancelar</button>
            </div>
          </>
        ) : (
          <button className="btn danger" onClick={() => setRotating(true)}>Rotacionar API key…</button>
        )}
      </Card>
    </>
  );
}

export function Settings() {
  return (
    <>
      <PageHeader title="Configurações" />
      <TenantCard />
      <Secrets />
      <Prices />
    </>
  );
}
