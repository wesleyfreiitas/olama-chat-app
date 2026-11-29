import type {
  Agent, AgentPayload, ChatResponse, KbDocument, KnowledgeBase, KnowledgeBaseDetail, ModelPrice, RunDetail, RunList,
  SearchResult, SecretInfo, Stats, Tenant, Tool, Usage, RunAction,
} from './types';

const KEY_STORAGE = 'orq_api_key';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export const getKey = (): string | null => {
  try { return localStorage.getItem(KEY_STORAGE); } catch { return null; }
};
export const setKey = (key: string | null): void => {
  try {
    if (key) localStorage.setItem(KEY_STORAGE, key);
    else localStorage.removeItem(KEY_STORAGE);
  } catch { /* armazenamento indisponível */ }
};

let onUnauthorized: () => void = () => {};
export const setUnauthorizedHandler = (fn: () => void): void => { onUnauthorized = fn; };

async function toError(res: Response): Promise<ApiError> {
  let code = 'http_error';
  let message = `Erro ${res.status}`;
  try {
    const body = (await res.json()) as { error?: { code?: string; message?: string } };
    if (body.error) { code = body.error.code ?? code; message = body.error.message ?? message; }
  } catch { /* corpo não-JSON */ }
  return new ApiError(res.status, code, message);
}

