import { toBufferSource, zeroize } from '../crypto/encoding.js';
import { InvalidOtpParamsError } from '../errors.js';
import { decodeBase32 } from './base32.js';

export type OtpType = 'totp' | 'hotp';
export type HashAlgorithm = 'SHA-1' | 'SHA-256' | 'SHA-512';
export type OtpDigits = 6 | 7 | 8;

export interface HotpParams {
  secret: Uint8Array | string;
  counter: bigint | number;
  algorithm?: HashAlgorithm;
  digits?: OtpDigits;
}

const VALID_ALGORITHMS = new Set<HashAlgorithm>(['SHA-1', 'SHA-256', 'SHA-512']);
const VALID_DIGITS = new Set<OtpDigits>([6, 7, 8]);
const MAX_UINT64 = 0xffff_ffff_ffff_ffffn;

function normalizeCounter(counter: bigint | number): bigint {
  if (typeof counter === 'number') {
    if (!Number.isSafeInteger(counter) || counter < 0) {
      throw new InvalidOtpParamsError(`HOTP counter must be a non-negative safe integer`);
    }
    return BigInt(counter);
  }
  if (counter < 0n || counter > MAX_UINT64) {
    throw new InvalidOtpParamsError('HOTP counter must be an unsigned 64-bit integer');
  }
  return counter;
}

/** Generate an RFC 4226 HOTP code using Web Crypto HMAC. */
export async function generateHotp(params: HotpParams): Promise<string> {
  const algorithm: HashAlgorithm = params.algorithm ?? 'SHA-1';
  const digits: OtpDigits = params.digits ?? 6;

  if (!VALID_ALGORITHMS.has(algorithm)) {
    throw new InvalidOtpParamsError(`Unsupported hash algorithm: ${String(algorithm)}`);
  }
  if (!VALID_DIGITS.has(digits)) {
    throw new InvalidOtpParamsError(`OTP digits must be 6, 7, or 8; got ${String(digits)}`);
  }

  const ownedKeyBytes = typeof params.secret === 'string' ? decodeBase32(params.secret) : null;
  const keyBytes = ownedKeyBytes ?? (params.secret as Uint8Array);
  if (keyBytes.byteLength === 0) {
    throw new InvalidOtpParamsError('OTP secret must not be empty');
  }

  const keySource = toBufferSource(keyBytes);
  try {
    const counter = normalizeCounter(params.counter);
    const counterBuffer = new ArrayBuffer(8);
    new DataView(counterBuffer).setBigUint64(0, counter, false);

    const cryptoKey = await globalThis.crypto.subtle.importKey(
      'raw',
      keySource,
      { name: 'HMAC', hash: { name: algorithm } },
      false,
      ['sign']
    );

    const signature = await globalThis.crypto.subtle.sign('HMAC', cryptoKey, counterBuffer);
    const hmac = new Uint8Array(signature);

    const offset = hmac[hmac.length - 1]! & 0x0f;
    const binaryCode =
      ((hmac[offset]! & 0x7f) << 24) |
      ((hmac[offset + 1]! & 0xff) << 16) |
      ((hmac[offset + 2]! & 0xff) << 8) |
      (hmac[offset + 3]! & 0xff);

    const otp = binaryCode % 10 ** digits;
    return otp.toString().padStart(digits, '0');
  } finally {
    zeroize(keySource);
    if (ownedKeyBytes !== null) {
      zeroize(ownedKeyBytes);
    }
  }
}
