create extension if not exists vector;
create extension if not exists pgcrypto;

-- Tenants. `settings`: { mask_pii?: boolean, rpm?: number, tokens_per_day?: number, max_steps_cap?: number }
create table tenants (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  api_key_hash text not null unique,
  settings jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create table agents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null,
  system_prompt text not null,
  model jsonb not null,          -- {provider, model, base_url, temperature, max_tokens, api_key_secret}
  memory jsonb not null default '{"type":"window","size":20}',
  max_steps int not null default 10,
  fallback_reply text,           -- resposta devolvida quando estoura max_steps
  version int not null default 1,
  status text not null default 'active',   -- active | archived
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index agents_tenant_idx on agents (tenant_id);

create table tools (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  type text not null,            -- knowledge_base | http | agent | mcp | builtin
  name text not null,            -- nome que o LLM vê (snake_case)
  description text not null,     -- quando usar; o LLM decide por aqui
  input_schema jsonb,            -- JSON Schema dos argumentos
  config jsonb not null,         -- específico do tipo
  created_at timestamptz not null default now(),
  unique (tenant_id, name)
);

create table agent_tools (
  agent_id uuid references agents(id) on delete cascade,
  tool_id uuid references tools(id) on delete cascade,
  primary key (agent_id, tool_id)
);

create table knowledge_bases (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null,
  embedding_model text not null default 'qwen3-embedding:0.6b',
  dimensions int not null default 1024,
  created_at timestamptz not null default now()
);
create index knowledge_bases_tenant_idx on knowledge_bases (tenant_id);

-- Documentos enviados para ingestão. `raw` guarda o arquivo até o worker processá-lo.
create table kb_documents (
  id uuid primary key default gen_random_uuid(),
  kb_id uuid not null references knowledge_bases(id) on delete cascade,
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null,
  mime text,
  status text not null default 'pending',  -- pending | processing | ready | error
  error text,
  chunk_count int not null default 0,
  raw bytea,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index kb_documents_kb_idx on kb_documents (kb_id);

create table kb_chunks (
  id bigserial primary key,
  kb_id uuid not null references knowledge_bases(id) on delete cascade,
  document_id uuid references kb_documents(id) on delete cascade,
  content text not null,
  metadata jsonb default '{}',
  embedding vector(1024) not null
);
create index kb_chunks_embedding_idx on kb_chunks using hnsw (embedding vector_cosine_ops);
create index kb_chunks_kb_idx on kb_chunks (kb_id);
create index kb_chunks_document_idx on kb_chunks (document_id);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  agent_id uuid not null references agents(id) on delete cascade,
  external_id text not null,     -- ex.: telefone ou id da conversa na Helena
  created_at timestamptz not null default now(),
  unique (agent_id, external_id)
);

create table messages (
  id bigserial primary key,
  session_id uuid not null references sessions(id) on delete cascade,
  role text not null,            -- user | assistant | tool
  content jsonb not null,        -- formato de mensagem do AI SDK
  created_at timestamptz not null default now()
);
create index messages_session_idx on messages (session_id, id);

create table runs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  agent_id uuid not null references agents(id) on delete cascade,
  agent_version int not null,
  session_id uuid references sessions(id) on delete set null,
  parent_run_id uuid references runs(id) on delete set null,
  status text not null,          -- running | success | error
  input text, output text, error text,
  tokens_in int, tokens_out int, cost_usd numeric(10,6),
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index runs_tenant_started_idx on runs (tenant_id, started_at desc);
create index runs_agent_started_idx on runs (agent_id, started_at desc);

create table run_steps (
  id bigserial primary key,
  run_id uuid not null references runs(id) on delete cascade,
  idx int not null,
  kind text not null,            -- llm | tool
  name text,                     -- nome da tool ou do modelo
  input jsonb, output jsonb,
  tokens_in int, tokens_out int, latency_ms int,
  error text,
  created_at timestamptz not null default now()
);
create index run_steps_run_idx on run_steps (run_id, idx);
create index run_steps_created_idx on run_steps (created_at);

create table secrets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null,
  ciphertext text not null,      -- AES-256-GCM na aplicação
  created_at timestamptz not null default now(),
  unique (tenant_id, name)
);

-- Preço por milhão de tokens, mantido manualmente por tenant. Modelos Ollama custam 0.
create table model_prices (
  tenant_id uuid not null references tenants(id) on delete cascade,
  provider text not null,
  model text not null,
  input_per_mtok numeric(12,6) not null,
  output_per_mtok numeric(12,6) not null,
  primary key (tenant_id, provider, model)
);
