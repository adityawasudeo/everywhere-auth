import { VaultCryptoError } from '../errors.js';

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

const BASE64_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
  BASE64_LOOKUP[BASE64_ALPHABET.charCodeAt(i)] = i;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

/** Encode arbitrary bytes into standard RFC 4648 Base64 without DOM/Node globals. */
export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return '';
  }

  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? bytes[i + 1]! : 0;
    const b2 = hasB2 ? bytes[i + 2]! : 0;

    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triple >>> 18) & 0x3f]!;
    out += BASE64_ALPHABET[(triple >>> 12) & 0x3f]!;
    out += hasB1 ? BASE64_ALPHABET[(triple >>> 6) & 0x3f]! : '=';
    out += hasB2 ? BASE64_ALPHABET[triple & 0x3f]! : '=';
  }
  return out;
}

/** Decode standard RFC 4648 Base64 string into bytes, rejecting malformed input. */
export function base64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  if (cleaned.length === 0) {
    return new Uint8Array(0);
  }
  if (cleaned.length % 4 !== 0) {
    throw new VaultCryptoError('Malformed Base64 length');
  }

  let padding = 0;
  if (cleaned.endsWith('==')) {
    padding = 2;
  } else if (cleaned.endsWith('=')) {
    padding = 1;
  }

  const outLength = (cleaned.length / 4) * 3 - padding;
  const out = new Uint8Array(outLength);
  let outIdx = 0;

  for (let i = 0; i < cleaned.length; i += 4) {
    const isLastBlock = i + 4 === cleaned.length;
    const c0 = cleaned.charCodeAt(i);
    const c1 = cleaned.charCodeAt(i + 1);
    const c2 = cleaned.charCodeAt(i + 2);
    const c3 = cleaned.charCodeAt(i + 3);

    const v0 = c0 < 128 ? BASE64_LOOKUP[c0]! : -1;
    const v1 = c1 < 128 ? BASE64_LOOKUP[c1]! : -1;
    if (v0 < 0 || v1 < 0) {
      throw new VaultCryptoError('Invalid Base64 character');
    }

    const p2IsEq = isLastBlock && padding >= 2 && c2 === 61;
    const p3IsEq = isLastBlock && padding >= 1 && c3 === 61;

    const v2 = p2IsEq ? 0 : c2 < 128 ? BASE64_LOOKUP[c2]! : -1;
    const v3 = p3IsEq ? 0 : c3 < 128 ? BASE64_LOOKUP[c3]! : -1;
    if (v2 < 0 || v3 < 0) {
      throw new VaultCryptoError('Invalid Base64 character or misplaced padding');
    }

    // RFC 4648 §3.5: reject non-zero trailing padding bits for canonical decoding
    if (p2IsEq && (v1 & 0x0f) !== 0) {
      throw new VaultCryptoError('Non-canonical Base64 trailing bits');
    }
    if (!p2IsEq && p3IsEq && (v2 & 0x03) !== 0) {
      throw new VaultCryptoError('Non-canonical Base64 trailing bits');
    }

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outIdx++] = (triple >>> 16) & 0xff;
    if (!p2IsEq && outIdx < outLength) {
      out[outIdx++] = (triple >>> 8) & 0xff;
    }
    if (!p3IsEq && outIdx < outLength) {
      out[outIdx++] = triple & 0xff;
    }
  }

  return out;
}

const BASE64URL_REGEX = /^[A-Za-z0-9_-]*={0,2}$/;

/** Encode bytes into unpadded RFC 4648 §5 Base64URL (`A-Za-z0-9-_`). */
export function bytesToBase64Url(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return '';
  }
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Decode unpadded (or properly padded) RFC 4648 §5 Base64URL into bytes,
 * rejecting whitespace, invalid chars, and non-canonical trailing bits.
 */
export function base64UrlToBytes(input: string): Uint8Array {
  if (input.length === 0) {
    return new Uint8Array(0);
  }
  if (!BASE64URL_REGEX.test(input)) {
    throw new VaultCryptoError('Invalid Base64URL character or format');
  }

  const eqIdx = input.indexOf('=');
  if (eqIdx !== -1 && input.length % 4 !== 0) {
    throw new VaultCryptoError('Malformed padded Base64URL length');
  }

  const unpadded = eqIdx === -1 ? input : input.slice(0, eqIdx);
  const rem = unpadded.length % 4;
  if (rem === 1) {
    throw new VaultCryptoError('Malformed Base64URL length');
  }

  const paddedStandard = unpadded
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(unpadded.length + ((4 - rem) % 4), '=');

  return base64ToBytes(paddedStandard);
}

/** Encode a UTF-8 string into bytes. */
export function utf8ToBytes(text: string): Uint8Array {
  return textEncoder.encode(text);
}

/** Decode UTF-8 bytes into a string, throwing on invalid UTF-8 sequences. */
export function bytesToUtf8(bytes: Uint8Array): string {
  try {
    return textDecoder.decode(bytes);
  } catch (cause) {
    throw new VaultCryptoError('Invalid UTF-8 sequence', { cause });
  }
}

/** Copy bytes into an ArrayBuffer-backed Uint8Array for strict Web Crypto BufferSource typing. */
export function toBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

const MAX_RANDOM_BYTES_CHUNK = 65_536;

/** Generate cryptographically secure random bytes. */
export function randomBytes(length: number): Uint8Array {
  if (!Number.isInteger(length) || length < 0) {
    throw new VaultCryptoError(`Invalid random byte length: ${length}`);
  }
  const buf = new Uint8Array(length);
  for (let offset = 0; offset < length; offset += MAX_RANDOM_BYTES_CHUNK) {
    const end = Math.min(offset + MAX_RANDOM_BYTES_CHUNK, length);
    globalThis.crypto.getRandomValues(buf.subarray(offset, end));
  }
  return buf;
}

/** Best-effort in-place zeroization of sensitive byte buffers. */
export function zeroize(bytes: Uint8Array): void {
  bytes.fill(0);
}

/** Constant-time equality comparison for equal-length or unequal-length byte arrays. */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortJsonValue);
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = sortJsonValue(entry);
      }
    }
    return sorted;
  }
  return value;
}

/** Produce deterministic canonical JSON with recursively sorted object keys. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortJsonValue(value));
}
