import { and, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { config } from '../../config';
import { db, schema } from '../../db/client';
import { EMBEDDING_DIMENSIONS } from '../../knowledge/embeddings';
import { searchKnowledgeBase } from '../../knowledge/search';
import { badRequest, HttpError, notFound } from '../../lib/errors';
import { kbCreateSchema, kbSearchSchema, kbTextDocumentSchema } from '../../schemas';
import { enqueueIngestion } from '../../queue/queue';
import type { AppEnv } from '../auth';
import { serializeDocument, serializeKb } from '../serialize';
import { validate } from '../validate';

export const knowledgeRoutes = new Hono<AppEnv>();

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

async function getKb(tenantId: string, id: string) {
  const [kb] = await db.select().from(schema.knowledgeBases)
    .where(and(eq(schema.knowledgeBases.id, id), eq(schema.knowledgeBases.tenantId, tenantId)));
  if (!kb) throw notFound('Base de conhecimento');
  return kb;
}

const documentColumns = {
  id: schema.kbDocuments.id, kbId: schema.kbDocuments.kbId, name: schema.kbDocuments.name, mime: schema.kbDocuments.mime,
  status: schema.kbDocuments.status, error: schema.kbDocuments.error, chunkCount: schema.kbDocuments.chunkCount,
  createdAt: schema.kbDocuments.createdAt, updatedAt: schema.kbDocuments.updatedAt, tenantId: schema.kbDocuments.tenantId,
};

knowledgeRoutes.get('/knowledge-bases', async (c) => {
  const rows = await db.select().from(schema.knowledgeBases)
    .where(eq(schema.knowledgeBases.tenantId, c.get('tenant').id)).orderBy(desc(schema.knowledgeBases.createdAt));
  return c.json({ knowledge_bases: rows.map(serializeKb) });
});

knowledgeRoutes.post('/knowledge-bases', validate('json', kbCreateSchema), async (c) => {
  const body = c.req.valid('json');
  const [kb] = await db.insert(schema.knowledgeBases).values({
    tenantId: c.get('tenant').id, name: body.name, embeddingModel: body.embedding_model ?? config.DEFAULT_EMBEDDING_MODEL, dimensions: EMBEDDING_DIMENSIONS,
  }).returning();
  return c.json(serializeKb(kb), 201);
});

knowledgeRoutes.get('/knowledge-bases/:id', async (c) => {
  const tenant = c.get('tenant');
  const kb = await getKb(tenant.id, c.req.param('id'));
  const docs = await db.select(documentColumns).from(schema.kbDocuments).where(eq(schema.kbDocuments.kbId, kb.id)).orderBy(desc(schema.kbDocuments.createdAt));
  return c.json({ ...serializeKb(kb), documents: docs.map(serializeDocument) });
});

knowledgeRoutes.delete('/knowledge-bases/:id', async (c) => {
  const kb = await getKb(c.get('tenant').id, c.req.param('id'));
  await db.delete(schema.knowledgeBases).where(eq(schema.knowledgeBases.id, kb.id));
  return c.json({ ok: true });
});

knowledgeRoutes.get('/knowledge-bases/:id/documents', async (c) => {
  const kb = await getKb(c.get('tenant').id, c.req.param('id'));
  const docs = await db.select(documentColumns).from(schema.kbDocuments).where(eq(schema.kbDocuments.kbId, kb.id)).orderBy(desc(schema.kbDocuments.createdAt));
  return c.json({ documents: docs.map(serializeDocument) });
});

// Upload multipart (campo "file") ou JSON { name, text }. A ingestão roda na fila; consulte o status do documento.
knowledgeRoutes.post('/knowledge-bases/:id/documents', async (c) => {
  const tenant = c.get('tenant');
  const kb = await getKb(tenant.id, c.req.param('id'));

  let name: string; let mime: string | null; let raw: Buffer;
  if ((c.req.header('content-type') ?? '').includes('multipart/form-data')) {
    const form = await c.req.parseBody();
    const file = form.file;
    if (!(file instanceof File)) throw badRequest('envie o arquivo no campo "file"');
    if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, 'too_large', 'arquivo acima de 20 MB');
    name = typeof form.name === 'string' && form.name ? form.name : file.name;
    mime = file.type || null;
    raw = Buffer.from(await file.arrayBuffer());
  } else {
    const parsed = kbTextDocumentSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw badRequest('envie multipart com "file" ou JSON { "name", "text" }');
    name = parsed.data.name; mime = 'text/plain'; raw = Buffer.from(parsed.data.text, 'utf8');
    if (raw.length > MAX_UPLOAD_BYTES) throw new HttpError(413, 'too_large', 'texto acima de 20 MB');
  }

  const [doc] = await db.insert(schema.kbDocuments).values({ kbId: kb.id, tenantId: tenant.id, name, mime, raw, status: 'pending' }).returning();
  await enqueueIngestion(doc.id);
  return c.json(serializeDocument(doc), 202);
});

knowledgeRoutes.get('/knowledge-bases/:id/documents/:docId', async (c) => {
  const kb = await getKb(c.get('tenant').id, c.req.param('id'));
  const [doc] = await db.select(documentColumns).from(schema.kbDocuments)
    .where(and(eq(schema.kbDocuments.id, c.req.param('docId')), eq(schema.kbDocuments.kbId, kb.id)));
  if (!doc) throw notFound('Documento');
  return c.json(serializeDocument(doc));
});

knowledgeRoutes.delete('/knowledge-bases/:id/documents/:docId', async (c) => {
  const kb = await getKb(c.get('tenant').id, c.req.param('id'));
  const deleted = await db.delete(schema.kbDocuments)
    .where(and(eq(schema.kbDocuments.id, c.req.param('docId')), eq(schema.kbDocuments.kbId, kb.id))).returning({ id: schema.kbDocuments.id });
  if (!deleted.length) throw notFound('Documento');
  return c.json({ ok: true });
});

// Busca de teste, sem passar pelo agente.
knowledgeRoutes.post('/knowledge-bases/:id/search', validate('json', kbSearchSchema), async (c) => {
  const tenant = c.get('tenant');
  const kb = await getKb(tenant.id, c.req.param('id'));
  const body = c.req.valid('json');
  const results = await searchKnowledgeBase({ tenantId: tenant.id, kbId: kb.id, query: body.query, topK: body.top_k });
  return c.json({ results });
});
