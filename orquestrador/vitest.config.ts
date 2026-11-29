import { defineConfig } from 'vitest/config';

// Os testes de integração usam um banco separado (orquestrador_test) do Postgres do Compose,
// com modelos de linguagem/embedding falsos: não precisam do Ollama.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
    globalSetup: ['tests/global-setup.ts'],
    env: {
      NODE_ENV: 'test',
      TEST_DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://orq:orq@localhost:5435/orquestrador_test',
      SECRETS_KEY: 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=',
      HTTP_TOOL_ALLOW_PRIVATE: 'true',
      QUEUE_WORKER: 'false',
      RUN_TIMEOUT_MS: '20000',
      TOOL_TIMEOUT_MS: '3000',
    },
  },
});
