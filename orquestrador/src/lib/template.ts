/**
 * Templates de tools http e de system prompt.
 *   {{args.campo}}      argumento enviado pelo modelo (aceita caminho: args.a.b)
 *   {{metadata.campo}}  metadata da requisição de chat
 *   {{secret:NOME}}     segredo do tenant (só nas tools http; nunca chega ao modelo)
 *   {{now}}             data/hora atual em ISO
 * Valores ausentes viram string vazia.
 */
export type TemplateMode = 'raw' | 'url' | 'json';

export interface TemplateContext {
  args?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  secrets?: Record<string, string>;
  now?: Date;
}

const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_.:\-]+)\s*\}\}/g;

function lookup(path: string, root: unknown): unknown {
  let cur: unknown = root;
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function encode(value: unknown, mode: TemplateMode): string {
  if (value === undefined || value === null) return '';
  const isString = typeof value === 'string';
  const text = isString ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
  if (mode === 'url') return encodeURIComponent(text);
  // json: strings são escapadas para ficarem dentro de aspas; objetos/arrays entram como JSON cru.
  if (mode === 'json') return isString ? JSON.stringify(text).slice(1, -1) : text;
  return text;
}

export function renderTemplate(template: string, ctx: TemplateContext, mode: TemplateMode = 'raw'): string {
  return template.replace(PLACEHOLDER, (_m, key: string) => {
    if (key.startsWith('secret:')) {
      const name = key.slice('secret:'.length);
      const value = ctx.secrets?.[name];
      if (value === undefined) throw new Error(`segredo "${name}" não encontrado`);
      return encode(value, mode);
    }
    if (key === 'now') return (ctx.now ?? new Date()).toISOString();
    if (key.startsWith('args.')) return encode(lookup(key.slice(5), ctx.args), mode);
    if (key.startsWith('metadata.')) return encode(lookup(key.slice(9), ctx.metadata), mode);
    return '';
  });
}

/** Nomes de segredos referenciados em um ou mais templates. */
export function referencedSecrets(...templates: Array<string | undefined>): string[] {
  const names = new Set<string>();
  for (const t of templates) {
    if (!t) continue;
    for (const m of t.matchAll(PLACEHOLDER)) if (m[1].startsWith('secret:')) names.add(m[1].slice(7));
  }
  return [...names];
}
