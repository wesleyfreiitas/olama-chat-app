import { and, eq, sql } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { notFound } from '../lib/errors';
import { embedTexts, toVectorLiteral } from './embeddings';

export interface SearchHit {
  content: string;
  metadata: Record<string, unknown>;
  score: number;
}

/** Busca por similaridade de cosseno numa base do tenant. A base é validada contra o tenant antes de qualquer consulta. */
export async function searchKnowledgeBase(params: {
  tenantId: string; kbId: string; query: string; topK?: number; minScore?: number;
}): Promise<SearchHit[]> {
  const [kb] = await db.select().from(schema.knowledgeBases)
    .where(and(eq(schema.knowledgeBases.id, params.kbId), eq(schema.knowledgeBases.tenantId, params.tenantId)));
  if (!kb) throw notFound('Base de conhecimento');

  const [vector] = await embedTexts(kb.embeddingModel, [params.query]);
  const literal = toVectorLiteral(vector);
  const rows = await db.execute<{ content: string; metadata: Record<string, unknown>; score: number }>(sql`
    select content, metadata, 1 - (embedding <=> ${literal}::vector) as score
    from kb_chunks
    where kb_id = ${params.kbId}
    order by embedding <=> ${literal}::vector
    limit ${params.topK ?? 5}`);

  return rows.rows
    .map((r) => ({ content: r.content, metadata: r.metadata ?? {}, score: Number(r.score) }))
    .filter((r) => r.score >= (params.minScore ?? 0));
}
