import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../api';
import type { DocStatus, KbDocument, SearchResult } from '../types';
import {
  Badge, Card, confirmAction, Empty, ErrorBox, errMsg, Field, fmtDate, fmtNum, go, Link, Notice, PageHeader, pretty, Spinner, useAsync,
} from '../ui';

export function KnowledgeList() {
  const { data, error, loading, reload } = useAsync(() => api.kbs(), []);
  const [name, setName] = useState('');
  const [model, setModel] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try { const kb = await api.createKb(name.trim(), model.trim() || undefined); go(`bases/${kb.id}`); }
    catch (err) { setMsg(errMsg(err)); } finally { setBusy(false); }
  };
  return (
    <>
      <PageHeader title="Bases de conhecimento" />
      <Card title="Nova base">
        {msg && <Notice kind="error">{msg}</Notice>}
        <form className="row" onSubmit={(e) => void create(e)} style={{ alignItems: 'flex-end' }}>
          <Field label="Nome" htmlFor="kb-name"><input id="kb-name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Modelo de embedding (opcional)" htmlFor="kb-model"><input id="kb-model" value={model} onChange={(e) => setModel(e.target.value)} /></Field>
          <div className="field"><button className="btn primary" disabled={busy || !name.trim()}>{busy ? 'Criando…' : 'Criar base'}</button></div>
        </form>
      </Card>
      {error && <ErrorBox message={error} onRetry={() => reload()} />}
      {loading && !data && <Spinner />}
      {data && data.length === 0 && <Empty>Nenhuma base criada.</Empty>}
      {data && data.length > 0 && (
        <Card><div className="table-wrap"><table>
          <thead><tr><th>Nome</th><th>Embedding</th><th className="num">Dimensões</th><th>Criada em</th></tr></thead>
          <tbody>{data.map((k) => (
            <tr key={k.id}><td><Link to={`bases/${k.id}`}>{k.name}</Link></td><td className="mono">{k.embedding_model}</td><td className="num">{k.dimensions}</td><td>{fmtDate(k.created_at)}</td></tr>
          ))}</tbody>
        </table></div></Card>
      )}
    </>
  );
}

const STATUS: Record<DocStatus, { label: string; kind: 'ok' | 'error' | 'warn' | 'info' }> = {
  pending: { label: 'Pendente', kind: 'warn' },
  processing: { label: 'Processando', kind: 'info' },
  ready: { label: 'Pronto', kind: 'ok' },
  error: { label: 'Erro', kind: 'error' },
};
const pending = (docs: KbDocument[]) => docs.some((d) => d.status === 'pending' || d.status === 'processing');

