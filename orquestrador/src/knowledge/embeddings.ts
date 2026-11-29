import { embedMany } from 'ai';
import { modelDeps } from '../runtime/models';

export const EMBEDDING_DIMENSIONS = 1024;

/** Gera embeddings em lote. O mesmo modelo deve ser usado na ingestão e na consulta de uma base. */
export async function embedTexts(modelName: string, values: string[]): Promise<number[][]> {
  if (!values.length) return [];
  const { embeddings } = await embedMany({ model: modelDeps.embeddingModel(modelName), values, maxRetries: 2 });
  for (const e of embeddings) {
    if (e.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(`o modelo "${modelName}" gerou vetores de ${e.length} dimensões; a v1 exige ${EMBEDDING_DIMENSIONS}`);
    }
  }
  return embeddings;
}

export const toVectorLiteral = (v: number[]) => `[${v.join(',')}]`;
