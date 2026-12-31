import { describe, expect, it } from 'vitest';
import { generateHotp, InvalidOtpParamsError } from '../src/index.js';

const RFC4226_SECRET = new TextEncoder().encode('12345678901234567890');
const RFC4226_VECTORS = [
  '755224',
  '287082',
  '359152',
  '969429',
  '338314',
  '254676',
  '287922',
  '162583',
  '399871',
  '520489',
];

describe('RFC 4226 HOTP', () => {
  it('matches all 10 official RFC 4226 Appendix D test vectors', async () => {
    for (let counter = 0; counter < RFC4226_VECTORS.length; counter += 1) {
      const code = await generateHotp({
        secret: RFC4226_SECRET,
        counter,
        algorithm: 'SHA-1',
        digits: 6,
      });
      expect(code).toBe(RFC4226_VECTORS[counter]);
    }
  });

  it('supports 64-bit bigint counters beyond 2^32, 7/8 digits, SHA-256/512, and Base32 secrets', async () => {
    const highCounterCode = await generateHotp({
      secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
      counter: 0x1_0000_0001n,
      algorithm: 'SHA-256',
      digits: 8,
    });
    const lowCounterCode = await generateHotp({
      secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
      counter: 1n,
      algorithm: 'SHA-256',
      digits: 8,
    });
    expect(highCounterCode).toMatch(/^\d{8}$/);
    // Verifies upper 32 bits of the 64-bit counter are NOT truncated
    expect(highCounterCode).not.toBe(lowCounterCode);

    const sha512SevenDigit = await generateHotp({
      secret: RFC4226_SECRET,
      counter: 0xffff_ffff_ffff_ffffn,
      algorithm: 'SHA-512',
      digits: 7,
    });
    expect(sha512SevenDigit).toMatch(/^\d{7}$/);
  });

  it('rejects invalid counter, digits, algorithm, and empty secret', async () => {
    await expect(generateHotp({ secret: RFC4226_SECRET, counter: -1 })).rejects.toThrow(
      InvalidOtpParamsError
    );
    await expect(generateHotp({ secret: RFC4226_SECRET, counter: 1.5 })).rejects.toThrow(
      InvalidOtpParamsError
    );
    await expect(
      generateHotp({ secret: RFC4226_SECRET, counter: Number.MAX_SAFE_INTEGER + 1 })
    ).rejects.toThrow(InvalidOtpParamsError);
    await expect(generateHotp({ secret: RFC4226_SECRET, counter: -1n })).rejects.toThrow(
      InvalidOtpParamsError
    );
    await expect(generateHotp({ secret: RFC4226_SECRET, counter: 1n << 64n })).rejects.toThrow(
      InvalidOtpParamsError
    );
    await expect(
      generateHotp({ secret: RFC4226_SECRET, counter: 0, digits: 5 as 6 })
    ).rejects.toThrow(InvalidOtpParamsError);
    await expect(
      generateHotp({ secret: RFC4226_SECRET, counter: 0, algorithm: 'MD5' as 'SHA-1' })
    ).rejects.toThrow(InvalidOtpParamsError);
    await expect(generateHotp({ secret: new Uint8Array(0), counter: 0 })).rejects.toThrow(
      InvalidOtpParamsError
    );
  });
});
