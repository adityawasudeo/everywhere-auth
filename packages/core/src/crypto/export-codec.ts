import type { ClockProvider } from '@everywhere-auth/platform';
import { z } from 'zod';
import {
  InvalidPassphraseOrCorruptFileError,
  UnsupportedSchemaVersionError,
  VaultCryptoError,
  WeakPassphraseError,
} from '../errors.js';
import { serializeOtpAuthUri } from '../otp/otpauth-uri.js';
import {
  VaultExportPayloadV1Schema,
  type AccountRecord,
  type ExportedAccountRecord,
  type VaultExportPayloadV1,
} from '../vault/schema.js';
import { AES_GCM_IV_BYTES, decryptAesGcm, encryptAesGcm } from './aead.js';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  canonicalJson,
  randomBytes,
  utf8ToBytes,
  zeroize,
} from './encoding.js';
import { ARGON2ID_PARAMS, ARGON2ID_SALT_BYTES, deriveArgon2idKey } from './kdf.js';

export const MIN_EXPORT_PASSPHRASE_LENGTH = 8;
export const EXPORT_FORMAT_ID = 'everywhere-auth-export' as const;
export const EXPORT_FORMAT_VERSION = 1 as const;
const MAX_EXPORT_ENVELOPE_BYTES = 16 * 1024 * 1024;
const STRICT_BASE64_NO_WS_RE = /^[A-Za-z0-9+/]+=*$/;

export interface EwaExportEnvelopeV1 {
  format: 'everywhere-auth-export';
  version: 1;
  kdf: {
    name: 'argon2id';
    memoryKiB: 65536;
    iterations: 3;
    parallelism: 1;
    salt: string;
  };
  cipher: {
    name: 'AES-256-GCM';
    iv: string;
  };
  ciphertext: string;
}

const EwaExportEnvelopeV1Schema = z
  .object({
    format: z.literal(EXPORT_FORMAT_ID),
    version: z.literal(EXPORT_FORMAT_VERSION),
    kdf: z
      .object({
        name: z.literal('argon2id'),
        memoryKiB: z.literal(ARGON2ID_PARAMS.memoryKiB),
        iterations: z.literal(ARGON2ID_PARAMS.iterations),
        parallelism: z.literal(ARGON2ID_PARAMS.parallelism),
        salt: z.string().min(1).regex(STRICT_BASE64_NO_WS_RE),
      })
      .strict(),
    cipher: z
      .object({
        name: z.literal('AES-256-GCM'),
        iv: z.string().min(1).regex(STRICT_BASE64_NO_WS_RE),
      })
      .strict(),
    ciphertext: z.string().min(1).regex(STRICT_BASE64_NO_WS_RE),
  })
  .strict();

function toExportedRecord(account: AccountRecord): ExportedAccountRecord {
  return {
    id: account.id,
    displayName: account.displayName,
    issuer: account.issuer,
    accountId: account.accountId,
    secret: account.secret,
    type: account.type,
    algorithm: account.algorithm,
    digits: account.digits,
    period: account.period,
    ...(account.counter !== undefined ? { counter: account.counter } : {}),
    ...(account.brandSlug !== undefined ? { brandSlug: account.brandSlug } : {}),
    ...(account.customColor !== undefined ? { customColor: account.customColor } : {}),
    otpauthUri: serializeOtpAuthUri({
      type: account.type,
      issuer: account.issuer,
      accountId: account.accountId,
      secret: account.secret,
      algorithm: account.algorithm,
      digits: account.digits,
      period: account.period,
      ...(account.counter !== undefined ? { counter: account.counter } : {}),
    }),
  };
}

