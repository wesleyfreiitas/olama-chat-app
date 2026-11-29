import { config } from '../../config';
import type { ToolContext } from './types';

type Execute = (input: any, options: { abortSignal?: AbortSignal; [k: string]: unknown }) => Promise<unknown>;

function rejectOnAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const fail = () => reject(new Error(signal.reason instanceof Error && signal.reason.name === 'TimeoutError'
      ? `tempo limite da tool excedido (${config.TOOL_TIMEOUT_MS} ms)` : 'execução cancelada'));
    if (signal.aborted) fail(); else signal.addEventListener('abort', fail, { once: true });
  });
}

/**
 * Envolve o `execute` de uma tool: aplica timeout, mede latência, registra o passo em run_steps e
 * converte exceções em resultado — o erro volta ao modelo como resposta da tool e não derruba a execução.
 */
export function instrument(ctx: ToolContext, name: string, execute: Execute): Execute {
  return async (input, options) => {
    const started = performance.now();
    const signals = [AbortSignal.timeout(config.TOOL_TIMEOUT_MS)];
    if (options?.abortSignal) signals.push(options.abortSignal);
    const signal = AbortSignal.any(signals);
    try {
      const output = await Promise.race([execute(input, { ...options, abortSignal: signal }), rejectOnAbort(signal)]);
      ctx.logger.addTool({ name, input, output, latencyMs: performance.now() - started });
      return output;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ctx.logger.addTool({ name, input, output: null, latencyMs: performance.now() - started, error: message });
      return { error: message };
    }
  };
}
