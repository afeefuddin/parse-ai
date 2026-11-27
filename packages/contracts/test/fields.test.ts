import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FIELDS } from '../src/fields.js';

describe('FIELDS', () => {
  it('matches fixtures/expected-fields.json', () => {
    const path = fileURLToPath(new URL('../../../fixtures/expected-fields.json', import.meta.url));
    const fixture = JSON.parse(readFileSync(path, 'utf8'));
    expect(FIELDS).toEqual(fixture);
  });
});