export function KnowledgeDetail({ id }: { id: string }) {
  const kb = useAsync(() => api.kb(id), [id]);
  const docs = kb.data?.documents;
  const shouldPoll = !!docs && pending(docs);
  const { reload } = kb;
  useEffect(() => {
    if (!shouldPoll) return;
    const t = setInterval(() => reload(true), 2000);
    return () => clearInterval(t);
  }, [shouldPoll, reload]);

  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [textName, setTextName] = useState('');
  const [text, setText] = useState('');

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 20 * 1024 * 1024) { setMsg({ kind: 'error', text: 'Arquivo acima de 20 MB.' }); return; }
    setBusy(true); setMsg(null);
    try { await api.uploadDoc(id, file); setMsg({ kind: 'ok', text: `"${file.name}" enviado; o processamento começou.` }); reload(true); }
    catch (e) { setMsg({ kind: 'error', text: errMsg(e) }); } finally { setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  };
  const addText = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg(null);
    try { await api.addTextDoc(id, textName.trim(), text); setTextName(''); setText(''); setMsg({ kind: 'ok', text: 'Texto enviado; o processamento começou.' }); reload(true); }
    catch (err) { setMsg({ kind: 'error', text: errMsg(err) }); } finally { setBusy(false); }
  };
  const delDoc = async (d: KbDocument) => {
    if (!confirmAction(`Excluir o documento "${d.name}" e seus trechos?`)) return;
    try { await api.deleteDoc(id, d.id); reload(true); } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }); }
  };
  const delKb = async () => {
    if (!kb.data || !confirmAction(`Excluir a base "${kb.data.name}" e todos os seus documentos? Tools que a usam deixarão de funcionar.`)) return;
    try { await api.deleteKb(id); go('bases'); } catch (e) { setMsg({ kind: 'error', text: errMsg(e) }); }
  };

  if (kb.loading && !kb.data) return <Spinner />;
  if (kb.error && !kb.data) return <ErrorBox message={kb.error} onRetry={() => kb.reload()} />;
  if (!kb.data) return null;
  return (
    <>
      <PageHeader title={kb.data.name} back={{ to: 'bases', label: 'Bases de conhecimento' }}>
        <button className="btn danger" onClick={() => void delKb()}>Excluir base</button>
      </PageHeader>
      {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
      {kb.error && <Notice kind="error">{kb.error}</Notice>}
      <div className="grid cols-2">
        <Card title="Enviar arquivo">
          <Field label="Arquivo" htmlFor="kb-file" hint="PDF, DOCX, TXT, MD, CSV, JSON ou HTML, até 20 MB.">
            <input id="kb-file" ref={fileRef} type="file" disabled={busy} accept=".pdf,.docx,.txt,.md,.markdown,.csv,.json,.html,.htm"
              onChange={(e) => void upload(e.target.files?.[0])} />
          </Field>
        </Card>
        <Card title="Colar texto">
          <form onSubmit={(e) => void addText(e)}>
            <Field label="Nome do documento" htmlFor="kb-tname"><input id="kb-tname" required maxLength={200} value={textName} onChange={(e) => setTextName(e.target.value)} /></Field>
            <Field label="Texto" htmlFor="kb-text"><textarea id="kb-text" rows={5} required value={text} onChange={(e) => setText(e.target.value)} /></Field>
            <button className="btn primary" disabled={busy || !text.trim() || !textName.trim()}>Adicionar</button>
          </form>
        </Card>
      </div>
      <Card title="Documentos" actions={shouldPoll ? <span className="muted"><span className="spinner" style={{ display: 'inline-block', verticalAlign: 'middle' }} /> atualizando…</span> : undefined}>
        {kb.data.documents.length === 0 ? <Empty>Nenhum documento. Envie um arquivo ou cole um texto.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Nome</th><th>Status</th><th className="num">Trechos</th><th>Enviado</th><th>Erro</th><th /></tr></thead>
            <tbody>{kb.data.documents.map((d) => (
              <tr key={d.id}>
                <td>{d.name}</td>
                <td><Badge kind={STATUS[d.status].kind}>{STATUS[d.status].label}</Badge></td>
                <td className="num">{fmtNum(d.chunk_count)}</td>
                <td>{fmtDate(d.created_at)}</td>
                <td style={{ color: 'var(--err)' }}>{d.error ?? ''}</td>
                <td className="right"><button className="btn small danger" onClick={() => void delDoc(d)}>Excluir</button></td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
      <SearchPanel kbId={id} />
    </>
  );
}

function SearchPanel({ kbId }: { kbId: string }) {
  const [query, setQuery] = useState('');
  const [topK, setTopK] = useState('5');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const search = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      const k = Math.min(50, Math.max(1, Math.trunc(Number(topK)) || 5));
      setResults(await api.searchKb(kbId, query.trim(), k));
    } catch (err) { setError(errMsg(err)); setResults(null); } finally { setBusy(false); }
  };
  return (
    <Card title="Busca de teste">
      <form className="row" onSubmit={(e) => void search(e)} style={{ alignItems: 'flex-end' }}>
        <Field label="Consulta" htmlFor="s-q"><input id="s-q" required value={query} onChange={(e) => setQuery(e.target.value)} /></Field>
        <div className="field" style={{ flex: '0 0 100px' }}><label htmlFor="s-k">top_k</label><input id="s-k" inputMode="numeric" value={topK} onChange={(e) => setTopK(e.target.value)} /></div>
        <div className="field"><button className="btn primary" disabled={busy || !query.trim()}>{busy ? 'Buscando…' : 'Buscar'}</button></div>
      </form>
      {error && <Notice kind="error">{error}</Notice>}
      {results && results.length === 0 && <Empty>Nenhum trecho encontrado.</Empty>}
      {results?.map((r, i) => (
        <div className="kb-result" key={i}>
          <div><Badge kind={r.score >= 0.6 ? 'ok' : r.score >= 0.4 ? 'warn' : 'muted'}>score {r.score.toFixed(3)}</Badge></div>
          <p>{r.content}</p>
          {Object.keys(r.metadata).length > 0 && <details className="json"><summary>metadata</summary><pre>{pretty(r.metadata)}</pre></details>}
        </div>
      ))}
    </Card>
  );
}
