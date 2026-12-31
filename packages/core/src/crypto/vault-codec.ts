import { z } from 'zod';
import { UnsupportedSchemaVersionError, VaultCryptoError } from '../errors.js';
import { VaultPayloadV1Schema, type VaultPayloadV1 } from '../vault/schema.js';
import { AES_GCM_IV_BYTES, AES_GCM_KEY_BYTES, decryptAesGcm, encryptAesGcm } from './aead.js';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  canonicalJson,
  randomBytes,
  utf8ToBytes,
  zeroize,
} from './encoding.js';

export const VAULT_FORMAT_ID = 'everywhere-auth-vault' as const;
export const VAULT_FORMAT_VERSION = 1 as const;
const MAX_VAULT_ENVELOPE_BYTES = 16 * 1024 * 1024;
const STRICT_BASE64_NO_WS_RE = /^[A-Za-z0-9+/]+=*$/;

export interface VaultEnvelopeV1 {
  format: 'everywhere-auth-vault';
  version: 1;
  vaultId: string;
  cipher: {
    name: 'AES-256-GCM';
    iv: string;
  };
  ciphertext: string;
}

const VaultEnvelopeV1Schema = z
  .object({
    format: z.literal(VAULT_FORMAT_ID),
    version: z.literal(VAULT_FORMAT_VERSION),
    vaultId: z.string().min(1).max(128),
    cipher: z
      .object({
        name: z.literal('AES-256-GCM'),
        iv: z.string().min(1).regex(STRICT_BASE64_NO_WS_RE),
      })
      .strict(),
    ciphertext: z.string().min(1).regex(STRICT_BASE64_NO_WS_RE),
  })
  .strict();

/** Generate a fresh 256-bit Vault Encryption Key (VEK). */
export function generateVek(): Uint8Array {
  return randomBytes(AES_GCM_KEY_BYTES);
}

function buildVaultAad(header: Omit<VaultEnvelopeV1, 'ciphertext'>): Uint8Array {
  return utf8ToBytes(canonicalJson(header));
}

/** Encrypt and serialize a `VaultPayloadV1` into a `vault.enc` envelope. */
export async function encodeVaultEnvelope(
  payload: VaultPayloadV1,
  vek: Uint8Array
): Promise<Uint8Array> {
  const parsed = VaultPayloadV1Schema.safeParse(payload);
  if (!parsed.success) {
    throw new VaultCryptoError('Vault payload failed schema validation', {
      cause: parsed.error,
    });
  }

  const validated = parsed.data;
  const iv = randomBytes(AES_GCM_IV_BYTES);
  const header: Omit<VaultEnvelopeV1, 'ciphertext'> = {
    format: VAULT_FORMAT_ID,
    version: VAULT_FORMAT_VERSION,
    vaultId: validated.vaultId,
    cipher: {
      name: 'AES-256-GCM',
      iv: bytesToBase64(iv),
    },
  };

  const aad = buildVaultAad(header);
  const plaintext = utf8ToBytes(JSON.stringify(validated));
  try {
    const { ciphertext } = await encryptAesGcm(vek, plaintext, aad, iv);

    const envelope: VaultEnvelopeV1 = {
      ...header,
      ciphertext: bytesToBase64(ciphertext),
    };
    return utf8ToBytes(JSON.stringify(envelope));
  } finally {
    zeroize(plaintext);
  }
}

/** Decode and authenticate a `vault.enc` envelope using the provided VEK. */
export async function decodeVaultEnvelope(
  bytes: Uint8Array,
  vek: Uint8Array
): Promise<VaultPayloadV1> {
  if (bytes.byteLength > MAX_VAULT_ENVELOPE_BYTES) {
    throw new VaultCryptoError('Vault envelope exceeds maximum allowed size');
  }

  let raw: unknown;
  try {
    raw = JSON.parse(bytesToUtf8(bytes));
  } catch (cause) {
    throw new VaultCryptoError('Invalid vault envelope JSON', { cause });
  }

  if (
    raw !== null &&
    typeof raw === 'object' &&
    'format' in raw &&
    raw.format === VAULT_FORMAT_ID &&
    'version' in raw &&
    typeof raw.version === 'number' &&
    raw.version !== VAULT_FORMAT_VERSION
  ) {
    throw new UnsupportedSchemaVersionError(raw.version);
  }

  const parsedEnvelope = VaultEnvelopeV1Schema.safeParse(raw);
  if (!parsedEnvelope.success) {
    throw new VaultCryptoError('Malformed vault envelope structure', {
      cause: parsedEnvelope.error,
    });
  }

  const envelope = parsedEnvelope.data;
  const iv = base64ToBytes(envelope.cipher.iv);
  const ciphertext = base64ToBytes(envelope.ciphertext);
  const aad = buildVaultAad({
    format: envelope.format,
    version: envelope.version,
    vaultId: envelope.vaultId,
    cipher: envelope.cipher,
  });

  const plaintextBytes = await decryptAesGcm(vek, iv, ciphertext, aad);
  let payloadRaw: unknown;
  try {
    payloadRaw = JSON.parse(bytesToUtf8(plaintextBytes));
  } catch {
    throw new VaultCryptoError('Decrypted vault payload is not valid JSON');
  } finally {
    zeroize(plaintextBytes);
  }

  const parsedPayload = VaultPayloadV1Schema.safeParse(payloadRaw);
  if (!parsedPayload.success) {
    throw new VaultCryptoError('Decrypted vault payload failed schema validation', {
      cause: parsedPayload.error,
    });
  }

  if (parsedPayload.data.vaultId !== envelope.vaultId) {
    throw new VaultCryptoError('Vault ID mismatch between envelope and payload');
  }

  return parsedPayload.data;
}
