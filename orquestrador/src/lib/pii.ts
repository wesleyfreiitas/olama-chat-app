// Mascaramento de dados pessoais nos logs (CPF, telefone, e-mail). Só afeta o que é gravado em runs/run_steps.
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const CPF = /\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g;
const PHONE = /(?<!\d)(?:\+?55[\s-]?)?\(?\d{2}\)?[\s-]?9?\d{4}[\s-]?\d{4}(?!\d)/g;

export function maskPii(text: string): string {
  return text.replace(EMAIL, '[email]').replace(CPF, '[cpf]').replace(PHONE, '[telefone]');
}

/** Aplica maskPii em todas as strings de um valor JSON. */
export function maskDeep<T>(value: T): T {
  if (typeof value === 'string') return maskPii(value) as T;
  if (Array.isArray(value)) return value.map(maskDeep) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, maskDeep(v)])) as T;
  }
  return value;
}
