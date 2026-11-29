import { isStepCount, ToolLoopAgent, type ModelMessage } from 'ai';
import { eq } from 'drizzle-orm';
import { config } from '../config';
import { db, schema } from '../db/client';
import { HttpError, notFound } from '../lib/errors';
import { maskPii } from '../lib/pii';
import { loadAgent } from './agent-store';
import { appendMessages, loadHistory } from './memory';
import { modelDeps, providerOptionsFor } from './models';
import { computeCost } from './pricing';
import { buildInstructions } from './prompts';
import { RunLogger } from './run-logger';
import { buildTools } from './tools/registry';
import type { RunAction, ToolContext } from './tools/types';
import { withSessionLock } from './locks';

export interface RunRequest {
  tenantId: string;
  agentId: string;
  /** Identificador da conversa no canal (telefone, id da Helena…). */
  sessionExternalId: string;
  message: string;
  metadata?: Record<string, unknown>;
  depth?: number;
  chain?: string[];
  parentRunId?: string;
  /** Se informado, a resposta é gerada em streaming e os pedaços de texto chegam por aqui. */
  onTextDelta?: (text: string) => void;
}

export interface RunResult {
  reply: string;
  runId: string;
  status: 'success' | 'error';
  usage: { tokens_in: number; tokens_out: number };
  actions: RunAction[];
  error?: string;
}

/** Interface estável do motor: se um dia for preciso LangGraph/checkpointing, troca-se só esta camada. */
export interface AgentRuntime {
  run(req: RunRequest): Promise<RunResult>;
}

const DEFAULT_FALLBACK = 'Desculpe, não consegui concluir sua solicitação agora. Pode tentar novamente?';

async function upsertSession(tenantId: string, agentId: string, externalId: string) {
  const [row] = await db.insert(schema.sessions).values({ tenantId, agentId, externalId })
    .onConflictDoUpdate({ target: [schema.sessions.agentId, schema.sessions.externalId], set: { externalId } })
    .returning();
  return row;
}

interface LoopOutcome {
  text: string;
  steps: any[];
  usage: { inputTokens?: number; outputTokens?: number };
}

async function runLoop(loop: ToolLoopAgent<any, any, any>, messages: ModelMessage[], abortSignal: AbortSignal, onStep: (s: any) => void, onTextDelta?: (t: string) => void): Promise<LoopOutcome> {
  if (!onTextDelta) {
    const r: any = await loop.generate({ messages, abortSignal, onStepFinish: onStep } as never);
    return { text: r.text, steps: r.steps, usage: r.totalUsage ?? r.usage ?? {} };
  }
  const s: any = await loop.stream({ messages, abortSignal, onStepFinish: onStep } as never);
  for await (const part of s.fullStream) {
    if (part.type === 'text-delta') onTextDelta(part.text ?? part.delta ?? part.textDelta ?? '');
    else if (part.type === 'error') throw part.error instanceof Error ? part.error : new Error(String(part.error));
  }
  return { text: await s.text, steps: await s.steps, usage: (await s.totalUsage) ?? {} };
}

