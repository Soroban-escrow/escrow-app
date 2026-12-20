import { describe, expect, it } from 'vitest';
import { decodeEvent } from './decode.js';
import type { RawEvent } from './decode.js';
import { scValToNative, xdr } from '@stellar/stellar-sdk';

describe('decodeEvent', () => {
  const makeEvent = (name: string, fields: Record<string, unknown>): Pick<RawEvent, 'topic' | 'value'> => {
    const topic = [
      xdr.ScVal.scvSymbol(Buffer.from('bounty')),
      xdr.ScVal.scvSymbol(Buffer.from(name)),
      xdr.ScVal.scvU64(xdr.Uint64.fromString('12345')),
    ];
    const value = xdr.ScVal.scvMap(
      Object.entries(fields).map(([k, v]) => ({
        key: xdr.ScVal.scvSymbol(Buffer.from(k)),
        val: typeof v === 'bigint'
          ? xdr.ScVal.scvU128(xdr.Int128Parts.fromString(v.toString()))
          : typeof v === 'number'
          ? xdr.ScVal.scvU32(v)
          : xdr.ScVal.scvString(Buffer.from(v as string)),
      })),
    );
    return { topic, value };
  };

  it('decodes topped_up event', () => {
    const raw = makeEvent('topped_up', { amount: BigInt('10000') });
    const result = decodeEvent(raw);
    expect(result).toEqual({ kind: 'topped_up', id: BigInt('12345'), amount: BigInt('10000') });
  });

  it('decodes deadline_extended event', () => {
    const raw = makeEvent('deadline_extended', { deadline: BigInt('1700000000') });
    const result = decodeEvent(raw);
    expect(result).toEqual({ kind: 'deadline_extended', id: BigInt('12345'), deadline: BigInt('1700000000') });
  });

  it('decodes dispute_expired event', () => {
    const raw = makeEvent('dispute_expired', {});
    const result = decodeEvent(raw);
    expect(result).toEqual({ kind: 'dispute_expired', id: BigInt('12345') });
  });

  it('returns null for unknown event names', () => {
    const raw = makeEvent('unknown_event', {});
    const result = decodeEvent(raw);
    expect(result).toBeNull();
  });

  it('returns null for invalid event structure', () => {
    const result = decodeEvent({ topic: null as any, value: null });
    expect(result).toBeNull();
  });
});
