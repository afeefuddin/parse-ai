import { describe, expect, it } from 'vitest';
import { llmConfigFromEnv } from '../src/index.js';

describe('llmConfigFromEnv', () => {
  it('defaults the provider to anthropic', () => {
    expect(llmConfigFromEnv({ LLM_MODEL: 'claude-x', LLM_API_KEY: 'k' })).toEqual({
      provider: 'anthropic',
      model: 'claude-x',
      apiKey: 'k',
    });
  });

  it('reads every variable for openai-compatible', () => {
    expect(
      llmConfigFromEnv({
        LLM_PROVIDER: 'openai-compatible',
        LLM_MODEL: 'llama',
        LLM_API_KEY: 'k',
        LLM_BASE_URL: 'http://localhost:11434/v1',
      }),
    ).toEqual({ provider: 'openai-compatible', model: 'llama', apiKey: 'k', baseUrl: 'http://localhost:11434/v1' });
  });

  it('treats empty strings as unset (as in the shipped .env)', () => {
    expect(llmConfigFromEnv({ LLM_PROVIDER: 'openai', LLM_MODEL: '', LLM_API_KEY: '', LLM_BASE_URL: '' })).toEqual({
      provider: 'openai',
      model: '',
    });
  });

  it('reads mock options and gives the mock a default model name', () => {
    expect(llmConfigFromEnv({ LLM_PROVIDER: 'mock', LLM_MOCK_DELAY_MS: '250', LLM_MOCK_FAIL: 'true' })).toEqual({
      provider: 'mock',
      model: 'mock-extractor',
      mockDelayMs: 250,
      mockFail: true,
    });
  });

  it('reports the mock model name even when LLM_MODEL names a real model', () => {
    expect(llmConfigFromEnv({ LLM_PROVIDER: 'mock', LLM_MODEL: 'claude-sonnet-5-5' }).model).toBe('mock-extractor');
  });

  it('ignores a non-numeric mock delay and a falsy mock fail flag', () => {
    expect(llmConfigFromEnv({ LLM_PROVIDER: 'mock', LLM_MOCK_DELAY_MS: 'soon', LLM_MOCK_FAIL: '0' })).toEqual({
      provider: 'mock',
      model: 'mock-extractor',
    });
  });

  it('reads a positive LLM_TIMEOUT_MS and ignores an invalid one', () => {
    expect(llmConfigFromEnv({ LLM_MODEL: 'm', LLM_TIMEOUT_MS: '45000' }).timeoutMs).toBe(45_000);
    expect(llmConfigFromEnv({ LLM_MODEL: 'm', LLM_TIMEOUT_MS: 'soon' })).not.toHaveProperty('timeoutMs');
    expect(llmConfigFromEnv({ LLM_MODEL: 'm', LLM_TIMEOUT_MS: '0' })).not.toHaveProperty('timeoutMs');
  });

  it('does not throw on an unknown provider; it falls back to anthropic', () => {
    expect(llmConfigFromEnv({ LLM_PROVIDER: 'gemini', LLM_MODEL: 'm' }).provider).toBe('anthropic');
  });
});
