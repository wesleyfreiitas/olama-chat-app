import { useEffect, useRef, useState } from 'react';
import { api, chatStream } from '../api';
import type { Agent, RunAction, Usage } from '../types';
import { Card, errMsg, Field, fmtNum, Link, Notice, parseJsonObject, randomId } from '../ui';

interface Msg {
  role: 'user' | 'assistant';
  text: string;
  error?: boolean;
  runId?: string;
  usage?: Usage;
  actions?: RunAction[];
}

export function Playground({ agent }: { agent: Agent }) {
  const [sessionId, setSessionId] = useState(randomId);
  const [metadata, setMetadata] = useState('');
  const [stream, setStream] = useState(true);
  const [input, setInput] = useState('');
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => { bottom.current?.scrollIntoView({ block: 'nearest' }); }, [msgs]);

  const patchLast = (p: Partial<Msg>) => setMsgs((m) => m.map((x, i) => (i === m.length - 1 ? { ...x, ...p } : x)));

  const send = async () => {
    const text = input.trim();
    if (!text || busy) return;
    let meta: Record<string, unknown> | undefined;
    try { meta = parseJsonObject(metadata, 'Metadata'); } catch (e) { setInfo({ kind: 'error', text: errMsg(e) }); return; }
    setInfo(null); setBusy(true); setInput('');
    setMsgs((m) => [...m, { role: 'user', text }, { role: 'assistant', text: '' }]);
    const body = { session_id: sessionId, message: text, metadata: meta };
    try {
      if (stream) {
        abort.current = new AbortController();
        let acc = '';
        await chatStream(agent.id, body, {
          onDelta: (t) => { acc += t; patchLast({ text: acc }); },
          onDone: (d) => patchLast({ text: d.reply || acc, runId: d.run_id, usage: d.usage, actions: d.actions, error: d.status === 'error' }),
          onError: (message) => patchLast({ text: acc ? `${acc}\n\n[erro] ${message}` : message, error: true }),
        }, abort.current.signal);
      } else {
        const r = await api.chat(agent.id, body);
        patchLast({ text: r.reply || r.error || '(sem resposta)', runId: r.run_id, usage: r.usage, actions: r.actions, error: r.status === 'error' });
      }
    } catch (e) {
      patchLast({ text: errMsg(e), error: true });
    } finally { setBusy(false); }
  };

  const newConversation = () => { setSessionId(randomId()); setMsgs([]); setInfo(null); };
  const clearMemory = async () => {
    try {
      const r = await api.clearMemory(sessionId, agent.id);
      setInfo({ kind: 'ok', text: `Memória limpa (${r.deleted_messages} mensagens removidas).` });
    } catch (e) { setInfo({ kind: 'error', text: errMsg(e) }); }
  };

  return (
    <Card title="Playground">
      {agent.status === 'archived' && <Notice kind="warn">Este agente está arquivado e não responde ao chat.</Notice>}
      <div className="row">
        <Field label="session_id" htmlFor="pg-session"><input id="pg-session" value={sessionId} onChange={(e) => setSessionId(e.target.value)} /></Field>
      </div>
      <div className="actions" style={{ marginBottom: '.8rem' }}>
        <button className="btn small" onClick={newConversation}>Nova conversa</button>
        <button className="btn small" onClick={() => void clearMemory()}>Limpar memória</button>
        <label className="check"><input type="checkbox" checked={stream} onChange={(e) => setStream(e.target.checked)} /> Streaming</label>
      </div>
      <Field label="Metadata (JSON, opcional)" htmlFor="pg-meta">
        <textarea id="pg-meta" rows={2} placeholder='{"nome_cliente": "Maria"}' value={metadata} onChange={(e) => setMetadata(e.target.value)} />
      </Field>
      {info && <Notice kind={info.kind}>{info.text}</Notice>}
      <div className="chat" aria-live="polite">
        {msgs.length === 0 && <div className="muted">Envie uma mensagem para testar o agente (versão {agent.version}).</div>}
        {msgs.map((m, i) => (
          <div key={i} className={`msg ${m.role}${m.error ? ' err' : ''}`}>
            {m.text || (busy && i === msgs.length - 1 ? '…' : '')}
            {(m.usage || m.runId || m.actions?.length) && (
              <div className="meta">
                {m.usage && <span>{fmtNum(m.usage.tokens_in)} tokens entrada · {fmtNum(m.usage.tokens_out)} saída</span>}
                {m.actions?.map((a, j) => <span key={j}>ação: {a.type}{a.reason ? ` (${a.reason})` : ''}</span>)}
                {m.runId && <Link to={`execucoes/${m.runId}`}>ver execução</Link>}
              </div>
            )}
          </div>
        ))}
        <div ref={bottom} />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <div className="field">
          <label htmlFor="pg-input">Mensagem</label>
          <textarea id="pg-input" rows={3} value={input} onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} />
          <div className="hint">Enter envia; Shift+Enter quebra a linha.</div>
        </div>
        <button className="btn primary" disabled={busy || !input.trim() || agent.status === 'archived'}>{busy ? 'Aguardando…' : 'Enviar'}</button>
      </form>
    </Card>
  );
}
