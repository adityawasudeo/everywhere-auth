import {
  base64ToBytes,
  base64UrlToBytes,
  bytesToBase64,
  bytesToUtf8,
  randomBytes,
  utf8ToBytes,
  zeroize,
} from '../crypto/encoding.js';
import { InvalidMigrationUriError } from '../errors.js';
import {
  MAX_ACCOUNT_ID_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_ISSUER_LENGTH,
  type ExportedAccountRecord,
} from '../vault/schema.js';
import { decodeBase32, encodeBase32 } from './base32.js';
import type { HashAlgorithm, OtpDigits, OtpType } from './hotp.js';
import { serializeOtpAuthUri } from './otpauth-uri.js';
import { DEFAULT_TOTP_PERIOD, MAX_TOTP_PERIOD, MIN_TOTP_PERIOD } from './totp.js';

export const MAX_MIGRATION_URI_LENGTH = 64 * 1024; // 64 KiB
export const MAX_MIGRATION_PAYLOAD_BYTES = 48 * 1024; // 48 KiB
export const DEFAULT_MIGRATION_BATCH_ACCOUNT_LIMIT = 10;
export const MAX_MIGRATION_ACCOUNTS_PER_BATCH = 500;
export const MAX_MIGRATION_BATCH_SIZE = 100;
export const MAX_MIGRATION_TOTAL_ACCOUNTS = 2_000;

// 320 raw bytes encodes to exactly 512 Base32 characters (matching AccountSecretSchema max length)
const MAX_SECRET_BYTES = 320;
const MAX_BRAND_SLUG_LENGTH = 64;
const MAX_VARINT_BYTES = 10;
const MAX_PROTOBUF_TAG = 0xffffffffn;

const STANDARD_BASE64_REGEX = /^[A-Za-z0-9+/]*={0,2}$/;
const BASE64URL_REGEX = /^[A-Za-z0-9_-]*={0,2}$/;
const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;

export interface SkippedMigrationEntry {
  index: number;
  name: string;
  issuer: string;
  reason: string;
}

export interface ParsedMigrationBatch {
  version: number;
  batchSize: number;
  batchIndex: number;
  batchId: number;
  accounts: ExportedAccountRecord[];
  skipped: SkippedMigrationEntry[];
}

export interface MigrationBatchAddResult {
  status: 'accepted' | 'duplicate' | 'batch_mismatch';
  batchId: number;
  batchIndex: number;
  batchSize: number;
  receivedCount: number;
  isComplete: boolean;
  totalAccounts: number;
  totalSkipped: number;
}

export interface MigrationBatchProgress {
  batchId: number | null;
  batchSize: number;
  receivedIndices: number[];
  isComplete: boolean;
  totalAccounts: number;
  totalSkipped: number;
}

export interface MigrationBatchFrame {
  batchId: number;
  batchIndex: number; // 0-based
  batchSize: number;
  startAccountNumber: number; // 1-based inclusive
  endAccountNumber: number; // 1-based inclusive
  accountCount: number;
  uri: string;
}

/** Return true if a raw string starts with the `otpauth-migration://` scheme. */
export function isOtpAuthMigrationUri(raw: string): boolean {
  return raw.trim().toLowerCase().startsWith('otpauth-migration://');
}

function extractRawQueryParam(search: string, key: string): string | null {
  const query = search.startsWith('?') ? search.slice(1) : search;
  if (!query) {
    return null;
  }
  for (const part of query.split('&')) {
    const eqIdx = part.indexOf('=');
    const rawKey = eqIdx === -1 ? part : part.slice(0, eqIdx);
    let decodedKey: string;
    try {
      decodedKey = decodeURIComponent(rawKey);
    } catch {
      continue;
    }
    if (decodedKey === key) {
      return eqIdx === -1 ? '' : part.slice(eqIdx + 1);
    }
  }
  return null;
}

