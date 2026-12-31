import { InvalidBase32Error } from '../errors.js';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

const BASE32_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < BASE32_ALPHABET.length; i += 1) {
  BASE32_LOOKUP[BASE32_ALPHABET.charCodeAt(i)] = i;
}

/** Recommended minimum secret size (80 bits) per RFC 4226 §4. */
export const RECOMMENDED_MIN_SECRET_BYTES = 10;

/**
 * Normalize a Base32 secret string by removing whitespace and hyphens,
 * stripping trailing `=` padding, validating strict ASCII RFC 4648 characters and length,
 * and converting ASCII lowercase letters to uppercase.
 */
export function normalizeBase32(input: string): string {
  const stripped = input.replace(/[\s-]+/g, '').replace(/=+$/, '');

  if (stripped.length === 0) {
    throw new InvalidBase32Error('Base32 secret must not be empty');
  }

  let normalized = '';
  for (const ch of stripped) {
    const code = ch.codePointAt(0)!;
    const upperCode = code >= 97 && code <= 122 ? code - 32 : code;
    if (upperCode >= 128 || BASE32_LOOKUP[upperCode]! < 0) {
      throw new InvalidBase32Error(`Invalid Base32 character: "${ch}"`, ch);
    }
    normalized += String.fromCharCode(upperCode);
  }

  const remainder = normalized.length % 8;
  if (remainder === 1 || remainder === 3 || remainder === 6) {
    throw new InvalidBase32Error('Invalid Base32 length');
  }

  return normalized;
}

/**
 * Decode an RFC 4648 Base32 string into raw bytes.
 * Any trailing `< 8` padding bits are discarded to remain compatible with real-world 2FA issuers.
 */
export function decodeBase32(input: string): Uint8Array {
  const normalized = normalizeBase32(input);
  const outLength = Math.floor((normalized.length * 5) / 8);

  const out = new Uint8Array(outLength);
  let buffer = 0;
  let bitsLeft = 0;
  let outIdx = 0;

  for (let i = 0; i < normalized.length; i += 1) {
    const val = BASE32_LOOKUP[normalized.charCodeAt(i)]!;
    buffer = (buffer << 5) | val;
    bitsLeft += 5;

    if (bitsLeft >= 8) {
      bitsLeft -= 8;
      out[outIdx++] = (buffer >>> bitsLeft) & 0xff;
    }
  }

  return out;
}

/** Encode bytes into an RFC 4648 Base32 string (unpadded by default). */
export function encodeBase32(bytes: Uint8Array, options?: { padding?: boolean }): string {
  if (bytes.length === 0) {
    return '';
  }

  let out = '';
  let buffer = 0;
  let bitsLeft = 0;

  for (let i = 0; i < bytes.length; i += 1) {
    buffer = (buffer << 8) | bytes[i]!;
    bitsLeft += 8;

    while (bitsLeft >= 5) {
      bitsLeft -= 5;
      out += BASE32_ALPHABET[(buffer >>> bitsLeft) & 0x1f]!;
    }
  }

  if (bitsLeft > 0) {
    out += BASE32_ALPHABET[(buffer << (5 - bitsLeft)) & 0x1f]!;
  }

  if (options?.padding) {
    const mod = out.length % 8;
    if (mod !== 0) {
      out += '='.repeat(8 - mod);
    }
  }

  return out;
}

/** Return true when a secret is shorter than the RFC 4226 §4 80-bit recommendation. */
export function isWeakSecretLength(secret: Uint8Array | string): boolean {
  const byteLength =
    typeof secret === 'string'
      ? Math.floor((normalizeBase32(secret).length * 5) / 8)
      : secret.byteLength;
  return byteLength < RECOMMENDED_MIN_SECRET_BYTES;
}
