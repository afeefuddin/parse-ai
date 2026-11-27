import { createAnthropic } from '@ai-sdk/anthropic';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { DocumentType } from '@parse/contracts';
import type { LanguageModel } from 'ai';
import { createMockModel } from './mock.js';
import type { LlmConfig } from './types.js';

/** Human-readable reason the config cannot reach a model, or null if it is usable. */
export function configProblem(config: LlmConfig): string | null {
  if (config.provider === 'mock') return null;
  const missing: string[] = [];
  if (config.provider === 'openai-compatible') {
    if (!config.baseUrl) missing.push('LLM_BASE_URL');
  } else if (!config.apiKey) {
    missing.push('LLM_API_KEY');
  }
  if (!config.model) missing.push('LLM_MODEL');
  if (missing.length === 0) return null;
  return `LLM not configured: set ${missing.join(' and ')} for provider "${config.provider}"`;
}

/** Build the AI SDK model for a config that passed configProblem. */
export function resolveModel(config: LlmConfig, docType: DocumentType): LanguageModel {
  const baseURL = config.baseUrl ? { baseURL: config.baseUrl } : {};
  switch (config.provider) {
    case 'anthropic':
      return createAnthropic({ apiKey: config.apiKey, ...baseURL })(config.model);
    case 'openai':
      return createOpenAI({ apiKey: config.apiKey, ...baseURL })(config.model);
    case 'openai-compatible':
      return createOpenAICompatible({
        name: 'openai-compatible',
        baseURL: config.baseUrl ?? '',
        apiKey: config.apiKey,
        // Send the zod-derived JSON schema as response_format instead of bare JSON mode.
        supportsStructuredOutputs: true,
      })(config.model);
    case 'mock':
      return createMockModel(config, docType);
  }
}
