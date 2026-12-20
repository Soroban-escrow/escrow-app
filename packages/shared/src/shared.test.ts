import { describe, expect, it } from 'vitest';
import {
  AUDIENCE_LABEL, COMMANDS, WHERE_LABEL, checkWalletBalances, fee, formatCommandHelp, formatCommandTable, fromBaseUnits, net,
  parseCommand, parseStatus, portion, splitPayouts, toBaseUnits,
} from './index.js';

describe('amounts', () => {
  it('converts both ways', () => {
    expect(toBaseUnits('50.5')).toBe(505000000n);
    expect(toBaseUnits('0.0000001')).toBe(1n);
    expect(fromBaseUnits(505000000n)).toBe('50.5');
    expect(fromBaseUnits(1n)).toBe('0.0000001');
    expect(fromBaseUnits(500000000n, 7, 2)).toBe('50.00');
    expect(fromBaseUnits(0n)).toBe('0');
  });
  it('rejects bad input', () => {
    for (const s of ['', '-1', '1e3', '1.00000001', 'abc', '1.', '.5']) expect(() => toBaseUnits(s)).toThrow();
  });
  it('parses large and fractional user values without floating point rounding', () => {
    expect(toBaseUnits('0.1')).toBe(1_000_000n);
    expect(toBaseUnits('123456789.1234567')).toBe(1_234_567_891_234_567n);
    expect(() => toBaseUnits('1e3')).toThrow();
    expect(() => toBaseUnits('.5')).toThrow();
  });
  it('round-trips', () => {
    for (const v of [0n, 1n, 9999999n, 10000000n, 123456789012345n]) expect(toBaseUnits(fromBaseUnits(v))).toBe(v);
  });
});

describe('fees (same vectors as the contract)', () => {
  it('matches fees.rs tests', () => {
    expect(fee(1n, 300)).toBe(0n);
    expect(net(1n, 300)).toBe(1n);
    expect(fee(1_000_000n, 1)).toBe(100n);
    expect(fee(1_000_000n, 1000)).toBe(100_000n);
    expect(fee(33n, 300)).toBe(0n);
    expect(fee(34n, 300)).toBe(1n);
    expect(portion(3n, 3333)).toBe(0n);
    const i128max = (1n << 127n) - 1n;
    expect(fee(i128max / 10_000n, 10_000)).toBe(i128max / 10_000n);
    expect(() => fee(i128max, 10_000)).toThrow();
  });

  it('preserves the contract fee invariants across generated values', () => {
    let seed = 0x51_7a_11;
    const next = (max: number) => {
      seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
      return seed % max;
    };
    for (let i = 0; i < 500; i += 1) {
      const amount = BigInt(next(1_000_000_000));
      const bps = next(10_001);
      expect(fee(amount, bps)).toBe((amount * BigInt(bps)) / 10_000n);
      expect(net(amount, bps) + fee(amount, bps)).toBe(amount);
      expect(fee(amount, bps)).toBeLessThanOrEqual(amount);
      expect(portion(amount, bps)).toBe(fee(amount, bps));
    }
  });

  it('splits payouts among winners with dust rule', () => {
    expect(splitPayouts(100_000_000n, 0, [])).toEqual([]);
    expect(splitPayouts(100_000_000n, 0, [1])).toEqual([100_000_000n]);
    expect(splitPayouts(100_000_000n, 0, [1, 1])).toEqual([50_000_000n, 50_000_000n]);
    expect(splitPayouts(100_000_000n, 0, [1, 1, 1])).toEqual([33_333_334n, 33_333_333n, 33_333_333n]);
    expect(splitPayouts(100_000_001n, 0, [1, 1, 1])).toEqual([33_333_334n, 33_333_333n, 33_333_334n]);
  });

  it('applies dust rule correctly (first winner gets remainder)', () => {
    const payouts = splitPayouts(999n, 0, [1, 1, 1]);
    expect(payouts[0]).toBe(999n - payouts[1]! - payouts[2]!);
  });

  it('handles property test with random shares', () => {
    let seed = 0x12_34_56;
    const next = (max: number) => {
      seed = (seed * 1_103_515_245 + 12_345) & 0x7fffffff;
      return Math.max(1, seed % max);
    };
    for (let i = 0; i < 100; i += 1) {
      const amount = BigInt(next(1_000_000_000));
      const numWinners = next(10);
      const shares = Array.from({ length: numWinners }, () => next(100));
      const payouts = splitPayouts(amount, 0, shares);

      expect(payouts.length).toBe(shares.length);
      const total = payouts.reduce((a, b) => a + b, 0n);
      expect(total).toBe(amount);
      for (const payout of payouts) {
        expect(payout).toBeGreaterThanOrEqual(0n);
        expect(payout).toBeLessThanOrEqual(amount);
      }
    }
  });
});

describe('status', () => {
  it('does not accept prototype keys', () => {
    expect(parseStatus('OPEN')).toBe('OPEN');
    expect(parseStatus('constructor')).toBeUndefined();
  });
});

