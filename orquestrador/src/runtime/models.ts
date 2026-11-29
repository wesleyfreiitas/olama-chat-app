import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import type { EmbeddingModel, LanguageModel } from 'ai';
import { createOllama } from 'ollama-ai-provider-v2';
import { config } from '../config';
import type { AgentModel } from '../schemas';
import { getSecretValue } from './secrets';

/** Ollama espera a URL base da API (…/api). Aceita o endereço do servidor com ou sem o sufixo. */
export function ollamaApiUrl(base: string = config.OLLAMA_BASE_URL): string {
  const clean = base.replace(/\/+$/, '');
  return clean.endsWith('/api') ? clean : `${clean}/api`;
}

export interface ModelDeps {
  languageModel(model: AgentModel, tenantId: string): Promise<LanguageModel>;
  embeddingModel(name: string): EmbeddingModel;
}

async function apiKeyFor(model: AgentModel, tenantId: string, envValue: string): Promise<string | undefined> {
  if (model.api_key_secret) return getSecretValue(tenantId, model.api_key_secret);
  return envValue || undefined;
}

/**
 * Opções por chamada. O provider Ollama NÃO lê `think`/`num_ctx` das configurações do modelo (segundo argumento de
 * `.chat()`); só de `providerOptions.ollama` em cada requisição, por isso o runtime as repassa ao loop do agente.
 */
export function providerOptionsFor(model: AgentModel): Record<string, Record<string, unknown>> | undefined {
  if (model.provider !== 'ollama') return undefined;
  return { ollama: { think: model.think ?? false, ...(model.num_ctx ? { options: { num_ctx: model.num_ctx } } : {}) } };
}

/** Resolução padrão. Os testes substituem `modelDeps.languageModel` por um modelo falso. */
export const modelDeps: ModelDeps = {
  async languageModel(model, tenantId) {
    switch (model.provider) {
      case 'ollama':
        return createOllama({ baseURL: ollamaApiUrl(model.base_url) })(model.model);
      case 'openai':
        return createOpenAI({ apiKey: await apiKeyFor(model, tenantId, config.OPENAI_API_KEY), baseURL: model.base_url })(model.model);
      case 'openai_compatible':
        // Qualquer servidor com API compatível com a OpenAI (ex.: Ollama em /v1, vLLM, LM Studio).
        return createOpenAI({ apiKey: (await apiKeyFor(model, tenantId, config.OPENAI_API_KEY)) ?? 'sem-chave', baseURL: model.base_url })
          .chat(model.model);
      case 'anthropic':
        return createAnthropic({ apiKey: await apiKeyFor(model, tenantId, config.ANTHROPIC_API_KEY), baseURL: model.base_url })(model.model);
      case 'google':
        return createGoogleGenerativeAI({ apiKey: await apiKeyFor(model, tenantId, config.GOOGLE_GENERATIVE_AI_API_KEY), baseURL: model.base_url })(model.model);
    }
  },
  embeddingModel(name) {
    return createOllama({ baseURL: ollamaApiUrl() }).textEmbeddingModel(name);
  },
};
