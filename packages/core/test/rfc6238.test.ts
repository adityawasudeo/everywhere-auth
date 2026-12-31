import { describe, expect, it } from 'vitest';
import {
  computeTotpTiming,
  formatOtpCode,
  generateTotp,
  InvalidOtpParamsError,
  type HashAlgorithm,
} from '../src/index.js';

const SECRET_SHA1 = new TextEncoder().encode('12345678901234567890');
const SECRET_SHA256 = new TextEncoder().encode('12345678901234567890123456789012');
const SECRET_SHA512 = new TextEncoder().encode(
  '1234567890123456789012345678901234567890123456789012345678901234'
);

const RFC6238_VECTORS: Array<{ timeSec: number; algorithm: HashAlgorithm; expected: string }> = [
  { timeSec: 59, algorithm: 'SHA-1', expected: '94287082' },
  { timeSec: 59, algorithm: 'SHA-256', expected: '46119246' },
  { timeSec: 59, algorithm: 'SHA-512', expected: '90693936' },
  { timeSec: 1111111109, algorithm: 'SHA-1', expected: '07081804' },
  { timeSec: 1111111109, algorithm: 'SHA-256', expected: '68084774' },
  { timeSec: 1111111109, algorithm: 'SHA-512', expected: '25091201' },
  { timeSec: 1111111111, algorithm: 'SHA-1', expected: '14050471' },
  { timeSec: 1111111111, algorithm: 'SHA-256', expected: '67062674' },
  { timeSec: 1111111111, algorithm: 'SHA-512', expected: '99943326' },
  { timeSec: 1234567890, algorithm: 'SHA-1', expected: '89005924' },
  { timeSec: 1234567890, algorithm: 'SHA-256', expected: '91819424' },
  { timeSec: 1234567890, algorithm: 'SHA-512', expected: '93441116' },
  { timeSec: 2000000000, algorithm: 'SHA-1', expected: '69279037' },
  { timeSec: 2000000000, algorithm: 'SHA-256', expected: '90698825' },
  { timeSec: 2000000000, algorithm: 'SHA-512', expected: '38618901' },
  { timeSec: 20000000000, algorithm: 'SHA-1', expected: '65353130' },
  { timeSec: 20000000000, algorithm: 'SHA-256', expected: '77737706' },
  { timeSec: 20000000000, algorithm: 'SHA-512', expected: '47863826' },
];

function secretForAlgorithm(algorithm: HashAlgorithm): Uint8Array {
  switch (algorithm) {
    case 'SHA-1':
      return SECRET_SHA1;
    case 'SHA-256':
      return SECRET_SHA256;
    case 'SHA-512':
      return SECRET_SHA512;
  }
}

describe('RFC 6238 TOTP', () => {
  it('matches all 18 official RFC 6238 Appendix B test vectors', async () => {
    for (const vec of RFC6238_VECTORS) {
      const result = await generateTotp({
        secret: secretForAlgorithm(vec.algorithm),
        nowMs: vec.timeSec * 1000,
        period: 30,
        t0Seconds: 0,
        algorithm: vec.algorithm,
        digits: 8,
      });
      expect(result.code).toBe(vec.expected);
    }
  });

  it('computes deterministic timing boundaries, fractional ms, and default generateTotp', async () => {
    const t0 = computeTotpTiming(0, 30, 0);
    expect(t0.counter).toBe(0n);
    expect(t0.remainingMs).toBe(30_000);
    expect(t0.remainingSeconds).toBe(30);
    expect(t0.progress).toBe(1);

    const tEnd = computeTotpTiming(29_999, 30, 0);
    expect(tEnd.counter).toBe(0n);
    expect(tEnd.remainingMs).toBe(1);
    expect(tEnd.remainingSeconds).toBe(1);

    const tFrac = computeTotpTiming(29_999.5, 30, 0);
    expect(tFrac.counter).toBe(0n);
    expect(tFrac.remainingMs).toBe(0.5);
    expect(tFrac.remainingSeconds).toBe(1);

    const tNext = computeTotpTiming(30_000, 30, 0);
    expect(tNext.counter).toBe(1n);
    expect(tNext.periodStartMs).toBe(30_000);
    expect(tNext.periodEndMs).toBe(60_000);

    const tCustom = computeTotpTiming(70_000, 60, 10);
    expect(tCustom.counter).toBe(1n);
    expect(tCustom.periodStartMs).toBe(70_000);
    expect(tCustom.periodEndMs).toBe(130_000);

    // Default period (30) and t0Seconds (0)
    const defaultResult = await generateTotp({ secret: SECRET_SHA1, nowMs: 59_000, digits: 8 });
    expect(defaultResult.code).toBe('94287082');
    expect(defaultResult.period).toBe(30);
  });

  it('rejects invalid timing parameters and unsafe timestamps', () => {
    expect(() => computeTotpTiming(Number.NaN)).toThrow(InvalidOtpParamsError);
    expect(() => computeTotpTiming(1e25)).toThrow(InvalidOtpParamsError);
    expect(() => computeTotpTiming(Number.MAX_SAFE_INTEGER)).toThrow(InvalidOtpParamsError);
    expect(() => computeTotpTiming(-1_000, 30, 0)).toThrow(InvalidOtpParamsError);
    expect(() => computeTotpTiming(0, 0)).toThrow(InvalidOtpParamsError);
    expect(() => computeTotpTiming(0, 301)).toThrow(InvalidOtpParamsError);
    expect(() => computeTotpTiming(0, 30, 1.5)).toThrow(InvalidOtpParamsError);
    expect(() => computeTotpTiming(0, 30, 1e20)).toThrow(InvalidOtpParamsError);
    expect(() => computeTotpTiming(0, 30, 100)).toThrow(InvalidOtpParamsError);
  });

  it('formats 6, 7, and 8 digit OTP codes cleanly', () => {
    expect(formatOtpCode('123456')).toBe('123 456');
    expect(formatOtpCode('1234567')).toBe('123 4567');
    expect(formatOtpCode('12345678')).toBe('1234 5678');
    expect(formatOtpCode('1234')).toBe('1234');
  });
});
