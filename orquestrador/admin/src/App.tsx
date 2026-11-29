import { useEffect, useState, type FormEvent } from 'react';
import { api, getKey, setKey, setUnauthorizedHandler } from './api';
import { errMsg, Link, Notice, useRoute } from './ui';
import { Dashboard } from './pages/Dashboard';
import { AgentsList, AgentPage } from './pages/Agents';
import { ToolsList, ToolPage } from './pages/Tools';
import { KnowledgeList, KnowledgeDetail } from './pages/Knowledge';
import { RunsList, RunPage } from './pages/Runs';
import { Settings } from './pages/Settings';

const NAV = [
  { to: 'painel', label: 'Painel', key: 'painel' },
  { to: 'agentes', label: 'Agentes', key: 'agentes' },
  { to: 'tools', label: 'Tools', key: 'tools' },
  { to: 'bases', label: 'Bases de conhecimento', key: 'bases' },
  { to: 'execucoes', label: 'Execuções', key: 'execucoes' },
  { to: 'config', label: 'Configurações', key: 'config' },
];

function Login({ onLogin, expired }: { onLogin: (name: string) => void; expired: boolean }) {
  const [key, setK] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const t = await api.validateKey(key.trim());
      setKey(key.trim());
      onLogin(t.name);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="login">
      <form className="card login-card" onSubmit={(e) => void submit(e)}>
        <h1>Orquestrador de Agentes de IA</h1>
        <p className="muted">Informe a API key do seu tenant para acessar o painel.</p>
        {expired && <Notice kind="warn">Sua sessão expirou ou a chave é inválida. Entre novamente.</Notice>}
        {error && <Notice kind="error">{error}</Notice>}
        <div className="field">
          <label htmlFor="apikey">API key</label>
          <input id="apikey" type="password" autoComplete="off" placeholder="orq_…" value={key} onChange={(e) => setK(e.target.value)} required autoFocus />
        </div>
        <button className="btn primary" disabled={busy || !key.trim()}>{busy ? 'Validando…' : 'Entrar'}</button>
      </form>
    </main>
  );
}

function Routes({ route }: { route: string[] }) {
  const [page, id] = route;
  switch (page) {
    case 'agentes': return id ? <AgentPage key={id} id={id} /> : <AgentsList />;
    case 'tools': return id ? <ToolPage key={id} id={id} /> : <ToolsList />;
    case 'bases': return id ? <KnowledgeDetail key={id} id={id} /> : <KnowledgeList />;
    case 'execucoes': return id ? <RunPage key={id} id={id} /> : <RunsList />;
    case 'config': return <Settings />;
    default: return <Dashboard />;
  }
}

export function App() {
  const [authed, setAuthed] = useState<boolean>(() => !!getKey());
  const [expired, setExpired] = useState(false);
  const [menu, setMenu] = useState(false);
  const route = useRoute();

  useEffect(() => {
    setUnauthorizedHandler(() => { setKey(null); setExpired(true); setAuthed(false); });
  }, []);
  useEffect(() => { setMenu(false); }, [route.join('/')]);

  if (!authed) return <Login expired={expired} onLogin={() => { setExpired(false); setAuthed(true); }} />;

  const active = route[0] ?? 'painel';
  return (
    <div className="layout">
      <button className="menu-toggle btn" aria-expanded={menu} aria-controls="sidebar" onClick={() => setMenu(!menu)}>
        {menu ? 'Fechar menu' : 'Menu'}
      </button>
      <aside id="sidebar" className={`sidebar${menu ? ' open' : ''}`}>
        <div className="brand">Orquestrador<small>Agentes de IA</small></div>
        <nav aria-label="Principal">
          {NAV.map((n) => (
            <Link key={n.to} to={n.to} className={active === n.key ? 'active' : ''}>{n.label}</Link>
          ))}
        </nav>
        <button className="btn logout" onClick={() => { setKey(null); setExpired(false); setAuthed(false); }}>Sair</button>
      </aside>
      <main className="content"><Routes route={route} /></main>
    </div>
  );
}
