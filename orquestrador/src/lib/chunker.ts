// Divisão de texto em chunks para a base de conhecimento.
// Tokens são estimados em ~4 caracteres (suficiente para dimensionar; o limite real do modelo de embedding é bem maior).
const CHARS_PER_TOKEN = 4;

export interface ChunkOptions {
  maxTokens?: number;
  overlapTokens?: number;
}

/** Divide por parágrafos/frases respeitando o tamanho máximo, com sobreposição entre chunks vizinhos. */
export function chunkText(input: string, opts: ChunkOptions = {}): string[] {
  const max = (opts.maxTokens ?? 800) * CHARS_PER_TOKEN;
  const overlap = Math.min((opts.overlapTokens ?? 100) * CHARS_PER_TOKEN, Math.floor(max / 2));
  const text = input.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!text) return [];

  const pieces: string[] = [];
  for (const paragraph of text.split(/\n{2,}/)) {
    if (paragraph.length <= max) { pieces.push(paragraph); continue; }
    for (const sentence of paragraph.split(/(?<=[.!?])\s+/)) {
      if (sentence.length <= max) { pieces.push(sentence); continue; }
      for (let i = 0; i < sentence.length; i += max) pieces.push(sentence.slice(i, i + max));
    }
  }

  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces) {
    const joined = current ? `${current}\n\n${piece}` : piece;
    if (joined.length <= max) { current = joined; continue; }
    if (current) chunks.push(current);
    const tail = current && overlap > 0 ? overlapTail(current, overlap) : '';
    current = tail && (tail.length + piece.length + 2) <= max ? `${tail}\n\n${piece}` : piece;
  }
  if (current) chunks.push(current);
  return chunks;
}

function overlapTail(text: string, size: number): string {
  if (text.length <= size) return text;
  const tail = text.slice(-size);
  const space = tail.indexOf(' ');
  return (space > 0 && space < size / 2 ? tail.slice(space + 1) : tail).trim();
}
