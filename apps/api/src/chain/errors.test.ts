import { Errors } from '@skillescrow/contract-client';
import { describe, expect, it } from 'vitest';
import { CONTRACT_ERRORS, contractErrorName } from './errors.js';

describe('contract error names (#309)', () => {
  it('names every code the bindings define, from the bindings themselves', () => {
    for (const [code, entry] of Object.entries(Errors)) {
      expect(contractErrorName(`Error(Contract, #${code})`), `code ${code}`).toBe(entry.message);
    }
  });

  it('has no gap in the code range: a missing name fails here', () => {
    const codes = Object.keys(Errors).map(Number).sort((a, b) => a - b);
    const max = codes[codes.length - 1]!;
    for (let code = 1; code <= max; code++) {
      expect(CONTRACT_ERRORS[code], `code ${code} has no name`).toBeTypeOf('string');
    }
  });

  it('returns undefined for a code the bindings do not define', () => {
    expect(contractErrorName(`Error(Contract, #${Object.keys(Errors).length + 1000})`)).toBeUndefined();
  });
});
