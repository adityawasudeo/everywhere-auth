import { z } from 'zod';
import {
  InvalidPassphraseOrCorruptFileError,
  UnsupportedSchemaVersionError,
  VaultCryptoError,
  WeakPassphraseError,
} from '../errors.js';
import {
  AES_GCM_IV_BYTES,
  AES_GCM_KEY_BYTES,
  AES_GCM_TAG_BITS,
  decryptAesGcm,
  encryptAesGcm,
} from './aead.js';
import {
  base64ToBytes,
  bytesToBase64,
  canonicalJson,
  randomBytes,
  utf8ToBytes,
  zeroize,
} from './encoding.js';
import { ARGON2ID_PARAMS, ARGON2ID_SALT_BYTES, deriveArgon2idKey } from './kdf.js';

export const WRAPPED_VEK_FORMAT_ID = 'everywhere-auth-wrapped-vek' as const;
export const WRAPPED_VEK_VERSION = 1 as const;
export const WRAPPED_VEK_STORAGE_KEY = 'ewa_wrapped_vek_v1';
export const MIN_VAULT_PASSPHRASE_LENGTH = 8;

const MAX_WRAPPED_VEK_JSON_BYTES = 8 * 1024;
const AES_GCM_TAG_BYTES = AES_GCM_TAG_BITS / 8;
const EXPECTED_CIPHERTEXT_BYTES = AES_GCM_KEY_BYTES + AES_GCM_TAG_BYTES;
const STRICT_BASE64_NO_WS_RE = /^[A-Za-z0-9+/]+=*$/;

export const WrappedVekEnvelopeV1Schema = z
  .object({
    format: z.literal(WRAPPED_VEK_FORMAT_ID),
    version: z.literal(WRAPPED_VEK_VERSION),
    kdf: z
      .object({
        name: z.literal('argon2id'),
        memoryKiB: z.literal(ARGON2ID_PARAMS.memoryKiB),
        iterations: z.literal(ARGON2ID_PARAMS.iterations),
        parallelism: z.literal(ARGON2ID_PARAMS.parallelism),
        salt: z.string().regex(STRICT_BASE64_NO_WS_RE),
      })
      .strict(),
    cipher: z
      .object({
        name: z.literal('AES-256-GCM'),
        iv: z.string().regex(STRICT_BASE64_NO_WS_RE),
      })
      .strict(),
    ciphertext: z.string().regex(STRICT_BASE64_NO_WS_RE),
  })
  .strict();

export type WrappedVekEnvelopeV1 = z.infer<typeof WrappedVekEnvelopeV1Schema>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasValidEnvelopeByteLengths(envelope: WrappedVekEnvelopeV1): boolean {
  try {
    const salt = base64ToBytes(envelope.kdf.salt);
    const iv = base64ToBytes(envelope.cipher.iv);
    const ciphertext = base64ToBytes(envelope.ciphertext);
    return (
      salt.byteLength === ARGON2ID_SALT_BYTES &&
      iv.byteLength === AES_GCM_IV_BYTES &&
      ciphertext.byteLength === EXPECTED_CIPHERTEXT_BYTES
    );
  } catch {
    return false;
  }
}

/**
 * Safely parses and validates a serialized `WrappedVekEnvelopeV1` string.
 * Returns `null` on any malformed JSON, schema violation, or wrong byte length.
 */
export function parseWrappedVekEnvelope(raw: string): WrappedVekEnvelopeV1 | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_WRAPPED_VEK_JSON_BYTES) {
    return null;
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = WrappedVekEnvelopeV1Schema.safeParse(parsedJson);
  if (!result.success) {
    return null;
  }
  if (!hasValidEnvelopeByteLengths(result.data)) {
    return null;
  }
  return result.data;
}

/**
 * Wraps a 256-bit VEK using fixed-parameter Argon2id + AES-256-GCM with canonical JSON AAD.
 */
