import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  decodeBase32,
  encodeBase32,
  InvalidBase32Error,
  isWeakSecretLength,
  normalizeBase32,
  RECOMMENDED_MIN_SECRET_BYTES,
} from '../src/index.js';

describe('Base32 codec (RFC 4648)', () => {
  it('encodes and decodes official RFC 4648 test vectors', () => {
    const vectors: Array<[string, string]> = [
      ['', ''],
      ['f', 'MY======'],
      ['fo', 'MZXQ===='],
      ['foo', 'MZXW6==='],
      ['foob', 'MZXW6YQ='],
      ['fooba', 'MZXW6YTB'],
      ['foobar', 'MZXW6YTBOI======'],
    ];

    for (const [plain, expectedPadded] of vectors) {
      const bytes = new TextEncoder().encode(plain);
      expect(encodeBase32(bytes, { padding: true })).toBe(expectedPadded);
      expect(encodeBase32(bytes)).toBe(expectedPadded.replace(/=+$/, ''));
      if (plain.length > 0) {
        expect(new TextDecoder().decode(decodeBase32(expectedPadded))).toBe(plain);
      }
    }
  });

  it('normalizes whitespace, hyphens, lowercase, and padding', () => {
    expect(normalizeBase32(' jbsw-y3dp ehpk 3pxp ==== ')).toBe('JBSWY3DPEHPK3PXP');
    expect(normalizeBase32('mzxw6===')).toBe('MZXW6');
  });

  it('rejects empty strings, invalid characters, Unicode edge cases, and invalid canonical lengths', () => {
    expect(() => normalizeBase32('')).toThrow(InvalidBase32Error);
    expect(() => normalizeBase32('   -  = ')).toThrow(InvalidBase32Error);

    for (const badChar of ['0', '1', '8', '9', '!', 'ß', 'ſ', 'ﬁ', 'é', '🔐']) {
      let caught: unknown;
      try {
        normalizeBase32(`JBSWY3DP${badChar}HPK3PXP`);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(InvalidBase32Error);
      expect((caught as InvalidBase32Error).invalidChar).toBe(badChar);
    }

    // Embedded padding '=' is invalid
    expect(() => normalizeBase32('MZXW=6YQ')).toThrow(InvalidBase32Error);

    // Lengths mod 8 in {1, 3, 6} cannot represent whole octets
    expect(() => normalizeBase32('A')).toThrow(InvalidBase32Error);
    expect(() => normalizeBase32('ABC')).toThrow(InvalidBase32Error);
    expect(() => normalizeBase32('ABCDEF')).toThrow(InvalidBase32Error);

    // Trailing non-zero padding bits are discarded compatibly ("MZ" -> 'f' same as "MY")
    expect(decodeBase32('MZ')).toEqual(decodeBase32('MY'));
  });

  it('detects weak secret lengths (< 10 bytes)', () => {
    expect(RECOMMENDED_MIN_SECRET_BYTES).toBe(10);
    expect(isWeakSecretLength(new Uint8Array(9))).toBe(true);
    expect(isWeakSecretLength(new Uint8Array(10))).toBe(false);
    expect(isWeakSecretLength('JBSWY3DPEHPK3PXP')).toBe(false); // 10 bytes
    expect(isWeakSecretLength('MZXW6YTBOI')).toBe(true); // 6 bytes
  });

  it('round-trips arbitrary non-empty byte arrays with fast-check', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: 64 }), (bytes) => {
        const unpadded = encodeBase32(bytes, { padding: false });
        const padded = encodeBase32(bytes, { padding: true });
        expect(decodeBase32(unpadded)).toEqual(bytes);
        expect(decodeBase32(padded)).toEqual(bytes);

        // Random formatting with spaces/hyphens/lowercase decodes identically
        const formatted = padded
          .split('')
          .map((c, idx) => (idx % 2 === 0 ? c.toLowerCase() : `${c}- `))
          .join('');
        expect(decodeBase32(formatted)).toEqual(bytes);
      }),
      { numRuns: 200 }
    );
  });
});
