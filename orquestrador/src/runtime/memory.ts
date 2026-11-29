import type { ModelMessage } from 'ai';
import { desc, eq } from 'drizzle-orm';
import { db, schema } from '../db/client';

/**
 * A janela corta por quantidade de linhas, então pode começar no meio de uma troca
 * (ex.: um resultado de tool sem a chamada correspondente), o que os provedores rejeitam.
 * Descartamos tudo até a primeira mensagem do usuário.
 */
export function trimHistory(messages: ModelMessage[]): ModelMessage[] {
  const first = messages.findIndex((m) => m.role === 'user');
  return first === -1 ? [] : messages.slice(first);
}

export async function loadHistory(sessionId: string, size: number): Promise<ModelMessage[]> {
  if (size <= 0) return [];
  const rows = await db.select({ content: schema.messages.content }).from(schema.messages)
    .where(eq(schema.messages.sessionId, sessionId))
    .orderBy(desc(schema.messages.id))
    .limit(size);
  return trimHistory(rows.reverse().map((r) => r.content as ModelMessage));
}

export async function appendMessages(sessionId: string, messages: ModelMessage[]): Promise<void> {
  if (!messages.length) return;
  await db.insert(schema.messages).values(messages.map((m) => ({ sessionId, role: m.role, content: m })));
}

export async function clearMemory(sessionId: string): Promise<number> {
  const deleted = await db.delete(schema.messages).where(eq(schema.messages.sessionId, sessionId)).returning({ id: schema.messages.id });
  return deleted.length;
}
