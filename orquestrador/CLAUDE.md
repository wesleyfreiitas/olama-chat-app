# CLAUDE.md (orquestrador/)

Guia para o subprojeto **Orquestrador de Agentes de IA** (TypeScript). A spec está em `../spec/`; o README desta pasta tem a visão de uso. O app Sofia na raiz do repositório é outro projeto (JS puro) e não depende deste.

## Comandos

- `npm install` · `docker compose up -d db` (Postgres+pgvector na **5435**; 5432–5434 costumam estar ocupadas) · `npm start` (migra sozinho; porta 3100) · `npm run dev` (watch)
- `npm test` — vitest, unitários + integração. Exige o banco `orquestrador_test` no mesmo Postgres (`create database orquestrador_test`); as migrations rodam no `globalSetup`. Um teste: `npx vitest run tests/chat.test.ts -t "trecho do nome"`
- `npm run typecheck` (backend + `admin/`; o `vite build` não checa tipos) · `npm run admin:build` (SPA em `admin/` → `admin/dist`, servida em `/admin`)
- `npm run tenant:create -- "Nome" [--rpm N --tokens-per-day N --max-steps-cap N --mask-pii]` · `npm run import:sofia -- --tenant "Nome"` · `npm run eval -- <agent_id> perguntas.json`
- Node deste ambiente é `/snap/bin/node`. **Não redirecione o stdout do servidor para um arquivo** (o Node em snap falha ao escrever em descritor herdado e a API cai na primeira requisição): use pipe (`> >(cat > log)`), `/dev/null` ou o terminal.

## Arquitetura

Fluxo de uma mensagem (`src/runtime/agent-runtime.ts`): `POST /v1/agents/:id/chat` → rate limit/orçamento de tokens (`api/auth.ts`) → `loadAgent` (cache 30 s, invalidado em edições) → sessão `(agent_id, external_id)` → **trava por sessão** (`locks.ts`: fila em memória + `pg_advisory_lock`) → histórico (`memory.ts`) → `buildTools` (`tools/registry.ts`) → `ToolLoopAgent` do AI SDK 7 → grava `runs`/`run_steps`/`messages`.

Pontos que exigem ler vários arquivos:
- **Config de agente/tool é dado, não código.** Os JSONB (`agents.model`, `memory`, `tools.config`) são validados por Zod em `src/schemas.ts`; `drizzle` (`db/schema.ts`) só tipa — **o esquema real vem das migrations SQL** (`migrations/`). Mudou tabela? Escreva uma nova migration *e* atualize `db/schema.ts`.
- **Tools** (`tools/registry.ts`): todo `execute` passa por `instrument()` (timeout, latência, grava passo, e converte exceção em `{error}` devolvido ao modelo — erro de tool nunca derruba a execução). Os passos de tool ficam pendentes no `RunLogger` até o passo de LLM chegar, para a ordem gravada ser LLM → tools → LLM; tudo é gravado de uma vez no fim (`flush`). O `name` da tool é a chave em `tools[row.name]`, ou seja, o nome que o modelo vê e que o prompt cita (como no n8n). Por isso renomear uma tool devolve `warnings` (agentes que ainda citam o nome antigo), e `admin/src/lib/toolMentions.ts` faz a mesma checagem no formulário do agente.
- **Memória**: cada passo do SDK traz suas próprias `response.messages` (não cumulativas) — o histórico vem de `steps.flatMap(s => s.response.messages)`. `trimHistory` descarta o começo da janela até a 1ª mensagem `user` (evita `tool` órfão).
- **Segurança de tools http** (`lib/ssrf.ts`): `allowed_hosts` + bloqueio de IP privado no `lookup` da conexão (undici `Agent`) + redirecionamentos revalidados à mão. Segredos (`secrets`, AES-GCM em `lib/crypto.ts`) só existem dentro do `execute`; valores ecoados na resposta são redigidos. O transporte MCP não passa por aqui (só checagem prévia best-effort em `assertPublicUrl`).
- **Isolamento de tenant**: toda query da API filtra por `tenant_id`; recursos referenciados por id (kb, agente, tool) são validados contra o tenant na criação e na execução (`knowledge/search.ts`). RLS está ligado como segunda barreira, mas a API usa o dono das tabelas (ignora RLS) — o filtro na query é o que de fato protege.
- **Ollama**: `model.think` (padrão `false`) é passado ao provider; ligar o thinking do Qwen3 multiplica a latência em CPU. Vetores são fixos em 1024 dimensões (`kb_chunks.embedding vector(1024)`).
- **Testes** não usam Ollama: `tests/helpers.ts` troca `modelDeps.languageModel`/`embeddingModel` por mocks (`MockLanguageModelV3`, embedding por hash de palavras). Os testes batem em `app.request()`, sem socket real — por isso não pegam problemas de rede/stdout; valide o servidor real com `curl` quando mexer em `index.ts`/middlewares.
- Erros do Drizzle chegam embrulhados (`err.cause.code`); `fetch` do undici esconde o motivo em `err.cause` (`unwrapFetchError`).
