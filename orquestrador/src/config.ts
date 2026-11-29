import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { z } from 'zod';

export const rootDir = fileURLToPath(new URL('..', import.meta.url));

// Carrega .env sem sobrescrever variáveis já definidas no processo.
function loadDotEnv() {
  try {
    const text = readFileSync(join(rootDir, '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch {
    /* sem .env: usa só o ambiente */
  }
}
loadDotEnv();

const bool = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');
const num = (def: number) => z.coerce.number().int().positive().default(def);

const schema = z.object({
  PORT: num(3100),
  DATABASE_URL: z.string().default('postgres://orq:orq@localhost:5435/orquestrador'),
  SECRETS_KEY: z.string().default(''),
  OLLAMA_BASE_URL: z.string().default('http://localhost:11434'),
  DEFAULT_EMBEDDING_MODEL: z.string().default('qwen3-embedding:0.6b'),
  OPENAI_API_KEY: z.string().default(''),
  ANTHROPIC_API_KEY: z.string().default(''),
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().default(''),
  RUN_TIMEOUT_MS: num(90_000),
  TOOL_TIMEOUT_MS: num(20_000),
  MAX_SUBAGENT_DEPTH: num(3),
  HTTP_TOOL_ALLOW_PRIVATE: bool,
  QUEUE_WORKER: z.enum(['true', 'false']).default('true').transform((v) => v === 'true'),
});

export const config = schema.parse(process.env);
export type Config = typeof config;