/** Export active accounts into a passphrase-encrypted `.ewa` backup envelope. */
export async function exportVaultToEwa(
  accounts: readonly AccountRecord[],
  passphrase: string,
  clock: ClockProvider
): Promise<Uint8Array> {
  if (passphrase.length < MIN_EXPORT_PASSPHRASE_LENGTH || passphrase.trim().length === 0) {
    throw new WeakPassphraseError(
      `Export passphrase must be at least ${MIN_EXPORT_PASSPHRASE_LENGTH} non-whitespace characters`
    );
  }

  const activeAccounts = accounts.filter((a) => a.deletedAt === null).map(toExportedRecord);
  const payload: VaultExportPayloadV1 = {
    schemaVersion: 1,
    exportedAt: new Date(clock.now()).toISOString(),
    accounts: activeAccounts,
  };

  const salt = randomBytes(ARGON2ID_SALT_BYTES);
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const derivedKey = await deriveArgon2idKey(passphrase, salt);

  try {
    const header: Omit<EwaExportEnvelopeV1, 'ciphertext'> = {
      format: EXPORT_FORMAT_ID,
      version: EXPORT_FORMAT_VERSION,
      kdf: {
        name: 'argon2id',
        memoryKiB: ARGON2ID_PARAMS.memoryKiB,
        iterations: ARGON2ID_PARAMS.iterations,
        parallelism: ARGON2ID_PARAMS.parallelism,
        salt: bytesToBase64(salt),
      },
      cipher: {
        name: 'AES-256-GCM',
        iv: bytesToBase64(iv),
      },
    };

    const aad = utf8ToBytes(canonicalJson(header));
    const plaintext = utf8ToBytes(JSON.stringify(payload));
    try {
      const { ciphertext } = await encryptAesGcm(derivedKey, plaintext, aad, iv);

      const envelope: EwaExportEnvelopeV1 = {
        ...header,
        ciphertext: bytesToBase64(ciphertext),
      };
      return utf8ToBytes(JSON.stringify(envelope));
    } finally {
      zeroize(plaintext);
    }
  } finally {
    zeroize(derivedKey);
  }
}

/** Decrypt and validate a passphrase-encrypted `.ewa` backup file. */
export async function importVaultFromEwa(
  bytes: Uint8Array,
  passphrase: string
): Promise<VaultExportPayloadV1> {
  if (bytes.byteLength > MAX_EXPORT_ENVELOPE_BYTES) {
    throw new InvalidPassphraseOrCorruptFileError('Export file exceeds maximum allowed size');
  }

  let raw: unknown;
  try {
    raw = JSON.parse(bytesToUtf8(bytes));
  } catch (cause) {
    throw new InvalidPassphraseOrCorruptFileError('Invalid .ewa export JSON', { cause });
  }

  if (
    raw !== null &&
    typeof raw === 'object' &&
    'format' in raw &&
    raw.format === EXPORT_FORMAT_ID &&
    'version' in raw &&
    typeof raw.version === 'number' &&
    raw.version !== EXPORT_FORMAT_VERSION
  ) {
    throw new UnsupportedSchemaVersionError(raw.version);
  }

  const parsedEnvelope = EwaExportEnvelopeV1Schema.safeParse(raw);
  if (!parsedEnvelope.success) {
    throw new InvalidPassphraseOrCorruptFileError('Invalid or tampered .ewa export header', {
      cause: parsedEnvelope.error,
    });
  }

  const envelope = parsedEnvelope.data;
  let salt: Uint8Array;
  let iv: Uint8Array;
  let ciphertext: Uint8Array;
  try {
    salt = base64ToBytes(envelope.kdf.salt);
    iv = base64ToBytes(envelope.cipher.iv);
    ciphertext = base64ToBytes(envelope.ciphertext);
  } catch (cause) {
    throw new InvalidPassphraseOrCorruptFileError('Malformed Base64 in .ewa export', { cause });
  }

  if (salt.byteLength !== ARGON2ID_SALT_BYTES || iv.byteLength !== AES_GCM_IV_BYTES) {
    throw new InvalidPassphraseOrCorruptFileError('Invalid KDF salt or cipher IV length');
  }

  const derivedKey = await deriveArgon2idKey(passphrase, salt);
  try {
    const aad = utf8ToBytes(
      canonicalJson({
        format: envelope.format,
        version: envelope.version,
        kdf: envelope.kdf,
        cipher: envelope.cipher,
      })
    );

    let plaintextBytes: Uint8Array;
    try {
      plaintextBytes = await decryptAesGcm(derivedKey, iv, ciphertext, aad);
    } catch (cause) {
      if (cause instanceof VaultCryptoError) {
        throw new InvalidPassphraseOrCorruptFileError(
          'Incorrect passphrase or corrupted .ewa file',
          { cause }
        );
      }
      throw cause;
    }

    let payloadRaw: unknown;
    try {
      payloadRaw = JSON.parse(bytesToUtf8(plaintextBytes));
    } catch {
      throw new InvalidPassphraseOrCorruptFileError('Corrupted .ewa payload JSON');
    } finally {
      zeroize(plaintextBytes);
    }

    const parsedPayload = VaultExportPayloadV1Schema.safeParse(payloadRaw);
    if (!parsedPayload.success) {
      throw new InvalidPassphraseOrCorruptFileError('Invalid .ewa inner payload schema', {
        cause: parsedPayload.error,
      });
    }

    return parsedPayload.data;
  } finally {
    zeroize(derivedKey);
  }
}
