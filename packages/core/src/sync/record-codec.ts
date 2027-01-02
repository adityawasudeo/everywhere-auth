import {
  AES_GCM_IV_BYTES,
  AES_GCM_TAG_BITS,
  decryptAesGcm,
  encryptAesGcm,
} from '../crypto/aead.js';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  canonicalJson,
  randomBytes,
  utf8ToBytes,
  zeroize,
} from '../crypto/encoding.js';
import { VaultCryptoError } from '../errors.js';
import { AccountRecordSchema, type AccountRecord } from '../vault/schema.js';
import {
  STRICT_BASE64_RE,
  SYNC_RECORD_MAX_CIPHERTEXT_B64_CHARS,
  SYNC_RECORD_MAX_PLAINTEXT_BYTES,
  SYNC_RECORD_PAD_BYTES,
} from './types.js';

const MIN_WIRE_BYTES = AES_GCM_IV_BYTES + SYNC_RECORD_PAD_BYTES + AES_GCM_TAG_BITS / 8;

function buildRecordAad(vaultId: string, recordId: string, clientRevision: number): Uint8Array {
  if (
    !vaultId ||
    !recordId ||
    vaultId.includes('|') ||
    recordId.includes('|') ||
    !Number.isSafeInteger(clientRevision) ||
    clientRevision < 1
  ) {
    throw new VaultCryptoError('Invalid sync record AAD metadata');
  }
  return utf8ToBytes(`ewa-sync-rec-v1|${vaultId}|${recordId}|${clientRevision}`);
}

/**
 * Pad plaintext bytes into a 512-byte bucket frame:
 * `[4-byte big-endian uint32 length][payload][random padding]`.
 */
export function padPlaintext(payload: Uint8Array): Uint8Array {
  if (payload.byteLength > SYNC_RECORD_MAX_PLAINTEXT_BYTES) {
    throw new VaultCryptoError(
      `Sync record plaintext exceeds maximum ${SYNC_RECORD_MAX_PLAINTEXT_BYTES} bytes`
    );
  }
  const minTotal = 4 + payload.byteLength;
  const paddedLength = Math.ceil(minTotal / SYNC_RECORD_PAD_BYTES) * SYNC_RECORD_PAD_BYTES;
  const frame = new Uint8Array(paddedLength);
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  view.setUint32(0, payload.byteLength, false);
  frame.set(payload, 4);

  const padLen = paddedLength - minTotal;
  if (padLen > 0) {
    const padBytes = randomBytes(padLen);
    frame.set(padBytes, minTotal);
    zeroize(padBytes);
  }
  return frame;
}

/** Validate and strip 512-byte bucket padding, returning a copy of the original payload. */
export function unpadPlaintext(frame: Uint8Array): Uint8Array {
  if (frame.byteLength < SYNC_RECORD_PAD_BYTES || frame.byteLength % SYNC_RECORD_PAD_BYTES !== 0) {
    throw new VaultCryptoError('Invalid padded sync record frame size');
  }
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const payloadLength = view.getUint32(0, false);
  if (payloadLength > frame.byteLength - 4 || payloadLength > SYNC_RECORD_MAX_PLAINTEXT_BYTES) {
    throw new VaultCryptoError('Invalid padded sync record payload length');
  }
  const expectedFrameLen =
    Math.ceil((4 + payloadLength) / SYNC_RECORD_PAD_BYTES) * SYNC_RECORD_PAD_BYTES;
  if (frame.byteLength !== expectedFrameLen) {
    throw new VaultCryptoError('Invalid padded sync record bucket size');
  }
  return frame.slice(4, 4 + payloadLength);
}

/**
 * Encrypt an `AccountRecord` (active or tombstone) into a single opaque Base64 string
 * containing `iv[12] || aesGcmCiphertextWithTag`.
 */
export async function encryptSyncRecord(
  vaultKey: Uint8Array,
  vaultId: string,
  record: AccountRecord
): Promise<string> {
  const sanitized: AccountRecord = record.deletedAt !== null ? { ...record, secret: '' } : record;
  const plaintext = utf8ToBytes(canonicalJson(sanitized));
  let padded: Uint8Array | null = null;
  let combined: Uint8Array | null = null;
  try {
    padded = padPlaintext(plaintext);
    const aad = buildRecordAad(vaultId, record.id, record.revision);
    const { iv, ciphertext } = await encryptAesGcm(vaultKey, padded, aad);
    combined = new Uint8Array(iv.byteLength + ciphertext.byteLength);
    combined.set(iv, 0);
    combined.set(ciphertext, iv.byteLength);
    return bytesToBase64(combined);
  } finally {
    zeroize(plaintext);
    if (padded) zeroize(padded);
    if (combined) zeroize(combined);
  }
}

/**
 * Decrypt and verify a padded sync record ciphertext, checking AAD binding
 * against `vaultId`, `recordId`, and `clientRevision`.
 */
export async function decryptSyncRecord(
  vaultKey: Uint8Array,
  vaultId: string,
  recordId: string,
  clientRevision: number,
  ciphertextB64: string
): Promise<AccountRecord> {
  if (
    ciphertextB64.length === 0 ||
    ciphertextB64.length > SYNC_RECORD_MAX_CIPHERTEXT_B64_CHARS ||
    ciphertextB64.length % 4 !== 0 ||
    !STRICT_BASE64_RE.test(ciphertextB64)
  ) {
    throw new VaultCryptoError('Sync record ciphertext is not valid Base64');
  }

  const raw = base64ToBytes(ciphertextB64);
  if (raw.byteLength < MIN_WIRE_BYTES) {
    throw new VaultCryptoError('Sync record ciphertext is too short');
  }

  const iv = raw.subarray(0, AES_GCM_IV_BYTES);
  const ct = raw.subarray(AES_GCM_IV_BYTES);
  const aad = buildRecordAad(vaultId, recordId, clientRevision);

  const padded = await decryptAesGcm(vaultKey, iv, ct, aad);
  let payload: Uint8Array | null = null;
  try {
    payload = unpadPlaintext(padded);
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(bytesToUtf8(payload));
    } catch {
      throw new VaultCryptoError('Decrypted sync record is not valid JSON');
    }

    const parsed = AccountRecordSchema.safeParse(parsedJson);
    if (!parsed.success) {
      throw new VaultCryptoError('Decrypted sync record failed schema validation');
    }
    const record = parsed.data;
    if (record.id !== recordId || record.revision !== clientRevision) {
      throw new VaultCryptoError('Decrypted sync record metadata mismatch');
    }
    return record.deletedAt !== null ? { ...record, secret: '' } : record;
  } finally {
    zeroize(padded);
    if (payload) zeroize(payload);
  }
}