function decodeMigrationDataParam(rawEncoded: string): Uint8Array {
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawEncoded);
  } catch (cause) {
    throw new InvalidMigrationUriError('Malformed percent-encoding in migration data parameter', {
      cause,
    });
  }

  if (decoded.length === 0) {
    throw new InvalidMigrationUriError('Migration data parameter is empty');
  }

  // Some exporters naively encode '+' as spaces in query strings; restore only if otherwise standard Base64.
  const candidate = decoded.includes(' ') ? decoded.replace(/ /g, '+') : decoded;

  try {
    let bytes: Uint8Array;
    if (STANDARD_BASE64_REGEX.test(candidate)) {
      if (candidate.includes('=') && candidate.length % 4 !== 0) {
        throw new InvalidMigrationUriError('Malformed migration Base64 padding');
      }
      const unpadded = candidate.replace(/=+$/, '');
      const rem = unpadded.length % 4;
      if (rem === 1) {
        throw new InvalidMigrationUriError('Malformed migration Base64 length');
      }
      const padded = unpadded.padEnd(unpadded.length + ((4 - rem) % 4), '=');
      bytes = base64ToBytes(padded);
    } else if (BASE64URL_REGEX.test(candidate)) {
      bytes = base64UrlToBytes(candidate);
    } else {
      throw new InvalidMigrationUriError('Migration data contains invalid Base64 characters');
    }

    if (bytes.byteLength === 0) {
      throw new InvalidMigrationUriError('Migration payload is empty');
    }
    if (bytes.byteLength > MAX_MIGRATION_PAYLOAD_BYTES) {
      zeroize(bytes);
      throw new InvalidMigrationUriError('Migration payload exceeds maximum allowed size');
    }
    return bytes;
  } catch (cause) {
    if (cause instanceof InvalidMigrationUriError) {
      throw cause;
    }
    throw new InvalidMigrationUriError('Invalid Base64 encoding in migration data parameter', {
      cause,
    });
  }
}

function readVarint(buf: Uint8Array, startOffset: number): { value: bigint; nextOffset: number } {
  let result = 0n;
  let shift = 0n;
  let offset = startOffset;

  for (let i = 0; i < MAX_VARINT_BYTES; i += 1) {
    if (offset >= buf.length) {
      throw new InvalidMigrationUriError('Truncated protobuf varint');
    }
    const byte = buf[offset]!;
    offset += 1;

    // On the 10th byte of a 64-bit varint, only the lowest bit can be set
    if (i === MAX_VARINT_BYTES - 1 && byte > 0x01) {
      throw new InvalidMigrationUriError('Protobuf varint overflows 64 bits');
    }

    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result, nextOffset: offset };
    }
    shift += 7n;
  }

  throw new InvalidMigrationUriError('Protobuf varint exceeds maximum length');
}

function readLengthDelimited(
  buf: Uint8Array,
  startOffset: number
): { slice: Uint8Array; nextOffset: number } {
  const { value: lengthBig, nextOffset } = readVarint(buf, startOffset);
  if (lengthBig < 0n || lengthBig > BigInt(buf.length - nextOffset)) {
    throw new InvalidMigrationUriError('Protobuf length-delimited field exceeds buffer bounds');
  }
  const length = Number(lengthBig);
  return {
    slice: buf.subarray(nextOffset, nextOffset + length),
    nextOffset: nextOffset + length,
  };
}

function skipField(buf: Uint8Array, startOffset: number, wireType: number): number {
  switch (wireType) {
    case 0:
      return readVarint(buf, startOffset).nextOffset;
    case 1:
      if (startOffset + 8 > buf.length) {
        throw new InvalidMigrationUriError('Truncated 64-bit protobuf field');
      }
      return startOffset + 8;
    case 2:
      return readLengthDelimited(buf, startOffset).nextOffset;
    case 5:
      if (startOffset + 4 > buf.length) {
        throw new InvalidMigrationUriError('Truncated 32-bit protobuf field');
      }
      return startOffset + 4;
    default:
      throw new InvalidMigrationUriError(`Unsupported protobuf wire type: ${wireType}`);
  }
}

function decodeUtf8Field(slice: Uint8Array): string {
  try {
    return bytesToUtf8(slice);
  } catch (cause) {
    throw new InvalidMigrationUriError('Invalid UTF-8 string in migration protobuf', { cause });
  }
}

