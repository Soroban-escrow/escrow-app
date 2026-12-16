import { describe, expect, it, vi } from 'vitest';
import { isStaleEventId } from './apply.js';

describe('isStaleEventId', () => {
  it('compares TOIDs numerically across digit-length boundaries', () => {
    expect(isStaleEventId('9999999999999999999-0000000001', '10000000000000000000-0000000000')).toBe(false);
    expect(isStaleEventId('10000000000000000000-0000000000', '9999999999999999999-0000000001')).toBe(true);
    expect(isStaleEventId('0000000000000000123-0000000009', '0000000000000000124-0000000000')).toBe(false);
    expect(isStaleEventId('9-1', '10-1')).toBe(false);
    expect(isStaleEventId('10-1', '9-1')).toBe(true);
    expect(isStaleEventId('9-9', '9-10')).toBe(false);
    expect(isStaleEventId('9-10', '9-9')).toBe(true);
  });

  it('compares event indexes numerically within the same TOID', () => {
    expect(isStaleEventId('0000000000000000123-0000000009', '0000000000000000123-0000000010')).toBe(false);
    expect(isStaleEventId('0000000000000000123-0000000010', '0000000000000000123-0000000009')).toBe(true);
    expect(isStaleEventId('0000000000000000123-0000000010', '0000000000000000123-0000000010')).toBe(true);
  });

  it('handles legacy unpadded numeric ids and missing lastEventId', () => {
    expect(isStaleEventId(null, '1')).toBe(false);
    expect(isStaleEventId('9', '10')).toBe(false);
    expect(isStaleEventId('10', '9')).toBe(true);
  });

  it('logs and throws on unparsable ids instead of falling back to string comparison (#339)', () => {
    const log = vi.fn();
    expect(() => isStaleEventId('opaque-b', '10-1', log)).toThrow(/Unparsable lastEventId/);
    expect(log).toHaveBeenCalledTimes(1);

    const log2 = vi.fn();
    expect(() => isStaleEventId('10-1', 'opaque-a', log2)).toThrow(/Unparsable event id/);
    expect(log2).toHaveBeenCalledTimes(1);

    expect(() => isStaleEventId('1-2', '1-2-3')).toThrow(/Unparsable event id/);
    expect(() => isStaleEventId(null, 'not-an-id')).toThrow(/Unparsable event id/);
  });
});