describe('parseCommand', () => {
  it('parses fund forms', () => {
    expect(parseCommand('/bounty 50 USDC 14d')).toEqual({ kind: 'fund', amount: 500000000n, token: 'USDC', days: 14 });
    expect(parseCommand('  /BOUNTY   5.5  xlm  3D ')).toEqual({ kind: 'fund', amount: 55000000n, token: 'XLM', days: 3 });
    expect(parseCommand('/bounty 10')).toEqual({ kind: 'fund', amount: 100000000n, token: 'USDC', days: 14 });
  });
  it('ignores non-commands and later lines', () => {
    expect(parseCommand('hello\n/bounty 50')).toBeNull();
    expect(parseCommand('/bountyx 50')).toBeNull();
    expect(parseCommand('/bounty 50\nignored text')).toMatchObject({ kind: 'fund' });
  });
  it('reports errors', () => {
    expect(parseCommand('/bounty abc')).toMatchObject({ kind: 'error' });
    expect(parseCommand('/bounty 0')).toMatchObject({ kind: 'error' });
    expect(parseCommand('/bounty 5 DOGE')).toMatchObject({ kind: 'error' });
    expect(parseCommand('/bounty 5 0d')).toMatchObject({ kind: 'error' });
    expect(parseCommand('/bounty dispute')).toMatchObject({ kind: 'error' });
  });
  it('parses dispute, review, help', () => {
    expect(parseCommand('/bounty dispute not paid')).toEqual({ kind: 'dispute', reason: 'not paid' });
    expect(parseCommand('/bounty review')).toEqual({ kind: 'review' });
    expect(parseCommand('/bounty')).toEqual({ kind: 'help' });
    expect(parseCommand('/bounty help')).toEqual({ kind: 'help' });
  });
  // #93
  it.each([
    ['/bounty status', { kind: 'status' }],
    ['/BOUNTY STATUS', { kind: 'status' }],
    ['  /bounty   status  ', { kind: 'status' }],
    ['/bounty status\nwhat is going on here?', { kind: 'status' }],
    ['/bounty status please', { kind: 'error', message: '`/bounty status` takes no arguments.' }],
  ])('parses %j', (input, expected) => {
    expect(parseCommand(input)).toEqual(expected);
  });
  it('does not treat a quoted /bounty status as a command', () => {
    expect(parseCommand('> /bounty status')).toBeNull();
  });
  it.each([
    ['/bounty\t50\tUSDC\t14d', { kind: 'fund', amount: 500000000n, token: 'USDC', days: 14 }],
    ['/bounty 50 USDC 14d\r\nignored text', { kind: 'fund', amount: 500000000n, token: 'USDC', days: 14 }],
    ['/BOUNTY 50 USDC 14d', { kind: 'fund', amount: 500000000n, token: 'USDC', days: 14 }],
    ['/bounty 50 USDC 999d', { kind: 'fund', amount: 500000000n, token: 'USDC', days: 999 }],
    ['/bounty 50usdc', { kind: 'error', message: 'Invalid amount "50usdc". Accepted forms: 50, 12.5, .5 or 5.' }],
    ['/bounty 50 USDC 14 d', { kind: 'error', message: 'Unknown token "14". This deployment accepts USDC or XLM.' }],
    ['/bounty 50 USDC 0d', { kind: 'error', message: 'Duration must be at least 1 day.' }],
    ['/bounty 50 USDC 14d extra', { kind: 'error', message: 'Unknown token "extra". This deployment accepts USDC or XLM.' }],
    ['/bounty 50 USDC 🚀', { kind: 'error', message: 'Unknown token "🚀". This deployment accepts USDC or XLM.' }],
    ['/bounty 1.00000001', { kind: 'error', message: 'Too many decimals in "1.00000001": at most 7 are supported.' }],
    ['/bounty +5', { kind: 'error', message: 'Invalid amount "+5". Accepted forms: 50, 12.5, .5 or 5.' }],
    ['/bounty -5', { kind: 'error', message: 'Invalid amount "-5". Accepted forms: 50, 12.5, .5 or 5.' }],
  ])('handles edge case %#', (input, expected) => {
    expect(parseCommand(input)).toEqual(expected);
  });
  it('accepts very long dispute reasons without truncation', () => {
    const reason = 'x'.repeat(10_000);
    expect(parseCommand(`/bounty dispute ${reason}`)).toEqual({ kind: 'dispute', reason });
  });
  it('rejects durations above the contract maximum', () => {
    expect(parseCommand('/bounty 50 USDC 365d')).toMatchObject({ kind: 'fund', days: 365 });
    expect(parseCommand('/bounty 50 USDC 366d')).toMatchObject({ kind: 'error', message: expect.stringContaining('365') });
    expect(parseCommand('/bounty 50 USDC 999d')).toMatchObject({ kind: 'error', message: expect.stringContaining('365') });
  });
});