async function execute(req: RunRequest, sessionId: string): Promise<RunResult> {
  const depth = req.depth ?? 0;
  const chain = req.chain ?? [];
  const { agent, tools: toolRows } = await loadAgent(req.tenantId, req.agentId);
  const [tenant] = await db.select().from(schema.tenants).where(eq(schema.tenants.id, req.tenantId));
  if (!tenant) throw notFound('Tenant');
  const settings = tenant.settings ?? {};
  const mask = (text: string) => (settings.mask_pii ? maskPii(text) : text);
  const metadata = req.metadata ?? {};

  const [run] = await db.insert(schema.runs).values({
    tenantId: req.tenantId, agentId: agent.id, agentVersion: agent.version, sessionId,
    parentRunId: req.parentRunId, status: 'running', input: mask(req.message),
  }).returning();

  const logger = new RunLogger(Boolean(settings.mask_pii));
  const actions: RunAction[] = [];
  const ctx: ToolContext = {
    tenantId: req.tenantId, runId: run.id, logger, depth, chain: [...chain, agent.id], metadata,
    externalSessionId: req.sessionExternalId, actions,
    runSubAgent: async ({ agentId, input, shareSession }) => {
      const sub = await runAgent({
        tenantId: req.tenantId, agentId, message: input, metadata, depth: depth + 1, chain: [...chain, agent.id], parentRunId: run.id,
        sessionExternalId: shareSession ? req.sessionExternalId : `sub:${run.id}`,
      });
      if (sub.status === 'error') throw new Error(sub.error ?? 'o sub-agente falhou');
      return sub.reply;
    },
  };

  const startedAt = performance.now();
  let built: Awaited<ReturnType<typeof buildTools>> | undefined;
  const usage = { tokens_in: 0, tokens_out: 0 };

  const finish = async (fields: Partial<typeof schema.runs.$inferInsert>) => {
    const cost = await computeCost(req.tenantId, agent.model.provider, agent.model.model, usage.tokens_in, usage.tokens_out).catch(() => null);
    await db.update(schema.runs).set({
      ...fields, tokensIn: usage.tokens_in, tokensOut: usage.tokens_out,
      costUsd: cost === null ? null : String(cost), finishedAt: new Date(),
    }).where(eq(schema.runs.id, run.id));
    await logger.flush(run.id).catch((e) => console.error('[runs] falha ao gravar passos:', e.message));
  };

  try {
    built = await buildTools(toolRows, ctx);
    const history = await loadHistory(sessionId, agent.memory.size);
    const userMessage: ModelMessage = { role: 'user', content: req.message };
    const maxSteps = Math.min(agent.maxSteps, settings.max_steps_cap ?? agent.maxSteps);

    const loop = new ToolLoopAgent({
      model: await modelDeps.languageModel(agent.model, req.tenantId),
      instructions: buildInstructions(agent.systemPrompt, metadata, built.hasKnowledge),
      tools: built.tools,
      stopWhen: isStepCount(maxSteps),
      temperature: agent.model.temperature,
      maxOutputTokens: agent.model.max_tokens,
      providerOptions: providerOptionsFor(agent.model),
    } as never);

    const outcome = await runLoop(
      loop, [...history, userMessage], AbortSignal.timeout(config.RUN_TIMEOUT_MS),
      (step) => logger.addLlm({
        name: agent.model.model,
        input: { messages: history.length + 1 },
        output: { text: step.text, finish_reason: step.finishReason, tool_calls: (step.toolCalls ?? []).map((c: any) => ({ name: c.toolName, input: c.input })) },
        tokensIn: step.usage?.inputTokens, tokensOut: step.usage?.outputTokens, latencyMs: step.performance?.responseTimeMs,
      }),
      req.onTextDelta,
    );

    usage.tokens_in = outcome.usage.inputTokens ?? 0;
    usage.tokens_out = outcome.usage.outputTokens ?? 0;

    const last = outcome.steps.at(-1);
    if (last?.finishReason === 'tool-calls') {
      // Estourou max_steps: o modelo ainda queria chamar tools. Encerra com erro e devolve a resposta de fallback.
      const reply = agent.fallbackReply || DEFAULT_FALLBACK;
      await appendMessages(sessionId, [userMessage, { role: 'assistant', content: reply }]);
      await finish({ status: 'error', output: mask(reply), error: `max_steps (${maxSteps}) excedido` });
      return { reply, runId: run.id, status: 'error', usage, actions, error: 'max_steps_exceeded' };
    }

    const reply = outcome.text?.trim() || agent.fallbackReply || DEFAULT_FALLBACK;
    const produced: ModelMessage[] = outcome.steps.flatMap((s: any) => s.response.messages as ModelMessage[]);
    await appendMessages(sessionId, [userMessage, ...produced]);
    await finish({ status: 'success', output: mask(reply) });
    return { reply, runId: run.id, status: 'success', usage, actions };
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    const message = timedOut ? `tempo limite da execução excedido (${config.RUN_TIMEOUT_MS} ms)` : err instanceof Error ? err.message : String(err);
    // A chamada ao modelo que não terminou (timeout, Ollama fora do ar…) nunca dispara o evento de "passo concluído";
    // sem este registro a execução ficaria sem nenhum passo para auditar.
    logger.addLlm({ name: agent.model.model, input: { messages: 'em andamento quando falhou' }, output: null, latencyMs: performance.now() - startedAt, error: message });
    await finish({ status: 'error', error: message });
    console.error(`[run ${run.id}] falhou após ${Math.round(performance.now() - startedAt)} ms:`, message);
    throw new HttpError(502, 'run_failed', message, { run_id: run.id });
  } finally {
    await built?.close();
  }
}

export async function runAgent(req: RunRequest): Promise<RunResult> {
  const depth = req.depth ?? 0;
  if (depth > config.MAX_SUBAGENT_DEPTH) throw new HttpError(400, 'max_depth', `profundidade máxima de sub-agentes (${config.MAX_SUBAGENT_DEPTH}) excedida`);
  if (req.chain?.includes(req.agentId)) throw new HttpError(400, 'agent_cycle', 'ciclo detectado: um agente não pode chamar a si mesmo, direta ou indiretamente');

  await loadAgent(req.tenantId, req.agentId); // 404/409 antes de criar sessão
  const session = await upsertSession(req.tenantId, req.agentId, req.sessionExternalId);
  return withSessionLock(session.id, () => execute(req, session.id));
}

export const agentRuntime: AgentRuntime = { run: runAgent };
