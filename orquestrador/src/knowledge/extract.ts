import mammoth from 'mammoth';
import { extractText as pdfExtractText, getDocumentProxy } from 'unpdf';

export interface Section {
  text: string;
  /** Página de origem (só PDF), gravada em kb_chunks.metadata. */
  page?: number;
}

const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'csv', 'json', 'log']);

const extension = (name: string) => name.toLowerCase().split('.').pop() ?? '';

function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|tr|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ');
}

/** Extrai texto de PDF, DOCX, TXT/MD/CSV/JSON e HTML. PDFs sem camada de texto (escaneados) não têm OCR. */
export async function extractSections(data: Buffer, name: string, mime?: string | null): Promise<Section[]> {
  const ext = extension(name);
  if (ext === 'pdf' || mime === 'application/pdf') {
    const pdf = await getDocumentProxy(new Uint8Array(data));
    const { text } = await pdfExtractText(pdf, { mergePages: false });
    const sections = text.map((t, i) => ({ text: t.trim(), page: i + 1 })).filter((s) => s.text);
    if (!sections.length) throw new Error('o PDF não tem texto extraível (PDFs escaneados exigem OCR, que não é suportado)');
    return sections;
  }
  if (ext === 'docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    const { value } = await mammoth.extractRawText({ buffer: data });
    return value.trim() ? [{ text: value }] : [];
  }
  if (ext === 'html' || ext === 'htm' || mime === 'text/html') return [{ text: stripHtml(data.toString('utf8')) }];
  if (TEXT_EXTENSIONS.has(ext) || mime?.startsWith('text/') || mime === 'application/json' || !ext) return [{ text: data.toString('utf8') }];
  throw new Error(`formato não suportado: .${ext} (use PDF, DOCX, TXT, MD, CSV, JSON ou HTML)`);
}