async function request<T>(method: string, path: string, body?: unknown, keyOverride?: string): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${keyOverride ?? getKey() ?? ''}` };
  let payload: BodyInit | undefined;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  let res: Response;
  try {
    res = await fetch(`/v1${path}`, { method, headers, body: payload });
  } catch {
    throw new ApiError(0, 'network', 'Não foi possível conectar à API.');
  }
  if (res.status === 401 && keyOverride === undefined) onUnauthorized();
  if (!res.ok) throw await toError(res);
  return (await res.json()) as T;
}

const qs = (params: Record<string, string | number | undefined | null>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};
const enc = encodeURIComponent;

export const api = {
  // Tenant e conta
  validateKey: (key: string) => request<Tenant>('GET', '/tenant', undefined, key),
  tenant: () => request<Tenant>('GET', '/tenant'),
  setMaskPii: (mask_pii: boolean) => request<{ ok: boolean; settings: Tenant['settings'] }>('PATCH', '/tenant', { mask_pii }),
  rotateKey: () => request<{ api_key: string; note: string }>('POST', '/tenant/rotate-key'),
  secrets: () => request<{ secrets: SecretInfo[] }>('GET', '/secrets').then((r) => r.secrets),
  putSecret: (name: string, value: string) => request<{ ok: boolean }>('PUT', `/secrets/${enc(name)}`, { value }),
  deleteSecret: (name: string) => request<{ ok: boolean }>('DELETE', `/secrets/${enc(name)}`),
  prices: () => request<{ prices: ModelPrice[] }>('GET', '/model-prices').then((r) => r.prices),
  putPrice: (p: ModelPrice) => request<{ ok: boolean }>('PUT', '/model-prices', p),
  stats: (q: { from?: string; to?: string; agent_id?: string }) => request<Stats>('GET', `/stats${qs(q)}`),

  // Agentes
  agents: (includeArchived = false) =>
    request<{ agents: Agent[] }>('GET', `/agents${includeArchived ? '?include_archived=true' : ''}`).then((r) => r.agents),
  agent: (id: string) => request<Agent>('GET', `/agents/${enc(id)}`),
  createAgent: (p: AgentPayload) => request<Agent>('POST', '/agents', p),
  updateAgent: (id: string, p: Partial<AgentPayload> & { status?: 'active' | 'archived' }) =>
    request<Agent>('PATCH', `/agents/${enc(id)}`, p),
  archiveAgent: (id: string) => request<{ ok: boolean }>('DELETE', `/agents/${enc(id)}`),
  chat: (id: string, body: { session_id: string; message: string; metadata?: Record<string, unknown> }) =>
    request<ChatResponse>('POST', `/agents/${enc(id)}/chat`, body),
  clearMemory: (sessionId: string, agentId: string) =>
    request<{ ok: boolean; deleted_messages: number }>('DELETE', `/sessions/${enc(sessionId)}/memory${qs({ agent_id: agentId })}`),

  // Tools
  tools: () => request<{ tools: Tool[] }>('GET', '/tools').then((r) => r.tools),
  tool: (id: string) => request<Tool>('GET', `/tools/${enc(id)}`),
  createTool: (body: Omit<Tool, 'id' | 'created_at'>) => request<Tool>('POST', '/tools', body),
  updateTool: (id: string, body: Partial<Omit<Tool, 'id' | 'created_at'>>) =>
    request<Tool & { warnings?: { agent_id: string; agent_name: string; message: string }[] }>('PATCH', `/tools/${enc(id)}`, body),
  deleteTool: (id: string) => request<{ ok: boolean }>('DELETE', `/tools/${enc(id)}`),
  testTool: (id: string, body: { args: Record<string, unknown>; tool_name?: string }) =>
    request<{ output: unknown; latency_ms: number }>('POST', `/tools/${enc(id)}/test`, body),

  // Bases de conhecimento
  kbs: () => request<{ knowledge_bases: KnowledgeBase[] }>('GET', '/knowledge-bases').then((r) => r.knowledge_bases),
  kb: (id: string) => request<KnowledgeBaseDetail>('GET', `/knowledge-bases/${enc(id)}`),
  createKb: (name: string, embedding_model?: string) =>
    request<KnowledgeBase>('POST', '/knowledge-bases', { name, ...(embedding_model ? { embedding_model } : {}) }),
  deleteKb: (id: string) => request<{ ok: boolean }>('DELETE', `/knowledge-bases/${enc(id)}`),
  uploadDoc: (id: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<KbDocument>('POST', `/knowledge-bases/${enc(id)}/documents`, form);
  },
  addTextDoc: (id: string, name: string, text: string) =>
    request<KbDocument>('POST', `/knowledge-bases/${enc(id)}/documents`, { name, text }),
  deleteDoc: (id: string, docId: string) => request<{ ok: boolean }>('DELETE', `/knowledge-bases/${enc(id)}/documents/${enc(docId)}`),
  searchKb: (id: string, query: string, top_k: number) =>
    request<{ results: SearchResult[] }>('POST', `/knowledge-bases/${enc(id)}/search`, { query, top_k }).then((r) => r.results),

  // Execuções
  runs: (q: { agent_id?: string; status?: string; from?: string; to?: string; before?: string; limit?: number }) =>
    request<RunList>('GET', `/runs${qs(q)}`),
  run: (id: string) => request<RunDetail>('GET', `/runs/${enc(id)}`),
};

export interface StreamHandlers {
  onDelta: (text: string) => void;
  onDone: (d: { reply: string; run_id: string; usage: Usage; actions?: RunAction[]; status?: string }) => void;
  onError: (message: string) => void;
}

/** Chat com SSE via fetch + ReadableStream (EventSource não permite o header Authorization). */
export async function chatStream(
  agentId: string,
  body: { session_id: string; message: string; metadata?: Record<string, unknown> },
  h: StreamHandlers,
  signal?: AbortSignal,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`/v1/agents/${enc(agentId)}/chat`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${getKey() ?? ''}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({ ...body, stream: true }),
      signal,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') return;
    h.onError('Não foi possível conectar à API.');
    return;
  }
  if (res.status === 401) onUnauthorized();
  if (!res.ok) { h.onError((await toError(res)).message); return; }
  if (!res.body) { h.onError('Resposta sem corpo.'); return; }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const dispatch = (block: string) => {
    let event = 'message';
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (!data.length) return;
    let parsed: unknown;
    try { parsed = JSON.parse(data.join('\n')); } catch { return; }
    if (event === 'delta') h.onDelta((parsed as { text: string }).text);
    else if (event === 'done') h.onDone(parsed as Parameters<StreamHandlers['onDone']>[0]);
    else if (event === 'error') h.onError((parsed as { message?: string }).message ?? 'Erro no streaming.');
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let i: number;
      while ((i = buffer.indexOf('\n\n')) >= 0) {
        dispatch(buffer.slice(0, i));
        buffer = buffer.slice(i + 2);
      }
    }
    if (buffer.trim()) dispatch(buffer);
  } catch (e) {
    if ((e as Error).name !== 'AbortError') h.onError('Conexão interrompida durante o streaming.');
  }
}
