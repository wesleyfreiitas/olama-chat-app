import type { RunLogger } from '../run-logger';

export interface RunAction {
  type: 'transfer_to_human' | 'end_conversation';
  reason?: string;
}

/** Contexto de uma execução, compartilhado por todas as tools dela. */
export interface ToolContext {
  tenantId: string;
  runId: string;
  logger: RunLogger;
  depth: number;
  /** Agentes já na pilha de chamadas (evita A → B → A). */
  chain: string[];
  metadata: Record<string, unknown>;
  externalSessionId: string;
  actions: RunAction[];
  runSubAgent(args: { agentId: string; input: string; shareSession: boolean }): Promise<string>;
}
