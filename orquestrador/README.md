# Orquestrador de Agentes de IA

API em TypeScript que recebe a mensagem de um contato, identifica qual agente atende a conversa e devolve a resposta. A cada mensagem ela carrega o histórico, envia prompt e histórico ao modelo e executa as tools que o modelo pedir (base de conhecimento, HTTP, outro agente, MCP) até chegar à resposta final. Cada execução fica registrada passo a passo.

Prompt, modelo, memória e tools de cada agente ficam **no Postgres**, não no código: criar ou ajustar um agente é editar um registro, sem deploy. Substitui só o nó **AI Agent** do n8n (veja [docs/n8n-integration.md](docs/n8n-integration.md)). A especificação completa está em [../spec/](../spec/).

**Stack:** Node 22+, TypeScript, [Vercel AI SDK 7](https://ai-sdk.dev) (`ToolLoopAgent`), Hono + Zod, Drizzle, Postgres + pgvector, pg-boss (fila), Ollama (Qwen) como modelo principal.

## Início rápido (local)

```bash
cd orquestrador
npm install

cp .env.example .env
# gere a chave que cifra os segredos e cole em SECRETS_KEY=
openssl rand -base64 32

docker compose up -d db            # Postgres + pgvector na porta 5435
ollama pull qwen3:8b               # modelo de chat com tool calling
ollama pull qwen3-embedding:0.6b   # embeddings (1024 dimensões)

npm run tenant:create -- "Minha empresa"   # imprime a API key (só aparece uma vez)
npm run admin:build                # (opcional) gera o admin web
npm start                          # migra o banco sozinho e sobe em http://localhost:3100
```

- Admin web: <http://localhost:3100/admin> (entre com a API key do tenant)
- Saúde: `GET /health`
- Tudo em Docker: `docker compose up -d --build`. A API usa o Ollama da máquina via `host.docker.internal`, mas o Ollama só aceita conexões externas se escutar em todas as interfaces: inicie-o com `OLLAMA_HOST=0.0.0.0` (senão o chat falha com `ECONNREFUSED …:11434`). Rodando com `npm start` fora do Docker isso não é necessário.

Limites e preferências do tenant podem ser definidos na criação: `npm run tenant:create -- "Nome" --rpm 60 --tokens-per-day 500000 --max-steps-cap 15 --mask-pii`.

## Usando a API

Autenticação: `Authorization: Bearer <api key do tenant>`. Todas as rotas ficam em `/v1`.

```bash
KEY=orq_…; B=http://localhost:3100/v1
H=(-H "Authorization: Bearer $KEY" -H 'content-type: application/json')

# 1) base de conhecimento + documento (ingestão roda na fila; acompanhe o status do documento)
KB=$(curl -s "${H[@]}" $B/knowledge-bases -d '{"name":"Produtos"}' | jq -r .id)
curl -s "${H[@]}" $B/knowledge-bases/$KB/documents -d '{"name":"planos.md","text":"O plano Plus custa R$ 99…"}'
#    ou upload: curl -H "Authorization: Bearer $KEY" -F file=@manual.pdf $B/knowledge-bases/$KB/documents

# 2) tool que consulta a base
TOOL=$(curl -s "${H[@]}" $B/tools -d "{\"type\":\"knowledge_base\",\"name\":\"consultar_produtos\",
  \"description\":\"Consulta preços e planos dos produtos\",\"config\":{\"kb_id\":\"$KB\",\"top_k\":5}}" | jq -r .id)

# 3) agente
AGENT=$(curl -s "${H[@]}" $B/agents -d "{\"name\":\"Talia\",
  \"system_prompt\":\"Você é a Talia. Atenda {{metadata.contact_name}} em português, de forma curta.\",
  \"model\":{\"provider\":\"ollama\",\"model\":\"qwen3:8b\",\"temperature\":0.2},
  \"memory\":{\"type\":\"window\",\"size\":20},\"max_steps\":8,\"tool_ids\":[\"$TOOL\"]}" | jq -r .id)

# 4) conversar
curl -s "${H[@]}" $B/agents/$AGENT/chat -d '{"session_id":"5548999990000","message":"Quanto custa o plano Plus?","metadata":{"contact_name":"Maria"}}'
# → {"reply":"…","run_id":"…","usage":{"tokens_in":…,"tokens_out":…}}      (stream:true devolve SSE)

# 5) auditar a execução: cada chamada de LLM e de tool, com tokens e latência
curl -s "${H[@]}" $B/runs/<run_id> | jq
```

| Rota | Faz |
| --- | --- |
| `POST /v1/agents/:id/chat` | Envia mensagem e recebe a resposta (`stream: true` → SSE: eventos `delta`, `done`, `error`) |
| `GET/POST /v1/agents` · `GET/PATCH/DELETE /v1/agents/:id` · `PUT /v1/agents/:id/tools` | CRUD de agentes. Editar incrementa `version`; excluir arquiva |
| `GET/POST /v1/tools` · `GET/PATCH/DELETE /v1/tools/:id` · `POST /v1/tools/:id/test` | CRUD de tools e execução isolada para teste |
| `GET/POST /v1/knowledge-bases` · `…/:id/documents` · `…/:id/search` | Bases, upload (PDF, DOCX, TXT, MD, CSV, JSON, HTML) e busca de teste |
| `GET /v1/runs` · `GET /v1/runs/:id` | Execuções (filtros `agent_id`, `status`, `from`, `to`) e passos |
| `DELETE /v1/sessions/:id/memory` | Limpa a memória (`:id` = id da sessão, ou o `session_id` do canal com `?agent_id=`) |
| `GET/PUT/DELETE /v1/secrets…` | Segredos do tenant (valores nunca são devolvidos) |
| `GET/PUT /v1/model-prices` · `GET /v1/stats` | Preço por modelo (custo das execuções) e painel de métricas |
| `GET/PATCH /v1/tenant` · `POST /v1/tenant/rotate-key` | Dados do tenant, mascaramento de PII e rotação da API key |

### Nome da tool = nome no prompt (como no n8n)

O `name` cadastrado na tool (snake_case) é exatamente o identificador que o modelo recebe. Cite-o no prompt do agente, por exemplo: *"Antes de ensinar um item, chame `consultar_base_sofia` com uma busca curta."* Modelos pequenos raramente usam uma tool que o prompt não cita pelo nome. No painel, o formulário do agente tem o botão **Inserir no prompt** e avisa quando o prompt cita uma tool não ligada ou quando uma tool ligada não é citada. Ao renomear uma tool, o `PATCH /v1/tools/:id` devolve `warnings` com os agentes cujo prompt ainda cita o nome antigo. O prompt nunca é alterado automaticamente. Em tools `mcp`, os nomes vêm do servidor MCP (`<nome>__<tool remota>` com `prefix`).

### Tipos de tool (`config`)

| Tipo | Config |
| --- | --- |
| `knowledge_base` | `kb_id`, `top_k` (5), `min_score` (0) |
| `http` | `method`, `url`, `headers`, `body_template`, `allowed_hosts` (obrigatório), `timeout_ms`. Templates: `{{args.campo}}` (argumento do modelo), `{{metadata.campo}}`, `{{secret:NOME}}` |
| `agent` | `agent_id`, `share_session` — chama outro agente como sub-rotina (ciclos e profundidade > 3 são bloqueados) |
| `mcp` | `url`, `auth: {type:'bearer', secret}`, `allow_tools`, `prefix` |
| `builtin` | `name`: `current_datetime`, `transfer_to_human`, `end_conversation` (as duas últimas aparecem em `actions` na resposta) |

## Modelos locais (Ollama) e desempenho

- Chat: `qwen3:8b` (recomendado na spec). Cada modelo deve passar no conjunto de perguntas antes de ir para um agente: tool calling varia entre modelos e versões do Ollama.
- Embeddings: `qwen3-embedding:0.6b`, 1024 dimensões (fixo na v1). Bases com embeddings de outro modelo precisam ser reprocessadas.
- O endereço do Ollama de cada agente fica em `model.base_url` (padrão: `OLLAMA_BASE_URL`). Trocar de Ollama local para uma GPU remota, ou para OpenAI/Anthropic/Google, é editar o agente.
- **`model.think`** (padrão `false`): o raciocínio do Qwen3 é caro. Medido neste projeto em CPU, sem GPU: um "olá" levou 33 s com thinking e 2 s sem. Só ligue se a qualidade exigir.
- **Sem GPU**, o `qwen3:8b` gera 4–5 tokens/s; uma execução com tool pode passar de 60 s. Use `qwen3:4b`, ou aumente `RUN_TIMEOUT_MS` (padrão 90 000) e o timeout do nó HTTP do n8n.

## Segurança

- Isolamento por tenant: `tenant_id` em todas as consultas da API **e** RLS ligado em todas as tabelas (segunda barreira no Supabase). Coberto por testes de isolamento.
- API keys guardadas só como hash; uma por tenant, com rotação (`POST /v1/tenant/rotate-key`).
- Segredos cifrados com AES-256-GCM (`SECRETS_KEY`); são injetados só no `execute` da tool e **nunca** entram no prompt, nos logs nem na resposta da tool (valores ecoados pela API de destino são redigidos).
- Tools `http`: só `allowed_hosts`; IPs privados/loopback/metadata de nuvem são bloqueados na hora da conexão (anti-SSRF e anti DNS-rebinding), redirecionamentos são revalidados. `HTTP_TOOL_ALLOW_PRIVATE=true` desliga o bloqueio — só em desenvolvimento.
- Resultado de tool é tratado como dado, não como instrução: a regra é anexada ao system prompt de todo agente.
- Limites por tenant: requisições/min, tokens/dia e teto de `max_steps` (operador, via `tenant:create`). `mask_pii` mascara CPF, e-mail e telefone em `runs`/`run_steps`.

## Observabilidade

`runs` guarda status, entrada, saída, tokens, custo e duração; `run_steps` guarda cada chamada de LLM e de tool com argumentos, resultado e latência; `runs.agent_version` liga a execução à versão do prompt. Retenção: `run_steps` 90 dias, `runs` 1 ano (job diário no pg-boss).

## Testes e avaliação

```bash
docker compose exec db psql -U orq -d orquestrador -c "create database orquestrador_test"   # uma vez
npm test            # unitários + integração (banco de teste; modelos falsos, não precisa de Ollama)
npm run typecheck
```

Critério de aceite da Fase 1 ("30 perguntas reais, igual ou melhor que o n8n; p95 ≤ n8n"): rode o conjunto contra o agente e preencha a coluna de avaliação do CSV.

```bash
ORQ_URL=http://localhost:3100 ORQ_API_KEY=orq_… npm run eval -- <agent_id> perguntas.json resultado.csv
```

## Trazer o agente Sofia (app antigo)

`npm run import:sofia -- --tenant "Minha empresa"` lê o prompt e o material de treinamento do app Sofia (Supabase, se o `../.env` tiver as chaves; senão SQLite/`agent-config.json`) e cria o agente, a base (re-embedada com Qwen) e a tool. `--force` recria; `--source sqlite|supabase` escolhe a origem.

## O que a spec pede e não está aqui

- **Aprovação humana de tools com efeito** (a spec diz "podem exigir"): não implementada. Use `allow_tools` no MCP e evite dar tools de envio/cancelamento a agentes que não devam executá-las.
- **Vercel Queues / deploy na Vercel**: só o caminho local/VPS com pg-boss está implementado (a ingestão e a limpeza usam a fila; o chat é síncrono). O `AgentRuntime` e o acesso a dados não dependem do ambiente.
- **OpenTelemetry/Langfuse** (opcional na v1) e **editor visual/versionamento/avaliações automáticas** (Fase 3): fora do escopo.
- Cache de agente: edições feitas por uma instância valem na hora nela e em até 30 s nas demais. O limite de requisições/min é por instância.
- Critérios de aceite de produção (2 semanas rodando um agente migrado, taxa de erro vs. n8n) dependem de uso real e não podem ser verificados aqui.
