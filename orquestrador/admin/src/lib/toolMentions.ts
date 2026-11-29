// O nome cadastrado na tool é o identificador que o modelo vê (como no n8n): o prompt deve citá-lo exatamente.
// Função pura, usada pelo formulário do agente para avisar quando o prompt e as tools ligadas não batem.

export interface ToolRef { id: string; name: string; type: string }

export interface ToolMentionReport {
  /** Tools do tenant citadas no prompt mas não ligadas ao agente: o modelo não as recebe. */
  citedNotLinked: ToolRef[];
  /** Tools ligadas que o prompt não cita (MCP fica de fora: os nomes vêm do servidor). */
  linkedNotCited: ToolRef[];
}

/** O nome aparece como palavra inteira? Os nomes são snake_case, então `_` conta como parte da palavra. */
export function mentionsName(prompt: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9_])${escaped}(?![A-Za-z0-9_])`).test(prompt);
}

export function checkToolMentions(prompt: string, linkedIds: string[], allTools: ToolRef[]): ToolMentionReport {
  const linked = new Set(linkedIds);
  return {
    citedNotLinked: allTools.filter((t) => !linked.has(t.id) && mentionsName(prompt, t.name)),
    linkedNotCited: allTools.filter((t) => linked.has(t.id) && t.type !== 'mcp' && !mentionsName(prompt, t.name)),
  };
}