function decodeOtpParameters(
  buf: Uint8Array,
  entryIndex: number
): { account: ExportedAccountRecord | null; skipped: SkippedMigrationEntry | null } {
  let offset = 0;
  let secretCopy: Uint8Array | null = null;
  let name = '';
  let explicitIssuer = '';
  let rawAlgorithm = 0;
  let rawDigits = 0;
  let rawType = 0;
  let rawCounter = 0n;
  let rawDisplayName = '';
  let rawPeriod: number | null = null;
  let rawBrandSlug = '';
  let rawCustomColor = '';
  let rawExactDigits: number | null = null;

  try {
    while (offset < buf.length) {
      const { value: tag, nextOffset } = readVarint(buf, offset);
      offset = nextOffset;
      if (tag > MAX_PROTOBUF_TAG) {
        throw new InvalidMigrationUriError('Invalid protobuf field tag');
      }
      const fieldNumber = Number(tag >> 3n);
      const wireType = Number(tag & 0x07n);

      if (fieldNumber === 0) {
        throw new InvalidMigrationUriError('Invalid protobuf field number 0');
      }

      switch (fieldNumber) {
        case 1: {
          if (wireType !== 2) {
            throw new InvalidMigrationUriError('Invalid wire type for OtpParameters.secret');
          }
          const { slice, nextOffset: after } = readLengthDelimited(buf, offset);
          offset = after;
          if (secretCopy !== null) {
            zeroize(secretCopy);
          }
          secretCopy = new Uint8Array(slice.byteLength);
          secretCopy.set(slice);
          break;
        }
        case 2: {
          if (wireType !== 2) {
            throw new InvalidMigrationUriError('Invalid wire type for OtpParameters.name');
          }
          const { slice, nextOffset: after } = readLengthDelimited(buf, offset);
          offset = after;
          name = decodeUtf8Field(slice);
          break;
        }
        case 3: {
          if (wireType !== 2) {
            throw new InvalidMigrationUriError('Invalid wire type for OtpParameters.issuer');
          }
          const { slice, nextOffset: after } = readLengthDelimited(buf, offset);
          offset = after;
          explicitIssuer = decodeUtf8Field(slice);
          break;
        }
        case 4: {
          if (wireType !== 0) {
            throw new InvalidMigrationUriError('Invalid wire type for OtpParameters.algorithm');
          }
          const res = readVarint(buf, offset);
          offset = res.nextOffset;
          rawAlgorithm = Number(BigInt.asIntN(32, res.value));
          break;
        }
        case 5: {
          if (wireType !== 0) {
            throw new InvalidMigrationUriError('Invalid wire type for OtpParameters.digits');
          }
          const res = readVarint(buf, offset);
          offset = res.nextOffset;
          rawDigits = Number(BigInt.asIntN(32, res.value));
          break;
        }
        case 6: {
          if (wireType !== 0) {
            throw new InvalidMigrationUriError('Invalid wire type for OtpParameters.type');
          }
          const res = readVarint(buf, offset);
          offset = res.nextOffset;
          rawType = Number(BigInt.asIntN(32, res.value));
          break;
        }
        case 7: {
          if (wireType !== 0) {
            throw new InvalidMigrationUriError('Invalid wire type for OtpParameters.counter');
          }
          const res = readVarint(buf, offset);
          offset = res.nextOffset;
          rawCounter = BigInt.asIntN(64, res.value);
          break;
        }
        case 100: {
          if (wireType !== 2) {
            throw new InvalidMigrationUriError('Invalid wire type for OtpParameters.display_name');
          }
          const { slice, nextOffset: after } = readLengthDelimited(buf, offset);
          offset = after;
          rawDisplayName = decodeUtf8Field(slice);
          break;
        }
        case 101: {
          if (wireType !== 0) {
            throw new InvalidMigrationUriError('Invalid wire type for OtpParameters.period');
          }
          const res = readVarint(buf, offset);
          offset = res.nextOffset;
          rawPeriod = Number(BigInt.asIntN(32, res.value));
          break;
        }
        case 102: {
          if (wireType !== 2) {
            throw new InvalidMigrationUriError('Invalid wire type for OtpParameters.brand_slug');
          }
          const { slice, nextOffset: after } = readLengthDelimited(buf, offset);
          offset = after;
          rawBrandSlug = decodeUtf8Field(slice);
          break;
        }
        case 103: {
          if (wireType !== 2) {
            throw new InvalidMigrationUriError('Invalid wire type for OtpParameters.custom_color');
          }
          const { slice, nextOffset: after } = readLengthDelimited(buf, offset);
          offset = after;
          rawCustomColor = decodeUtf8Field(slice);
          break;
        }
        case 104: {
          if (wireType !== 0) {
            throw new InvalidMigrationUriError('Invalid wire type for OtpParameters.exact_digits');
          }
          const res = readVarint(buf, offset);
          offset = res.nextOffset;
          rawExactDigits = Number(BigInt.asIntN(32, res.value));
          break;
        }
        default: {
          offset = skipField(buf, offset, wireType);
          break;
        }
      }
    }

    const skip = (reason: string): { account: null; skipped: SkippedMigrationEntry } => ({
      account: null,
      skipped: {
        index: entryIndex,
        name: name.trim(),
        issuer: explicitIssuer.trim(),
        reason,
      },
    });

    if (
      secretCopy === null ||
      secretCopy.byteLength === 0 ||
      secretCopy.byteLength > MAX_SECRET_BYTES
    ) {
      return skip('Missing or invalid secret key');
    }

    let algorithm: HashAlgorithm;
    if (rawAlgorithm === 0 || rawAlgorithm === 1) {
      algorithm = 'SHA-1';
    } else if (rawAlgorithm === 2) {
      algorithm = 'SHA-256';
    } else if (rawAlgorithm === 3) {
      algorithm = 'SHA-512';
    } else if (rawAlgorithm === 4) {
      return skip('Unsupported algorithm: MD5');
    } else {
      return skip(`Unsupported algorithm (${rawAlgorithm})`);
    }

    let digits: OtpDigits;
    if (rawDigits === 0 || rawDigits === 1) {
      digits = 6;
    } else if (rawDigits === 2) {
      digits = 8;
    } else {
      return skip(`Unsupported digit count (${rawDigits})`);
    }
    if (rawExactDigits !== null) {
      if (rawExactDigits === 6 || rawExactDigits === 7 || rawExactDigits === 8) {
        digits = rawExactDigits;
      } else {
        return skip(`Unsupported digit count (${rawExactDigits})`);
      }
    }

    let type: OtpType;
    if (rawType === 0 || rawType === 2) {
      type = 'totp';
    } else if (rawType === 1) {
      type = 'hotp';
    } else {
      return skip(`Unsupported OTP type (${rawType})`);
    }

    let period = DEFAULT_TOTP_PERIOD;
    if (rawPeriod !== null) {
      if (rawPeriod < MIN_TOTP_PERIOD || rawPeriod > MAX_TOTP_PERIOD) {
        return skip('Invalid TOTP period');
      }
      period = rawPeriod;
    }

    let counter: number | undefined;
    if (type === 'hotp') {
      if (rawCounter < 0n || rawCounter > BigInt(Number.MAX_SAFE_INTEGER)) {
        return skip('Invalid HOTP counter');
      }
      counter = Number(rawCounter);
    }

    const trimmedName = name.trim();
    const trimmedIssuer = explicitIssuer.trim();
    let labelIssuer = '';
    let rawAccountId = trimmedName;
    if (trimmedIssuer) {
      const prefixWithColon = `${trimmedIssuer}:`;
      if (trimmedName.toLowerCase().startsWith(prefixWithColon.toLowerCase())) {
        rawAccountId = trimmedName.slice(prefixWithColon.length).trim();
      }
    } else {
      const colonIdx = trimmedName.indexOf(':');
      if (colonIdx !== -1) {
        labelIssuer = trimmedName.slice(0, colonIdx).trim();
        rawAccountId = trimmedName.slice(colonIdx + 1).trim();
      }
    }

    const issuer = (trimmedIssuer || labelIssuer).slice(0, MAX_ISSUER_LENGTH);
    const accountId = rawAccountId.slice(0, MAX_ACCOUNT_ID_LENGTH);
    const trimmedExtDisplayName = rawDisplayName.trim().slice(0, MAX_DISPLAY_NAME_LENGTH);
    const displayName =
      trimmedExtDisplayName || (issuer || accountId || 'Account').slice(0, MAX_DISPLAY_NAME_LENGTH);
    const trimmedBrandSlug = rawBrandSlug.trim();
    const brandSlug =
      trimmedBrandSlug.length > 0 && trimmedBrandSlug.length <= MAX_BRAND_SLUG_LENGTH
        ? trimmedBrandSlug
        : undefined;
    const trimmedCustomColor = rawCustomColor.trim();
    const customColor = HEX_COLOR_REGEX.test(trimmedCustomColor) ? trimmedCustomColor : undefined;

    const secret = encodeBase32(secretCopy);
    const otpauthUri = serializeOtpAuthUri({
      type,
      issuer,
      accountId,
      secret,
      algorithm,
      digits,
      period,
      ...(counter !== undefined ? { counter } : {}),
    });

    return {
      account: {
        displayName,
        issuer,
        accountId,
        secret,
        type,
        algorithm,
        digits,
        period,
        ...(counter !== undefined ? { counter } : {}),
        ...(brandSlug !== undefined ? { brandSlug } : {}),
        ...(customColor !== undefined ? { customColor } : {}),
        otpauthUri,
      },
      skipped: null,
    };
  } finally {
    if (secretCopy !== null) {
      zeroize(secretCopy);
    }
  }
}