describe('command metadata (#135)', () => {
  it('documents every command the parser accepts, exactly once', () => {
    const kinds = COMMANDS.map((c) => c.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect([...kinds].sort()).toEqual(['dispute', 'fund', 'help', 'review', 'status']);
  });

  it('gives every command an example that parses to that command', () => {
    for (const c of COMMANDS) {
      expect(c.syntax.startsWith('/bounty'), c.syntax).toBe(true);
      expect(parseCommand(c.example)?.kind, c.example).toBe(c.kind);
      expect(c.description.length, c.kind).toBeGreaterThan(10);
      expect(AUDIENCE_LABEL[c.audience], c.kind).toBeTruthy();
      expect(WHERE_LABEL[c.where], c.kind).toBeTruthy();
    }
  });

  it('renders the bot help from the metadata, including /bounty review', () => {
    const help = formatCommandHelp();
    expect(help.split('\n')[0]).toBe('**SkillEscrow commands**');
    for (const c of COMMANDS) {
      expect(help).toContain(`\`${c.syntax}\``);
      expect(help).toContain(c.description);
      expect(help).toContain(AUDIENCE_LABEL[c.audience]);
    }
    expect(help).toContain('`/bounty review`');
  });

  it('escapes pipes in table cells so Markdown columns stay aligned', () => {
    const table = formatCommandTable([{ ...COMMANDS[0]!, syntax: '/bounty a|b', example: '/bounty a|b' }]);
    expect(table).toContain('`/bounty a\\|b`');
  });
});

describe('checkWalletBalances (readiness)', () => {
  it('flags unfunded account', () => {
    const res = checkWalletBalances(undefined);
    expect(res.funded).toBe(false);
    expect(res.ready).toBe(false);
    expect(res.warnings[0]).toContain('not funded');
  });

  it('detects funded account with XLM but missing USDC trustline', () => {
    const res = checkWalletBalances([{ assetType: 'native', balance: '10.5' }]);
    expect(res.funded).toBe(true);
    expect(res.hasXlm).toBe(true);
    expect(res.hasUsdcTrustline).toBe(false);
    expect(res.ready).toBe(false);
    expect(res.warnings[0]).toContain('USDC trustline');
  });

  it('approves wallet when funded and has USDC trustline', () => {
    const res = checkWalletBalances([
      { assetType: 'native', balance: '25.0' },
      { assetType: 'credit_alphanum4', code: 'USDC', balance: '0.00' }
    ]);
    expect(res.funded).toBe(true);
    expect(res.hasXlm).toBe(true);
    expect(res.hasUsdcTrustline).toBe(true);
    expect(res.ready).toBe(true);
    expect(res.warnings).toHaveLength(0);
  });
});;

describe('command quoting, amounts and tokens (#329 #330 #331)', () => {
  it('ignores quoted replies and fenced code blocks', () => {
    expect(parseCommand('> /bounty 50 USDC 14d')).toBeNull();
    expect(parseCommand('> /bounty 50 USDC 14d\njust a reply')).toBeNull();
    expect(parseCommand('```\n/bounty 50\n```')).toBeNull();
    expect(parseCommand('text before\n```\n/bounty 50\n```')).toBeNull();
  });
  it('still parses a command typed after a quoted line', () => {
    expect(parseCommand('> /bounty 50 USDC 14d\n/bounty 1')).toMatchObject({ kind: 'fund', amount: 10000000n });
  });
  it('accepts decimal amount forms', () => {
    expect(parseCommand('/bounty .5')).toEqual({ kind: 'fund', amount: 5000000n, token: 'USDC', days: 14 });
    expect(parseCommand('/bounty 5. XLM')).toEqual({ kind: 'fund', amount: 50000000n, token: 'XLM', days: 14 });
    expect(parseCommand('/bounty 12.5 USDC 7d')).toEqual({ kind: 'fund', amount: 125000000n, token: 'USDC', days: 7 });
  });
  it('rejects more than seven decimals with a specific error', () => {
    expect(parseCommand('/bounty 0.00000001')).toMatchObject({
      kind: 'error',
      message: 'Too many decimals in "0.00000001": at most 7 are supported.',
    });
  });
  it('rejects exponent forms while naming the accepted forms', () => {
    expect(parseCommand('/bounty 1e3')).toMatchObject({ kind: 'error', message: expect.stringContaining('Accepted forms') });
  });
  it('names the unknown token and the supported ones', () => {
    expect(parseCommand('/bounty 5 eurc')).toMatchObject({
      kind: 'error',
      message: 'Unknown token "eurc". This deployment accepts USDC or XLM.',
    });
    expect(parseCommand('/bounty 5 DOGE')).toMatchObject({
      kind: 'error',
      message: 'Unknown token "DOGE". This deployment accepts USDC or XLM.',
    });
  });
  it('matches tokens case-insensitively', () => {
    expect(parseCommand('/bounty 5 UsDc')).toMatchObject({ kind: 'fund', token: 'USDC' });
    expect(parseCommand('/bounty 5 xLm 3d')).toMatchObject({ kind: 'fund', token: 'XLM', days: 3 });
  });
});
