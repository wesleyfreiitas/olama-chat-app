import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ApiError } from './api';

// ---------- Roteamento por hash ----------
export const parseHash = (): string[] => {
  const h = window.location.hash.replace(/^#\/?/, '').split('?')[0] ?? '';
  return h.split('/').filter(Boolean).map(decodeURIComponent);
};
export const useRoute = (): string[] => {
  const [route, setRoute] = useState(parseHash);
  useEffect(() => {
    const fn = () => setRoute(parseHash());
    window.addEventListener('hashchange', fn);
    return () => window.removeEventListener('hashchange', fn);
  }, []);
  return route;
};
export const go = (path: string): void => { window.location.hash = `#/${path}`; };
export const Link = ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => (
  <a href={`#/${to}`} className={className}>{children}</a>
);

// ---------- Dados assíncronos ----------
export const errMsg = (e: unknown): string =>
  e instanceof ApiError || e instanceof Error ? e.message : 'Erro desconhecido';

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback((silent = false) => {
    const id = ++seq.current;
    if (!silent) setLoading(true);
    fn().then(
      (d) => { if (id === seq.current) { setData(d); setError(null); setLoading(false); } },
      (e) => { if (id === seq.current) { setError(errMsg(e)); setLoading(false); } },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { run(); return () => { seq.current++; }; }, [run]);
  return { data, error, loading, reload: run, setData };
}

// ---------- Formatação ----------
export const fmtNum = (n: number | null | undefined): string => (n === null || n === undefined ? '—' : n.toLocaleString('pt-BR'));
export const fmtUsd = (n: number | null | undefined): string =>
  n === null || n === undefined ? '—' : `US$ ${n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: n < 1 ? 5 : 2 })}`;
export const fmtMs = (ms: number | null | undefined): string => {
  if (ms === null || ms === undefined) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(ms >= 10000 ? 1 : 2)} s` : `${Math.round(ms)} ms`;
};
export const fmtDate = (s: string | null | undefined): string =>
  s ? new Date(s).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'medium' }) : '—';
export const pretty = (v: unknown): string => {
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v, null, 2) ?? ''; } catch { return String(v); }
};
export const oneLine = (v: unknown, max = 80): string => {
  const s = typeof v === 'string' ? v : JSON.stringify(v) ?? '';
  return s.length > max ? `${s.slice(0, max)}…` : s;
};

/** Converte texto JSON num objeto; vazio => undefined. Lança Error com mensagem legível. */
export function parseJsonObject(text: string, label: string): Record<string, unknown> | undefined {
  if (!text.trim()) return undefined;
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new Error(`${label}: JSON inválido`); }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error(`${label}: deve ser um objeto JSON`);
  return v as Record<string, unknown>;
}

export const randomId = (): string => `sessao-${Math.random().toString(36).slice(2, 10)}`;

// ---------- Componentes ----------
export const PageHeader = ({ title, children, back }: { title: string; children?: ReactNode; back?: { to: string; label: string } }) => (
  <header className="page-header">
    <div>
      {back && <Link to={back.to} className="back">← {back.label}</Link>}
      <h1>{title}</h1>
    </div>
    <div className="actions">{children}</div>
  </header>
);

export const Spinner = ({ label = 'Carregando…' }: { label?: string }) => (
  <div className="state" role="status"><span className="spinner" aria-hidden="true" />{label}</div>
);
export const ErrorBox = ({ message, onRetry }: { message: string; onRetry?: () => void }) => (
  <div className="alert error" role="alert">
    <span>{message}</span>
    {onRetry && <button className="btn small" onClick={onRetry}>Tentar de novo</button>}
  </div>
);
export const Empty = ({ children }: { children: ReactNode }) => <div className="state empty">{children}</div>;
export const Notice = ({ kind = 'info', children }: { kind?: 'info' | 'ok' | 'error' | 'warn'; children: ReactNode }) => (
  <div className={`alert ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</div>
);
export const Badge = ({ kind, children }: { kind: 'ok' | 'error' | 'warn' | 'info' | 'muted'; children: ReactNode }) => (
  <span className={`badge ${kind}`}>{children}</span>
);

export function Field({ label, hint, children, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

export const Card = ({ title, children, actions }: { title?: string; children: ReactNode; actions?: ReactNode }) => (
  <section className="card">
    {(title || actions) && (
      <div className="card-head">
        {title && <h2>{title}</h2>}
        {actions && <div className="actions">{actions}</div>}
      </div>
    )}
    {children}
  </section>
);

export const Json = ({ value, label, open }: { value: unknown; label: string; open?: boolean }) => {
  if (value === null || value === undefined) return null;
  return (
    <details className="json" open={open}>
      <summary>{label}</summary>
      <pre>{pretty(value)}</pre>
    </details>
  );
};

export function CopyButton({ text, label = 'Copiar' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="btn small"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); });
      }}
    >
      {done ? 'Copiado!' : label}
    </button>
  );
}

/** Lista de pares chave/valor editável (headers). */
export function KeyValueEditor({ value, onChange, keyPlaceholder = 'Header', valuePlaceholder = 'Valor' }: {
  value: [string, string][]; onChange: (v: [string, string][]) => void; keyPlaceholder?: string; valuePlaceholder?: string;
}) {
  return (
    <div className="kv">
      {value.map(([k, v], i) => (
        <div className="kv-row" key={i}>
          <input aria-label={`${keyPlaceholder} ${i + 1}`} placeholder={keyPlaceholder} value={k}
            onChange={(e) => onChange(value.map((p, j) => (j === i ? [e.target.value, p[1]] : p)))} />
          <input aria-label={`${valuePlaceholder} ${i + 1}`} placeholder={valuePlaceholder} value={v}
            onChange={(e) => onChange(value.map((p, j) => (j === i ? [p[0], e.target.value] : p)))} />
          <button type="button" className="btn small" aria-label={`Remover ${keyPlaceholder} ${i + 1}`}
            onClick={() => onChange(value.filter((_, j) => j !== i))}>Remover</button>
        </div>
      ))}
      <button type="button" className="btn small" onClick={() => onChange([...value, ['', '']])}>+ Adicionar</button>
    </div>
  );
}

export const confirmAction = (msg: string): boolean => window.confirm(msg);
