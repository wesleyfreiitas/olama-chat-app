# Spec — Orquestrador de Agentes de IA&#32;

## Contexto e escopo

O Orquestrador é uma API em TypeScript que recebe a mensagem de um contato, identifica qual agente atende aquela conversa e devolve a resposta. A cada mensagem, ele carrega o histórico da conversa, envia prompt e histórico ao modelo e executa as tools que o modelo pedir — busca na base de conhecimento, chamada HTTP, outro agente — até chegar na resposta final.

Prompt, modelo, memória e tools de cada agente ficam em tabelas do Postgres, não em código nem em workflow: criar ou ajustar um agente é editar um registro, sem deploy e sem abrir o n8n. Na prática, é o nó **AI Agent** do n8n rodando como serviço próprio, com cada execução registrada passo a passo para auditoria e cálculo de custo.

**Escopo:** o Orquestrador substitui só o nó AI Agent do n8n. O resto do fluxo continua no n8n: receber a mensagem da Helena, juntar mensagens picadas, enviar a resposta ao cliente e as demais integrações. A única mudança é que, no lugar do nó AI Agent com seus sub-nós (modelo, memória, tools), o fluxo passa a ter um nó HTTP Request que envia a mensagem ao Orquestrador e usa o campo reply da resposta. Prompt, modelo, tools e memória passam a ser editados no Orquestrador, não mais no n8n.

**Dentro do escopo (v1)**

- Runtime de agente configurável por banco (sem deploy para mudar prompt, modelo ou tools)
- Memória de conversa por sessão
- Tools: base de conhecimento (RAG), HTTP, sub-agente, MCP
- API HTTP para conversar com o agente e para CRUD de agentes, tools e bases
- Log de execuções passo a passo (equivalente às Executions do n8n)

## Decisão de stack

**Recomendação: TypeScript (Node 22+) com o Vercel AI SDK 7 como motor do loop de tools, Postgres (Supabase) + pgvector para memória e RAG. LangChain fica como alternativa, não como base.**

Por que TypeScript e não Python: o próprio n8n é TypeScript e seus nós de IA rodam em LangChain.js, então tudo que o n8n faz tem equivalente em JS. Além disso, o time já trabalha com React, Supabase e Vercel — uma linguagem só no front e no back, com tipos compartilhados.

