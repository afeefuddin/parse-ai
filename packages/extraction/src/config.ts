import type { LlmConfig } from './types.js';

const PROVIDERS: readonly LlmConfig['provider'][] = ['anthropic', 'openai', 'openai-compatible', 'mock'];
const MOCK_MODEL = 'mock-extractor';

/**
 * Reads LLM_PROVIDER, LLM_MODEL, LLM_API_KEY, LLM_BASE_URL, LLM_TIMEOUT_MS, LLM_MOCK_DELAY_MS, LLM_MOCK_FAIL.
 * Never throws: a missing model/key is reported by extractDocument as a retryable 'llm_not_configured'
 * failure, so a misconfigured worker fails versions visibly instead of crashing on boot.
 */
export function llmConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LlmConfig {
  const read = (name: string): string | undefined => {
    const v = env[name]?.trim();
    return v ? v : undefined;
  };
  const requested = read('LLM_PROVIDER')?.toLowerCase();
  const provider = PROVIDERS.find((p) => p === requested) ?? 'anthropic';

  const config: LlmConfig = { provider, model: provider === 'mock' ? MOCK_MODEL : (read('LLM_MODEL') ?? '') };
  const apiKey = read('LLM_API_KEY');
  if (apiKey) config.apiKey = apiKey;
  const baseUrl = read('LLM_BASE_URL');
  if (baseUrl) config.baseUrl = baseUrl;
  const timeout = Number(read('LLM_TIMEOUT_MS'));
  if (Number.isFinite(timeout) && timeout > 0) config.timeoutMs = timeout;

  if (provider === 'mock') {
    const delay = Number(read('LLM_MOCK_DELAY_MS'));
    if (Number.isFinite(delay) && delay > 0) config.mockDelayMs = delay;
    if (/^(1|true|yes)$/i.test(read('LLM_MOCK_FAIL') ?? '')) config.mockFail = true;
  }
  return config;
}
