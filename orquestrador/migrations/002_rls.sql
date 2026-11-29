-- Segunda barreira de isolamento (a primeira é filtrar por tenant_id em toda query da API).
-- Com RLS ligado e sem políticas, os papéis anon/authenticated do Supabase não leem nada;
-- a API se conecta com o papel dono das tabelas (ou service role), que ignora o RLS.
alter table tenants enable row level security;
alter table agents enable row level security;
alter table tools enable row level security;
alter table agent_tools enable row level security;
alter table knowledge_bases enable row level security;
alter table kb_documents enable row level security;
alter table kb_chunks enable row level security;
alter table sessions enable row level security;
alter table messages enable row level security;
alter table runs enable row level security;
alter table run_steps enable row level security;
alter table secrets enable row level security;
alter table model_prices enable row level security;