/**
 * Parse and validate a Google Authenticator `otpauth-migration://offline?data=...` URI.
 * Pure TypeScript zero-dependency Protobuf v3 decoder.
 */
export function parseOtpAuthMigrationUri(rawUri: string): ParsedMigrationBatch {
  const trimmed = rawUri.trim();
  if (trimmed.length === 0) {
    throw new InvalidMigrationUriError('Migration URI is empty');
  }
  if (trimmed.length > MAX_MIGRATION_URI_LENGTH) {
    throw new InvalidMigrationUriError('Migration URI exceeds maximum allowed length');
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch (cause) {
    throw new InvalidMigrationUriError('Malformed otpauth-migration URI', { cause });
  }

  if (url.protocol.toLowerCase() !== 'otpauth-migration:') {
    throw new InvalidMigrationUriError(`Invalid migration URI scheme: ${url.protocol}`);
  }
  if (url.hostname.toLowerCase() !== 'offline') {
    throw new InvalidMigrationUriError(`Invalid migration URI host: ${url.hostname}`);
  }
  if (url.username !== '' || url.password !== '' || url.port !== '') {
    throw new InvalidMigrationUriError('Migration URI must not contain userinfo or port');
  }
  if ((url.pathname !== '' && url.pathname !== '/') || url.hash !== '') {
    throw new InvalidMigrationUriError('Migration URI must not contain extra path or fragment');
  }

  const rawData = extractRawQueryParam(url.search, 'data');
  if (rawData === null) {
    throw new InvalidMigrationUriError('Migration URI is missing required data parameter');
  }

  const payloadBytes = decodeMigrationDataParam(rawData);

  const accounts: ExportedAccountRecord[] = [];
  const skipped: SkippedMigrationEntry[] = [];
  let version = 1;
  let batchSize = 1;
  let batchIndex = 0;
  let batchId = 0;
  let entryCount = 0;

  try {
    let offset = 0;
    while (offset < payloadBytes.length) {
      const { value: tag, nextOffset } = readVarint(payloadBytes, offset);
      offset = nextOffset;
      if (tag > MAX_PROTOBUF_TAG) {
        throw new InvalidMigrationUriError('Invalid protobuf field tag');
      }
      const fieldNumber = Number(tag >> 3n);
      const wireType = Number(tag & 0x07n);

      if (fieldNumber === 0) {
        throw new InvalidMigrationUriError('Invalid protobuf field number 0');
      }

      switch (fieldNumber) {
        case 1: {
          if (wireType !== 2) {
            throw new InvalidMigrationUriError(
              'Invalid wire type for MigrationPayload.otp_parameters'
            );
          }
          entryCount += 1;
          if (entryCount > MAX_MIGRATION_ACCOUNTS_PER_BATCH) {
            throw new InvalidMigrationUriError('Migration batch exceeds maximum account count');
          }
          const { slice, nextOffset: after } = readLengthDelimited(payloadBytes, offset);
          offset = after;
          const decoded = decodeOtpParameters(slice, entryCount - 1);
          if (decoded.account !== null) {
            accounts.push(decoded.account);
          } else if (decoded.skipped !== null) {
            skipped.push(decoded.skipped);
          }
          break;
        }
        case 2: {
          if (wireType !== 0) {
            throw new InvalidMigrationUriError('Invalid wire type for MigrationPayload.version');
          }
          const res = readVarint(payloadBytes, offset);
          offset = res.nextOffset;
          version = Number(BigInt.asIntN(32, res.value));
          break;
        }
        case 3: {
          if (wireType !== 0) {
            throw new InvalidMigrationUriError('Invalid wire type for MigrationPayload.batch_size');
          }
          const res = readVarint(payloadBytes, offset);
          offset = res.nextOffset;
          batchSize = Number(BigInt.asIntN(32, res.value));
          break;
        }
        case 4: {
          if (wireType !== 0) {
            throw new InvalidMigrationUriError(
              'Invalid wire type for MigrationPayload.batch_index'
            );
          }
          const res = readVarint(payloadBytes, offset);
          offset = res.nextOffset;
          batchIndex = Number(BigInt.asIntN(32, res.value));
          break;
        }
        case 5: {
          if (wireType !== 0) {
            throw new InvalidMigrationUriError('Invalid wire type for MigrationPayload.batch_id');
          }
          const res = readVarint(payloadBytes, offset);
          offset = res.nextOffset;
          batchId = Number(BigInt.asIntN(32, res.value));
          break;
        }
        default: {
          offset = skipField(payloadBytes, offset, wireType);
          break;
        }
      }
    }
  } finally {
    zeroize(payloadBytes);
  }

  if (version < 0) {
    throw new InvalidMigrationUriError(`Invalid migration payload version: ${version}`);
  }
  if (!Number.isInteger(version) || version < 0) {
    throw new InvalidMigrationUriError(`Invalid migration payload version: ${version}`);
  }
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_MIGRATION_BATCH_SIZE) {
    throw new InvalidMigrationUriError(`Invalid migration batch_size: ${batchSize}`);
  }
  if (!Number.isInteger(batchIndex) || batchIndex < 0 || batchIndex >= batchSize) {
    throw new InvalidMigrationUriError(
      `Invalid migration batch_index ${batchIndex} for batch_size ${batchSize}`
    );
  }
  if (accounts.length === 0 && skipped.length === 0) {
    throw new InvalidMigrationUriError('Migration QR contains no accounts');
  }

  return {
    version,
    batchSize,
    batchIndex,
    batchId,
    accounts,
    skipped,
  };
}

