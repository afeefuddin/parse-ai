import { describe, expect, it } from 'vitest';
import { isAllowedOrigin } from '../src/app.js';

describe('isAllowedOrigin', () => {
  it('allows a page served from the API host on any port when no list is configured', () => {
    expect(isAllowedOrigin('http://localhost:3000', 'localhost', [])).toBe(true);
    expect(isAllowedOrigin('http://100.64.0.1:3000', '100.64.0.1', [])).toBe(true);
  });

  it('refuses other hosts and malformed origins', () => {
    expect(isAllowedOrigin('https://evil.example', 'localhost', [])).toBe(false);
    expect(isAllowedOrigin('null', 'localhost', [])).toBe(false);
  });

  it('uses only the configured list when one is set', () => {
    expect(isAllowedOrigin('https://app.example', 'api.example', ['https://app.example'])).toBe(true);
    expect(isAllowedOrigin('http://api.example:3000', 'api.example', ['https://app.example'])).toBe(false);
  });
});