export async function wrapVekWithPassphrase(
  vek: Uint8Array,
  passphrase: string
): Promise<WrappedVekEnvelopeV1> {
  if (vek.byteLength !== AES_GCM_KEY_BYTES) {
    throw new VaultCryptoError(`Invalid VEK length: expected ${AES_GCM_KEY_BYTES} bytes`);
  }
  if (passphrase.trim().length < MIN_VAULT_PASSPHRASE_LENGTH) {
    throw new WeakPassphraseError(
      `Passphrase must be at least ${MIN_VAULT_PASSPHRASE_LENGTH} characters`
    );
  }

  const salt = randomBytes(ARGON2ID_SALT_BYTES);
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const header = {
    format: WRAPPED_VEK_FORMAT_ID,
    version: WRAPPED_VEK_VERSION,
    kdf: {
      name: 'argon2id' as const,
      memoryKiB: ARGON2ID_PARAMS.memoryKiB,
      iterations: ARGON2ID_PARAMS.iterations,
      parallelism: ARGON2ID_PARAMS.parallelism,
      salt: bytesToBase64(salt),
    },
    cipher: {
      name: 'AES-256-GCM' as const,
      iv: bytesToBase64(iv),
    },
  };
  const aad = utf8ToBytes(canonicalJson(header));

  const kek = await deriveArgon2idKey(passphrase, salt);
  try {
    const encrypted = await encryptAesGcm(kek, vek, aad, iv);
    return {
      ...header,
      ciphertext: bytesToBase64(encrypted.ciphertext),
    };
  } finally {
    zeroize(kek);
  }
}

/**
 * Unwraps a 256-bit VEK from a `WrappedVekEnvelopeV1` (or its JSON string).
 * Fails closed on tampered envelopes, unsupported versions, or wrong passphrases.
 */
export async function unwrapVekWithPassphrase(
  envelopeInput: WrappedVekEnvelopeV1 | string,
  passphrase: string
): Promise<Uint8Array> {
  let rawObject: unknown;
  if (typeof envelopeInput === 'string') {
    if (envelopeInput.length === 0 || envelopeInput.length > MAX_WRAPPED_VEK_JSON_BYTES) {
      throw new InvalidPassphraseOrCorruptFileError('Incorrect passphrase or corrupted vault key');
    }
    try {
      rawObject = JSON.parse(envelopeInput);
    } catch {
      throw new InvalidPassphraseOrCorruptFileError('Incorrect passphrase or corrupted vault key');
    }
  } else {
    rawObject = envelopeInput;
  }

  if (
    isPlainRecord(rawObject) &&
    rawObject['format'] === WRAPPED_VEK_FORMAT_ID &&
    rawObject['version'] !== undefined &&
    rawObject['version'] !== WRAPPED_VEK_VERSION
  ) {
    throw new UnsupportedSchemaVersionError(String(rawObject['version']));
  }

  const parsed = WrappedVekEnvelopeV1Schema.safeParse(rawObject);
  if (!parsed.success) {
    throw new InvalidPassphraseOrCorruptFileError('Incorrect passphrase or corrupted vault key');
  }

  if (passphrase.length === 0) {
    throw new InvalidPassphraseOrCorruptFileError('Incorrect passphrase or corrupted vault key');
  }

  const envelope = parsed.data;
  let salt: Uint8Array;
  let iv: Uint8Array;
  let ciphertext: Uint8Array;
  try {
    salt = base64ToBytes(envelope.kdf.salt);
    iv = base64ToBytes(envelope.cipher.iv);
    ciphertext = base64ToBytes(envelope.ciphertext);
  } catch {
    throw new InvalidPassphraseOrCorruptFileError('Incorrect passphrase or corrupted vault key');
  }

  if (
    salt.byteLength !== ARGON2ID_SALT_BYTES ||
    iv.byteLength !== AES_GCM_IV_BYTES ||
    ciphertext.byteLength !== EXPECTED_CIPHERTEXT_BYTES
  ) {
    throw new InvalidPassphraseOrCorruptFileError('Incorrect passphrase or corrupted vault key');
  }

  const header = {
    format: envelope.format,
    version: envelope.version,
    kdf: envelope.kdf,
    cipher: envelope.cipher,
  };
  const aad = utf8ToBytes(canonicalJson(header));

  const kek = await deriveArgon2idKey(passphrase, salt);
  let plaintext: Uint8Array;
  try {
    plaintext = await decryptAesGcm(kek, iv, ciphertext, aad);
  } catch (err) {
    throw new InvalidPassphraseOrCorruptFileError('Incorrect passphrase or corrupted vault key', {
      cause: err,
    });
  } finally {
    zeroize(kek);
  }

  if (plaintext.byteLength !== AES_GCM_KEY_BYTES) {
    zeroize(plaintext);
    throw new InvalidPassphraseOrCorruptFileError('Incorrect passphrase or corrupted vault key');
  }

  return plaintext;
}