function encodeVarint(value: bigint): Uint8Array {
  let v = BigInt.asUintN(64, value);
  const bytes: number[] = [];
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Uint8Array.from(bytes);
}

function encodeTag(fieldNumber: number, wireType: number): Uint8Array {
  return encodeVarint(BigInt((fieldNumber << 3) | wireType));
}

function encodeLengthDelimited(fieldNumber: number, payload: Uint8Array): Uint8Array {
  const tag = encodeTag(fieldNumber, 2);
  const len = encodeVarint(BigInt(payload.byteLength));
  const out = new Uint8Array(tag.byteLength + len.byteLength + payload.byteLength);
  out.set(tag, 0);
  out.set(len, tag.byteLength);
  out.set(payload, tag.byteLength + len.byteLength);
  return out;
}

function encodeVarintField(fieldNumber: number, value: bigint): Uint8Array {
  const tag = encodeTag(fieldNumber, 0);
  const encoded = encodeVarint(value);
  const out = new Uint8Array(tag.byteLength + encoded.byteLength);
  out.set(tag, 0);
  out.set(encoded, tag.byteLength);
  return out;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Serialize accounts into a Google Authenticator `otpauth-migration://offline?data=...` URI
 * (for testing and interoperability).
 */
export function serializeOtpAuthMigrationUri(options: {
  accounts: readonly ExportedAccountRecord[];
  version?: number;
  batchSize?: number;
  batchIndex?: number;
  batchId?: number;
}): string {
  const version = options.version ?? 1;
  const batchSize = options.batchSize ?? 1;
  const batchIndex = options.batchIndex ?? 0;
  const batchId = options.batchId ?? 0;

  if (!Number.isInteger(version) || version < 0) {
    throw new InvalidMigrationUriError(`Invalid migration payload version: ${version}`);
  }
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_MIGRATION_BATCH_SIZE) {
    throw new InvalidMigrationUriError(`Invalid migration batch_size: ${batchSize}`);
  }
  if (!Number.isInteger(batchIndex) || batchIndex < 0 || batchIndex >= batchSize) {
    throw new InvalidMigrationUriError(
      `Invalid migration batch_index ${batchIndex} for batch_size ${batchSize}`
    );
  }

  const outerChunks: Uint8Array[] = [];
  const tempSecrets: Uint8Array[] = [];

  try {
    for (const account of options.accounts) {
      const secretBytes = decodeBase32(account.secret);
      tempSecrets.push(secretBytes);

      const name =
        account.issuer && account.accountId
          ? `${account.issuer}:${account.accountId}`
          : account.accountId || account.displayName;

      const algEnum =
        account.algorithm === 'SHA-256' ? 2n : account.algorithm === 'SHA-512' ? 3n : 1n;
      const digitsEnum = account.digits === 8 ? 2n : 1n;
      const typeEnum = account.type === 'hotp' ? 1n : 2n;

      const entryChunks: Uint8Array[] = [
        encodeLengthDelimited(1, secretBytes),
        encodeLengthDelimited(2, utf8ToBytes(name)),
      ];
      if (account.issuer) {
        entryChunks.push(encodeLengthDelimited(3, utf8ToBytes(account.issuer)));
      }
      entryChunks.push(encodeVarintField(4, algEnum));
      entryChunks.push(encodeVarintField(5, digitsEnum));
      entryChunks.push(encodeVarintField(6, typeEnum));
      if (account.type === 'hotp') {
        entryChunks.push(encodeVarintField(7, BigInt(account.counter ?? 0)));
      }

      // Backwards-compatible Protobuf v3 extension fields (ignored by standard parsers)
      const trimmedDisplayName = account.displayName.trim();
      const defaultDisplayName = account.issuer.trim() || account.accountId.trim() || 'Account';
      if (trimmedDisplayName && trimmedDisplayName !== defaultDisplayName) {
        entryChunks.push(encodeLengthDelimited(100, utf8ToBytes(trimmedDisplayName)));
      }
      if (account.type === 'totp' && account.period !== DEFAULT_TOTP_PERIOD) {
        entryChunks.push(encodeVarintField(101, BigInt(account.period)));
      }
      const trimmedBrandSlug = account.brandSlug?.trim();
      if (trimmedBrandSlug) {
        entryChunks.push(encodeLengthDelimited(102, utf8ToBytes(trimmedBrandSlug)));
      }
      if (account.customColor && HEX_COLOR_REGEX.test(account.customColor)) {
        entryChunks.push(encodeLengthDelimited(103, utf8ToBytes(account.customColor)));
      }
      if (account.digits === 7) {
        entryChunks.push(encodeVarintField(104, 7n));
      }

      outerChunks.push(encodeLengthDelimited(1, concatBytes(entryChunks)));
    }

    outerChunks.push(encodeVarintField(2, BigInt(version)));
    outerChunks.push(encodeVarintField(3, BigInt(batchSize)));
    outerChunks.push(encodeVarintField(4, BigInt(batchIndex)));
    outerChunks.push(encodeVarintField(5, BigInt(batchId)));

    const payload = concatBytes(outerChunks);
    try {
      const dataParam = encodeURIComponent(bytesToBase64(payload));
      return `otpauth-migration://offline?data=${dataParam}`;
    } finally {
      zeroize(payload);
    }
  } finally {
    for (const secret of tempSecrets) {
      zeroize(secret);
    }
  }
}