Por que AI SDK e não LangChain: o nó AI Agent é, no fundo, um loop — o modelo responde ou chama uma tool, a tool roda, o resultado volta, repete. O AI SDK entrega exatamente isso pronto no `ToolLoopAgent`, com condição de parada (padrão de 20 passos), múltiplos provedores e aprovação de tools ([AI SDK 7](https://vercel.com/blog/ai-sdk-7), [Building agents](https://app.unpkg.com/ai@7.0.173/files/docs/03-agents/02-building-agents.mdx)). Memória e RAG fazemos nós mesmos em SQL — é pouco código e é onde queremos controle total.

| Opção | Prós | Contras | Veredito |
| --- | --- | --- | --- |
| TS + AI SDK 7 | Loop de tools pronto, multi-provedor, tipagem ponta a ponta, aprovação de tools, telemetria | Memória e RAG por nossa conta | **Recomendado** |
| TS + LangChain.js v1 | Mesma família que o n8n usa; `createAgent` com middleware (resumo, human-in-the-loop, PII) e persistência via LangGraph ([LangChain v1](https://docs.langchain.com/oss/javascript/releases/langchain-v1)) | Mais camadas de abstração para depurar; exige Node 22+ ([migração v1](https://docs.langchain.com/oss/javascript/migrate/langchain-v1)) | Alternativa |
| Python + LangChain/LangGraph | Maior ecossistema de IA | Segunda linguagem no time, sem tipos compartilhados com o front | Não |
| TS puro (SDK da OpenAI direto) | Zero dependência de framework | Reescrever loop, streaming e troca de provedor | Não |

**Regra de projeto:** o motor fica atrás de uma interface `AgentRuntime` (`run(agent, session, input) → result`). Se um dia precisar de grafos complexos ou checkpointing do LangGraph, troca-se só essa camada.

**Demais peças**

- API: Hono ou Fastify + Zod
- ORM: Drizzle
- Fila: pg-boss no ambiente local e na VPS; na Vercel, Vercel Queues (lá não existe processo contínuo para rodar o worker do pg-boss)
- Admin: React (Vite) ou Lovable
- Deploy: local primeiro, depois Vercel, com VPS como plano B (detalhes em "Modelos locais e hospedagem").

### Modelos locais e hospedagem

A v1 roda local, com modelos Qwen servidos pelo Ollama; depois sobe para a Vercel, com VPS como plano B. O que muda entre os ambientes é só onde cada peça roda — o código é o mesmo.

| Ambiente | API do Orquestrador | Postgres | Modelos (Ollama) | Fila |
| --- | --- | --- | --- | --- |
| Local (agora) | Node no Docker Compose | Postgres + pgvector no mesmo Compose | Ollama na própria máquina | pg-boss |
| Vercel (próximo) | Vercel Functions (Fluid compute) | Supabase | Servidor separado com GPU, exposto por HTTPS | Vercel Queues |
| VPS (plano B) | Mesmo Docker Compose do local | Supabase ou Postgres na VPS | Na própria VPS, se tiver GPU | pg-boss |

- **Modelo de chat:** Qwen3 pelo Ollama, que suporta tool calling nativo ([Ollama · tool calling](https://docs.ollama.com/capabilities/tool-calling)). Começar com `qwen3:8b` e subir de tamanho se ele errar chamadas de tool. Há relato de tool calling quebrado no Qwen 3.5 27B pelo Ollama ([issue #14493](https://github.com/ollama/ollama/issues/14493)), então cada modelo passa no conjunto de testes antes de ir para um agente.
- **Conexão com o Ollama:** pelo provider comunitário `ollama-ai-provider-v2` do AI SDK ([AI SDK · Ollama](https://ai-sdk.dev/providers/community-providers/ollama)) ou pelo endpoint compatível com OpenAI (`http://localhost:11434/v1`). O endereço fica em `model.base_url` do agente: trocar de Ollama local para GPU remota ou para a OpenAI é editar o agente, sem deploy.
- **Embeddings:** `qwen3-embedding:0.6b` — 1024 dimensões, 100+ idiomas (inclui português), 639 MB ([Ollama · qwen3-embedding](https://ollama.com/library/qwen3-embedding:0.6b)). As bases que hoje estão no Supabase do n8n (embeddings da OpenAI) precisam ser reprocessadas: vetores de modelos diferentes não são comparáveis.
- **Vercel:** funções rodam até 300 s no Hobby e até 800 s no Pro ([Vercel · limites](https://vercel.com/changelog/higher-defaults-and-limits-for-vercel-functions-running-fluid-compute)), o que cobre uma execução com várias tools. O Ollama não roda dentro da Vercel: precisa de uma máquina com GPU fora dela.
- **Quando ir para a VPS:** se a latência entre a Vercel e o servidor do Ollama ficar alta, ou se for preciso manter uma máquina com GPU de qualquer jeito, a VPS concentra API, banco e modelos num lugar só.

## Modelo conceitual

Cada sub-nó do AI Agent vira uma entidade configurável no banco. O agente não é código: é um registro que aponta para um modelo, uma política de memória e uma lista de tools.

| No n8n | No Orquestrador | Observação |
| --- | --- | --- |
| AI Agent (Agente Talia) | `Agent` | System prompt, max de iterações, versão |
| Chat Model (Modelo de homologação) | `Agent.model` | Provedor, modelo, temperatura, max tokens; troca sem deploy |
| Postgres Chat Memory | `Memory` por `session_id` | Janela das últimas N mensagens (o "Context Window Length" do n8n) |
| Vector Store Tool (Conhecimento Uppchannel+ / Upphone) | Tool tipo `knowledge_base` | A descrição da tool é o que faz o modelo decidir quando consultar |
| Embeddings (LLM 2) | `KnowledgeBase.embedding_model` | O mesmo modelo na ingestão e na consulta |
| HTTP Request Tool | Tool tipo `http` | URL, método, headers com segredos, schema de entrada |
| Call Workflow Tool / outro agente | Tool tipo `agent` | Um agente chamando outro (multiagente) |
| MCP Client Tool | Tool tipo `mcp` | Expõe as tools de um server MCP (ex.: o MCP da Helena) |
| Webhook / Chat Trigger | `POST /v1/agents/:id/chat` | Entrada única para Helena, Uppchannel, chat.html |
| Executions | `runs` + `run_steps` | Histórico com cada chamada de LLM e de tool |

## Arquitetura

&#91;embedded content: sequência de uma mensagem · 11 passos, loop de tools nos passos 4 a 7\]

Setas cheias são chamadas; tracejadas, retornos. Os passos 4 a 7 repetem enquanto o modelo pedir tools; um erro de tool volta ao modelo como resultado e não derruba a execução.

## Modelo de dados

Tudo vive num Postgres (Supabase) com a extensão pgvector; toda tabela de negócio carrega `tenant_id`. Configuração variável por tipo fica em `jsonb`, validada por Zod na API.

```sql
create extension if not exists vector;

create table tenants (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  api_key_hash text not null
);

create table agents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  name text not null,
  system_prompt text not null,
  model jsonb not null,          -- {provider, model, base_url, temperature, max_tokens}
  memory jsonb not null,         -- {type: 'window', size: 20}
  max_steps int not null default 10,
  version int not null default 1,
  status text not null default 'active',
  updated_at timestamptz not null default now()
);

create table tools (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  type text not null,            -- knowledge_base | http | agent | mcp | builtin
  name text not null,            -- nome que o LLM vê (snake_case)
  description text not null,     -- quando usar; o LLM decide por aqui
  input_schema jsonb,            -- JSON Schema dos argumentos
  config jsonb not null          -- específico do tipo
);

create table agent_tools (
  agent_id uuid references agents(id) on delete cascade,
  tool_id uuid references tools(id) on delete cascade,
  primary key (agent_id, tool_id)
);

create table knowledge_bases (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  name text not null,
  embedding_model text not null default 'qwen3-embedding:0.6b',
  dimensions int not null default 1024
);

create table kb_chunks (
  id bigserial primary key,
  kb_id uuid not null references knowledge_bases(id) on delete cascade,
  content text not null,
  metadata jsonb default '{}',
  embedding vector(1024) not null
);
create index on kb_chunks using hnsw (embedding vector_cosine_ops);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references agents(id),
  external_id text not null,     -- ex.: telefone ou id da conversa na Helena
  unique (agent_id, external_id)
);

create table messages (
  id bigserial primary key,
  session_id uuid not null references sessions(id) on delete cascade,
  role text not null,            -- user | assistant | tool
  content jsonb not null,        -- formato de mensagem do AI SDK
  created_at timestamptz not null default now()
);

create table runs (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references agents(id),
  agent_version int not null,
  session_id uuid references sessions(id),
  status text not null,          -- running | success | error
  input text, output text, error text,
  tokens_in int, tokens_out int, cost_usd numeric(10,6),
  started_at timestamptz not null default now(),
  finished_at timestamptz
);

create table run_steps (
  id bigserial primary key,
  run_id uuid not null references runs(id) on delete cascade,
  idx int not null,
  kind text not null,            -- llm | tool
  name text,                     -- nome da tool ou do modelo
  input jsonb, output jsonb,
  tokens_in int, tokens_out int, latency_ms int,
  error text
);

create table secrets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id),
  name text not null,
  ciphertext text not null,      -- criptografado na aplicação (AES-GCM) ou Supabase Vault
  unique (tenant_id, name)
);
```

Busca vetorial de uma base (usada pela tool `knowledge_base`):

```sql
select content, metadata, 1 - (embedding <=> $1) as score
from kb_chunks
where kb_id = $2
order by embedding <=> $1
limit $3;
```

## Loop de execução

Cada mensagem que chega passa por três fases: preparar o contexto, deixar o modelo trabalhar com as tools e registrar o resultado. Só a fase 2 pode repetir.

### Fase 1 — Preparar o contexto

- **1. Recebe a mensagem.** O canal (Helena, chat.html) chama a API dizendo qual é a conversa (`session_id`) e o que o contato escreveu.
- **2. Trava a conversa.** Se o contato mandar três mensagens seguidas, elas são respondidas uma de cada vez, na ordem. Sem a trava, duas respostas poderiam sair ao mesmo tempo, cada uma sem saber da outra.
- **3. Carrega o agente.** Lê do banco o prompt, o modelo e as tools daquele agente. Fica em cache para não consultar o banco a cada mensagem; quando alguém edita o agente, o cache é descartado.
- **4. Carrega o histórico.** Busca as últimas mensagens da conversa (ex.: 20) para o modelo saber o que já foi falado.

### Fase 2 — Modelo e tools (repete)

- **5. Pergunta ao modelo.** Envia prompt + histórico + mensagem nova + lista de tools disponíveis. O modelo devolve uma de duas coisas:
  - **um texto** → é a resposta final; sai do loop e vai para a fase 3;
  - **um pedido de tool** (ex.: "consultar a base Upphone com a pergunta X") → o orquestrador executa a tool, entrega o resultado ao modelo e repete o passo 5.

O loop para sozinho ao atingir o limite de voltas configurado no agente (`max_steps`), para não girar para sempre. No diagrama acima, essa fase são os passos 4 a 7.

### Fase 3 — Registrar e responder

- **6. Registra a execução.** Cada chamada ao modelo e cada tool executada vira uma linha em `run_steps`, com entrada, saída, tokens e tempo — o equivalente à aba Executions do n8n.
- **7. Salva na memória.** A mensagem do contato e a resposta do agente entram no histórico, para a próxima mensagem já ter contexto.
- **8. Responde e destrava.** Devolve a resposta ao canal e libera a conversa para a próxima mensagem.

**Regras do loop**

- Erro numa tool não derruba a execução: o erro volta ao modelo como resultado da tool, igual ao n8n.
- Timeout por tool (padrão sugerido: 20 s) e timeout total por execução (padrão sugerido: 90 s).
- Estourou `max_steps`: encerra com status `error` e uma resposta de fallback configurável no agente.
- Agrupamento de mensagens picadas do WhatsApp (debounce) é responsabilidade do canal de entrada, não do runtime.

**Esboço do núcleo** (AI SDK 7; conferir assinaturas na versão instalada)

```ts
import { ToolLoopAgent, isStepCount } from 'ai';

export async function runAgent(agent: AgentConfig, sessionId: string, input: string) {
  const history = await memory.load(sessionId, agent.memory.size);
  const tools = await toolRegistry.build(agent.tools, { tenantId: agent.tenantId });
  const run = await runs.start(agent, sessionId, input);

  const loop = new ToolLoopAgent({
    model: models.resolve(agent.model),        // openai/anthropic/google
    instructions: agent.systemPrompt,
    tools,
    stopWhen: isStepCount(agent.maxSteps),
  });

  try {
    const result = await loop.generate({
      messages: [...history, { role: 'user', content: input }],
      onStepFinish: (step) => runs.logStep(run.id, step),
    });
    await memory.append(sessionId, input, result.response.messages);
    await runs.finish(run.id, result);
    return { reply: result.text, runId: run.id };
  } catch (err) {
    await runs.fail(run.id, err);
    throw err;
  }
}
```

## Tipos de tool

O `ToolRegistry` transforma cada registro de `tools` numa tool do AI SDK (nome, descrição, schema, `execute`). Cinco tipos cobrem tudo o que os agentes atuais fazem no n8n.

| Tipo | O que faz | `config` |
| --- | --- | --- |
| `knowledge_base` | Gera o embedding da pergunta, busca top-k no pgvector e devolve os trechos com score | `kb_id`, `top_k` (padrão 5), `min_score` |
| `http` | Chama uma API externa; argumentos do modelo entram por template na URL, query e body | `method`, `url`, `headers` (com `{{secret:NOME}}`), `body_template`, `allowed_hosts` |
| `agent` | Executa outro agente como sub-rotina e devolve a resposta dele | `agent_id`, `share_session` (bool) |
| `mcp` | Conecta num server MCP e expõe as tools dele | `url`, `auth`, `allow_tools` (lista) |
| `builtin` | Funções internas: data/hora, transferir para humano, encerrar conversa | `name` |

**Ingestão das bases de conhecimento**

1. Upload de arquivo (PDF, DOCX, TXT, MD) ou texto em `POST /v1/knowledge-bases/:id/documents`.
2. Extração de texto e divisão em chunks (padrão sugerido: 800 tokens com 100 de sobreposição).
3. Embedding em lote com o `embedding_model` da base.
4. Insert em `kb_chunks` com `metadata` (arquivo de origem, página, seção).

Ingestão roda na fila (pg-boss), fora do request.

## API

REST em `/v1`, autenticação por API key do tenant (`Authorization: Bearer <key>`). O endpoint de chat é o único que os canais (Helena, Uppchannel, chat.html) precisam conhecer.

| Método e rota | Faz |
| --- | --- |
| `POST /v1/agents/:id/chat` | Envia mensagem e recebe a resposta; `stream: true` devolve SSE |
| `GET / POST /v1/agents` | Lista e cria agentes |
| `GET / PATCH / DELETE /v1/agents/:id` | Lê, edita (incrementa `version`) e arquiva |
| `PUT /v1/agents/:id/tools` | Define a lista de tools do agente |
| `GET / POST / PATCH / DELETE /v1/tools` | CRUD de tools |
| `POST /v1/tools/:id/test` | Executa a tool isolada com argumentos de teste |
| `GET / POST /v1/knowledge-bases` | CRUD de bases |
| `POST /v1/knowledge-bases/:id/documents` | Upload para ingestão |
| `POST /v1/knowledge-bases/:id/search` | Busca de teste, sem passar pelo agente |
| `GET /v1/runs?agent_id=&status=&from=` | Lista execuções |
| `GET /v1/runs/:id` | Execução completa com os passos |
| `DELETE /v1/sessions/:id/memory` | Limpa a memória de uma conversa |

Exemplo de chat:

```json
POST /v1/agents/7f3c…/chat
{
  "session_id": "5548999990000",
  "message": "Quanto custa o Uppchannel+?",
  "metadata": { "channel": "helena", "contact_name": "Maria" }
}

200 OK
{
  "reply": "O Uppchannel+ …",
  "run_id": "b21e…",
  "usage": { "tokens_in": 2140, "tokens_out": 180 }
}
```

`metadata` fica disponível no system prompt via variáveis (`{{metadata.contact_name}}`), como as expressões do n8n.

## Observabilidade

Toda execução fica auditável passo a passo, como a aba Executions do n8n, mas consultável por SQL.

- `runs` guarda status, entrada, saída, tokens, custo e duração; `run_steps` guarda cada chamada de LLM e de tool com argumentos, resultado e latência.
- Custo calculado na gravação a partir de uma tabela de preços por modelo (`model_prices`), atualizada manualmente.
- `runs.agent_version` liga cada execução à versão do prompt que a gerou — base para comparar antes/depois de uma mudança.
- Telemetria OpenTelemetry do AI SDK ligada, exportando para Langfuse ou outro coletor OTel (opcional na v1).
- Painel mínimo no admin: execuções por agente/dia, taxa de erro, tokens e custo, p95 de latência, tools mais chamadas.
- Retenção: `run_steps` por 90 dias, `runs` por 1 ano (job diário de limpeza na fila).

## Segurança e multi-tenant

Um tenant nunca enxerga agente, base, sessão ou segredo de outro, e o modelo nunca enxerga segredos.

- `tenant_id` em todas as tabelas e em todas as queries; com Supabase, RLS ligado como segunda barreira.
- API keys guardadas só como hash; uma key por tenant, com rotação.
- Segredos criptografados (AES-GCM na aplicação ou Supabase Vault) e injetados no `execute` da tool; nunca entram no prompt nem nos logs.
- Tools `http` só chamam hosts em `allowed_hosts` e bloqueiam IPs privados (proteção contra SSRF).
- Resultados de tool são tratados como dado, não como instrução: a regra entra no system prompt base e tools com efeito (enviar, cancelar, transferir) podem exigir aprovação humana.
- Limites por tenant: requisições por minuto, tokens por dia e `max_steps` máximo permitido.
- Mascaramento opcional de CPF, telefone e e-mail nos logs.

## Fases e critérios de aceite

A fase 1 termina quando o Agente Talia roda no Orquestrador com a mesma qualidade do n8n; as demais fases só começam depois disso.

1. **Fase 1 — MVP do runtime**
   - Entrega: tabelas, `POST /chat`, memória por janela, tools `knowledge_base` e `http`, ingestão de documentos, `runs`/`run_steps`, CRUD via API (sem tela).
   - Aceite: Talia recriado com as bases Uppchannel+ e Upphone responde um conjunto fixo de 30 perguntas reais com qualidade igual ou melhor que a versão n8n (avaliação lado a lado), p95 de latência sem tools ≤ n8n atual, zero vazamento entre dois tenants de teste.
2. **Fase 2 — Produção**
   - Entrega: admin web (agentes, tools, bases, execuções), streaming SSE, tools `agent`, `mcp` e `builtin`, fila + lock por sessão, integração com Helena/Uppchannel, limites por tenant.
   - Aceite: um agente de cliente migrado do n8n roda 2 semanas em produção com taxa de erro abaixo da do fluxo n8n no mesmo período anterior.
3. **Fase 3 — Além do agente**
   - Entrega: editor visual (React Flow) para fluxos com mais de um passo, versionamento de prompt com rollback, avaliações automáticas (conjunto de perguntas rodado a cada nova versão).
   - Aceite: definido ao fim da fase 2.

**Questões em aberto**

- Volume esperado (mensagens/dia) para dimensionar fila e banco.
- Qual máquina serve o Ollama quando o Orquestrador estiver na Vercel: GPU própria, VPS com GPU ou provedor em nuvem?

**Decisões tomadas**

- Hospedagem: local agora → Vercel → VPS se a Vercel não atender.
- Modelos: locais via Ollama (Qwen) como principal; provedores em nuvem só como alternativa por agente.
- Escopo: substitui só os agentes; as automações seguem no n8n.
