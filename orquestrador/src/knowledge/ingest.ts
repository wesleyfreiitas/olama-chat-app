import { eq } from 'drizzle-orm';
import { db, schema } from '../db/client';
import { chunkText } from '../lib/chunker';
import { embedTexts } from './embeddings';
import { extractSections } from './extract';

const EMBED_BATCH = 16;

/**
 * Processa um documento enviado: extrai texto → divide em chunks → gera embeddings em lote → grava em kb_chunks.
 * Idempotente: reprocessar apaga os chunks anteriores do documento. Roda no worker da fila, fora do request.
 */
export async function processDocument(documentId: string): Promise<void> {
  const [doc] = await db.select().from(schema.kbDocuments).where(eq(schema.kbDocuments.id, documentId));
  if (!doc) return;
  const [kb] = await db.select().from(schema.knowledgeBases).where(eq(schema.knowledgeBases.id, doc.kbId));
  if (!kb) return;

  await db.update(schema.kbDocuments).set({ status: 'processing', error: null, updatedAt: new Date() }).where(eq(schema.kbDocuments.id, doc.id));
  try {
    if (!doc.raw) throw new Error('arquivo original não está mais disponível para reprocessar');
    const sections = await extractSections(doc.raw, doc.name, doc.mime);
    const chunks = sections.flatMap((s) =>
      chunkText(s.text).map((content) => ({ content, metadata: { source: doc.name, ...(s.page ? { page: s.page } : {}) } })));
    if (!chunks.length) throw new Error('o documento não tem texto');

    await db.delete(schema.kbChunks).where(eq(schema.kbChunks.documentId, doc.id));
    for (let i = 0; i < chunks.length; i += EMBED_BATCH) {
      const batch = chunks.slice(i, i + EMBED_BATCH);
      const vectors = await embedTexts(kb.embeddingModel, batch.map((c) => c.content));
      await db.insert(schema.kbChunks).values(batch.map((c, j) => ({
        kbId: kb.id, documentId: doc.id, content: c.content, metadata: c.metadata, embedding: vectors[j],
      })));
    }
    await db.update(schema.kbDocuments)
      .set({ status: 'ready', chunkCount: chunks.length, raw: null, error: null, updatedAt: new Date() })
      .where(eq(schema.kbDocuments.id, doc.id));
  } catch (err) {
    await db.update(schema.kbDocuments)
      .set({ status: 'error', error: (err as Error).message, updatedAt: new Date() })
      .where(eq(schema.kbDocuments.id, doc.id));
    throw err;
  }
}
