import { db, schema } from '../db/client';
import { maskDeep } from '../lib/pii';

const MAX_JSON_CHARS = 8_000;

/** Limita o tamanho de entradas/saídas gravadas em run_steps. */
export function clip(value: unknown): unknown {
  if (value === undefined) return null;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (text === undefined || text.length <= MAX_JSON_CHARS) return value;
  return { truncated: true, chars: text.length, preview: text.slice(0, MAX_JSON_CHARS) };
}

interface StepRow {
  kind: 'llm' | 'tool';
  name: string;
  input: unknown;
  output: unknown;
  tokensIn?: number;
  tokensOut?: number;
  latencyMs?: number;
  error?: string;
}

/**
 * Acumula os passos de uma execução e grava tudo de uma vez ao final (também em caso de erro).
 * As tools executam antes do evento "passo concluído" do SDK, então ficam pendentes até o
 * passo de LLM correspondente chegar; assim a ordem gravada é: LLM → suas tools → próximo LLM.
 */
export class RunLogger {
  private rows: StepRow[] = [];
  private pendingTools: StepRow[] = [];

  constructor(private readonly maskPii: boolean) {}

  addTool(row: Omit<StepRow, 'kind'>) {
    this.pendingTools.push({ ...row, kind: 'tool' });
  }

  addLlm(row: Omit<StepRow, 'kind'>) {
    this.rows.push({ ...row, kind: 'llm' });
    this.rows.push(...this.pendingTools);
    this.pendingTools = [];
  }

  async flush(runId: string) {
    this.rows.push(...this.pendingTools);
    this.pendingTools = [];
    if (!this.rows.length) return;
    const values = this.rows.map((r, idx) => {
      const input = clip(r.input);
      const output = clip(r.output);
      return {
        runId, idx, kind: r.kind, name: r.name,
        input: this.maskPii ? maskDeep(input) : input,
        output: this.maskPii ? maskDeep(output) : output,
        tokensIn: r.tokensIn, tokensOut: r.tokensOut,
        latencyMs: r.latencyMs === undefined ? undefined : Math.round(r.latencyMs),
        error: r.error,
      };
    });
    await db.insert(schema.runSteps).values(values);
  }
}
