# Integração com o n8n

O Orquestrador substitui **só o nó AI Agent** (e seus sub-nós: modelo, memória, tools). O resto do fluxo continua no n8n: receber a mensagem da Helena, juntar mensagens picadas (debounce), enviar a resposta ao cliente e as demais integrações.

```
Antes:  Webhook → juntar mensagens → [AI Agent + Chat Model + Memory + Tools] → enviar resposta
Depois: Webhook → juntar mensagens → [HTTP Request → Orquestrador]            → enviar resposta
```

## Nó HTTP Request

| Campo | Valor |
| --- | --- |
| Method | `POST` |
| URL | `https://SEU-ORQUESTRADOR/v1/agents/<ID_DO_AGENTE>/chat` |
| Authentication | Generic Credential Type → Header Auth: `Authorization` = `Bearer orq_…` |
| Send Body | JSON |
| Timeout | **120000 ms** (maior que `RUN_TIMEOUT_MS`, padrão 90 s, para o n8n não desistir antes do Orquestrador) |

Corpo (expressões do n8n):

```json
{
  "session_id": "{{ $json.contact.number }}",
  "message": "{{ $json.mensagem_agrupada }}",
  "metadata": {
    "channel": "helena",
    "contact_name": "{{ $json.contact.name }}"
  }
}
```

- **`session_id`**: identifica a conversa. Use algo estável por contato (telefone ou id da conversa na Helena). É ele que liga as mensagens à memória e à trava de sessão.
- **`message`**: o texto **já agrupado** pelo n8n. O debounce de mensagens picadas é responsabilidade do canal de entrada, não do runtime.
- **`metadata`**: fica disponível no prompt do agente como `{{metadata.contact_name}}`, `{{metadata.channel}}` etc. (equivalente às expressões do n8n). Cadastre o prompt no Orquestrador (`PATCH /v1/agents/:id`), não mais no n8n.

## Resposta

```json
{
  "reply": "O Uppchannel+ custa …",
  "run_id": "b21e…",
  "usage": { "tokens_in": 2140, "tokens_out": 180 },
  "actions": [{ "type": "transfer_to_human", "reason": "cliente pediu atendente" }]
}
```

Use o campo **`reply`** no nó seguinte (enviar mensagem ao cliente).

| Caso | Como chega | O que fazer no n8n |
| --- | --- | --- |
| Sucesso | `200` com `reply` | Enviar `reply` ao cliente |
| Agente pediu transferência/encerramento | `200` com `actions` (só aparece quando há ação) | Um nó **IF** em `{{ $json.actions }}` → transferir para humano / concluir a conversa na Helena |
| Estourou o limite de passos | `200` com `status: "error"`, `error: "max_steps_exceeded"` e `reply` = resposta de fallback do agente | Enviar o `reply` normalmente (já é a mensagem de fallback); opcionalmente alertar |
| Modelo/infra falhou | `502` com `{"error":{"code":"run_failed","message":…,"run_id":…}}` | Ligar **Retry On Fail** (2–3 tentativas, 5 s) e, esgotando, cair em fallback/humano |
| Limite do tenant | `429` (`rate_limited` ou `token_budget_exceeded`) | Aguardar e tentar de novo, ou avisar o time |
| Conversa ocupada | `429` `session_busy` (espera de 2 min pela trava) | Raro; tentar de novo |
| Chave inválida | `401` | Corrigir a credencial |

Mensagens da **mesma conversa** enviadas ao mesmo tempo são respondidas **uma de cada vez, na ordem** (trava por sessão), cada uma já enxergando as anteriores — não é preciso serializar no n8n.

## Migrando um agente existente do n8n

1. Crie as **bases de conhecimento** (`POST /v1/knowledge-bases`) e envie os documentos (`POST /v1/knowledge-bases/:id/documents`). Os embeddings antigos (OpenAI) **não** servem: o Orquestrador reprocessa com `qwen3-embedding:0.6b`, e vetores de modelos diferentes não são comparáveis.
2. Crie as **tools** (`knowledge_base`, `http`, `mcp`…): a descrição da tool é o que faz o modelo decidir quando usá-la — copie a do n8n. Segredos (tokens de API) entram em `PUT /v1/secrets/NOME` e são referenciados como `{{secret:NOME}}` na tool.
3. Crie o **agente** com o mesmo system prompt, modelo e tamanho de janela de memória (o "Context Window Length" do n8n → `memory.size`).
4. Rode o conjunto de perguntas reais contra o agente novo e compare com o n8n: `npm run eval -- <agent_id> perguntas.json` (veja o README).
5. Troque o nó AI Agent pelo nó HTTP Request acima e mantenha o fluxo antigo desativado (não apagado) por alguns dias.

## MCP da Helena

Para expor as ferramentas do MCP da Helena ao agente, crie uma tool `mcp`:

```json
{
  "type": "mcp",
  "name": "helena",
  "description": "Ações no CRM da Helena (contatos, conversas, cards).",
  "config": {
    "url": "https://URL-DO-MCP-DA-HELENA/mcp",
    "auth": { "type": "bearer", "secret": "HELENA_TOKEN" },
    "allow_tools": ["buscar_contato", "salvar_nota_interna"]
  }
}
```

Use sempre `allow_tools` para liberar só o necessário: as tools com efeito (enviar mensagem, transferir, cancelar) ficam fora, a menos que o agente realmente deva executá-las. Os nomes chegam ao modelo com o prefixo da tool (`helena__buscar_contato`).
