import { describe, expect, it } from 'vitest';
import { bytesToBase64 } from './freighter';

describe('bytesToBase64', () => {
  it('returns a base64 string unchanged', () => {
    expect(bytesToBase64('ZmFrZS1zaWduYXR1cmU=')).toBe('ZmFrZS1zaWduYXR1cmU=');
  });

  it('encodes a Uint8Array to base64', () => {
    expect(bytesToBase64(new Uint8Array([102, 97, 107, 101, 45, 115, 105, 103, 110, 97, 116, 117, 114, 101]))).toBe('ZmFrZS1zaWduYXR1cmU=');
  });

  it('handles empty input', () => {
    expect(bytesToBase64(new Uint8Array([]))).toBe('');
    expect(bytesToBase64('')).toBe('');
  });
});