function generatePositiveBatchId(): number {
  const bytes = randomBytes(4);
  try {
    const id = ((bytes[0]! & 0x7f) << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!;
    return id === 0 ? 1 : id;
  } finally {
    zeroize(bytes);
  }
}

/**
 * Split accounts into compact static `otpauth-migration://` QR batch frames.
 */
export function encodeMigrationBatches(
  accounts: readonly ExportedAccountRecord[],
  options?: { maxAccountsPerBatch?: number; batchId?: number }
): MigrationBatchFrame[] {
  if (accounts.length === 0) {
    throw new InvalidMigrationUriError('Cannot encode an empty account list for QR transfer');
  }

  const maxAccountsPerBatch = options?.maxAccountsPerBatch ?? DEFAULT_MIGRATION_BATCH_ACCOUNT_LIMIT;
  if (
    !Number.isInteger(maxAccountsPerBatch) ||
    maxAccountsPerBatch < 1 ||
    maxAccountsPerBatch > MAX_MIGRATION_ACCOUNTS_PER_BATCH
  ) {
    throw new InvalidMigrationUriError(
      `Invalid maxAccountsPerBatch: ${maxAccountsPerBatch} (expected integer 1..${MAX_MIGRATION_ACCOUNTS_PER_BATCH})`
    );
  }

  const batchSize = Math.ceil(accounts.length / maxAccountsPerBatch);
  if (batchSize > MAX_MIGRATION_BATCH_SIZE) {
    throw new InvalidMigrationUriError(
      `Migration batch count ${batchSize} exceeds maximum allowed (${MAX_MIGRATION_BATCH_SIZE})`
    );
  }

  const batchId = options?.batchId ?? generatePositiveBatchId();
  const frames: MigrationBatchFrame[] = [];

  for (let batchIndex = 0; batchIndex < batchSize; batchIndex += 1) {
    const start = batchIndex * maxAccountsPerBatch;
    const slice = accounts.slice(start, start + maxAccountsPerBatch);
    const uri = serializeOtpAuthMigrationUri({
      accounts: slice,
      batchSize,
      batchIndex,
      batchId,
    });
    frames.push({
      batchId,
      batchIndex,
      batchSize,
      startAccountNumber: start + 1,
      endAccountNumber: start + slice.length,
      accountCount: slice.length,
      uri,
    });
  }

  return frames;
}

/**
 * Accumulator for multi-QR Google Authenticator exports (`batch_size > 1`).
 */
export class GoogleMigrationBatchAssembler {
  private batchId: number | null = null;
  private batchSize = 0;
  private readonly batches = new Map<number, ParsedMigrationBatch>();

  addUri(rawUri: string): MigrationBatchAddResult {
    const parsed = parseOtpAuthMigrationUri(rawUri);

    if (this.batchId === null) {
      this.batchId = parsed.batchId;
      this.batchSize = parsed.batchSize;
    } else if (parsed.batchId !== this.batchId || parsed.batchSize !== this.batchSize) {
      return {
        status: 'batch_mismatch',
        batchId: parsed.batchId,
        batchIndex: parsed.batchIndex,
        batchSize: parsed.batchSize,
        receivedCount: this.batches.size,
        isComplete: this.batches.size === this.batchSize,
        totalAccounts: this.countAccounts(),
        totalSkipped: this.countSkipped(),
      };
    }

    if (this.batches.has(parsed.batchIndex)) {
      return {
        status: 'duplicate',
        batchId: this.batchId,
        batchIndex: parsed.batchIndex,
        batchSize: this.batchSize,
        receivedCount: this.batches.size,
        isComplete: this.batches.size === this.batchSize,
        totalAccounts: this.countAccounts(),
        totalSkipped: this.countSkipped(),
      };
    }

    if (
      this.countAccounts() + this.countSkipped() + parsed.accounts.length + parsed.skipped.length >
      MAX_MIGRATION_TOTAL_ACCOUNTS
    ) {
      throw new InvalidMigrationUriError('Combined migration batches exceed maximum entry limit');
    }

    this.batches.set(parsed.batchIndex, parsed);

    return {
      status: 'accepted',
      batchId: this.batchId,
      batchIndex: parsed.batchIndex,
      batchSize: this.batchSize,
      receivedCount: this.batches.size,
      isComplete: this.batches.size === this.batchSize,
      totalAccounts: this.countAccounts(),
      totalSkipped: this.countSkipped(),
    };
  }

  getProgress(): MigrationBatchProgress {
    return {
      batchId: this.batchId,
      batchSize: this.batchSize,
      receivedIndices: [...this.batches.keys()].sort((a, b) => a - b),
      isComplete: this.batchSize > 0 && this.batches.size === this.batchSize,
      totalAccounts: this.countAccounts(),
      totalSkipped: this.countSkipped(),
    };
  }

  /** Returns all accounts accumulated so far, ordered by batchIndex ascending. */
  getAccounts(): ExportedAccountRecord[] {
    const out: ExportedAccountRecord[] = [];
    for (const index of [...this.batches.keys()].sort((a, b) => a - b)) {
      const batch = this.batches.get(index);
      if (batch) {
        out.push(...batch.accounts);
      }
    }
    return out;
  }

  getSkipped(): SkippedMigrationEntry[] {
    const out: SkippedMigrationEntry[] = [];
    for (const index of [...this.batches.keys()].sort((a, b) => a - b)) {
      const batch = this.batches.get(index);
      if (batch) {
        out.push(...batch.skipped);
      }
    }
    return out;
  }

  reset(): void {
    this.batchId = null;
    this.batchSize = 0;
    this.batches.clear();
  }

  private countAccounts(): number {
    let total = 0;
    for (const batch of this.batches.values()) {
      total += batch.accounts.length;
    }
    return total;
  }

  private countSkipped(): number {
    let total = 0;
    for (const batch of this.batches.values()) {
      total += batch.skipped.length;
    }
    return total;
  }
}
