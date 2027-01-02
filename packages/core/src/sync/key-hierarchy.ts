import { z } from 'zod';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  bytesToUtf8,
  canonicalJson,
  randomBytes,
  toBufferSource,
  utf8ToBytes,
  zeroize,
} from '../crypto/encoding.js';
import { deriveHkdfKey } from '../crypto/hkdf.js';
import { InvalidRecoveryKeyError, VaultCryptoError } from '../errors.js';
import {
  RecoveryKeyPayloadSchema,
  SYNC_SERVER_URL_MAX_LENGTH,
  type DecodedRecoveryKey,
} from './types.js';

export const SYNC_MASTER_KEY_BYTES = 32;
export const RECOVERY_KEY_PREFIX = 'ewa-sync-v1:';

const HKDF_VAULT_KEY_INFO = 'everywhere-auth-sync-vault-key-v1';
const HKDF_AUTH_KEY_INFO = 'everywhere-auth-sync-auth-key-v1';
const ZERO_SALT_32 = new Uint8Array(32);
const UuidSchema = z.string().uuid();

export interface DerivedSyncKeys {
  vaultKey: Uint8Array;
  authKey: Uint8Array;
}

/** Generate a fresh 256-bit CSPRNG sync MasterKey. */
export function generateMasterKey(): Uint8Array {
  return randomBytes(SYNC_MASTER_KEY_BYTES);
}

/** Compute SHA-256 digest of arbitrary bytes using Web Crypto. */
export async function sha256Bytes(data: Uint8Array): Promise<Uint8Array> {
  const source = toBufferSource(data);
  try {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', source);
    return new Uint8Array(digest);
  } finally {
    zeroize(source);
  }
}

/**
 * Derive domain-separated `(vaultKey, authKey)` from a 256-bit `masterKey`
 * using HKDF-SHA256 with a fixed 32-byte zero salt.
 */
export async function deriveSyncKeys(masterKey: Uint8Array): Promise<DerivedSyncKeys> {
  if (masterKey.byteLength !== SYNC_MASTER_KEY_BYTES) {
    throw new VaultCryptoError(`Sync MasterKey must be ${SYNC_MASTER_KEY_BYTES} bytes`);
  }
  const vaultKey = await deriveHkdfKey(masterKey, ZERO_SALT_32, HKDF_VAULT_KEY_INFO, 32);
  try {
    const authKey = await deriveHkdfKey(masterKey, ZERO_SALT_32, HKDF_AUTH_KEY_INFO, 32);
    return { vaultKey, authKey };
  } catch (err) {
    zeroize(vaultKey);
    throw err;
  }
}

/** Compute the Base64URL-encoded SHA-256 auth verifier stored by the sync server. */
export async function computeAuthVerifier(authKey: Uint8Array): Promise<string> {
  if (authKey.byteLength !== SYNC_MASTER_KEY_BYTES) {
    throw new VaultCryptoError(`Sync AuthKey must be ${SYNC_MASTER_KEY_BYTES} bytes`);
  }
  const digest = await sha256Bytes(authKey);
  try {
    return bytesToBase64Url(digest);
  } finally {
    zeroize(digest);
  }
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === '127.0.0.1' || lower === 'localhost' || lower === '[::1]' || lower === '::1';
}

/**
 * Normalize and validate a sync server origin URL:
 * - Must be HTTPS, or HTTP strictly for loopback hosts (`127.0.0.1`, `localhost`, `[::1]`).
 * - Must not include credentials, non-root pathname, query string, or hash fragment.
 * - Must not exceed 512 characters.
 * - Strips trailing slashes (returns canonical origin).
 */
export function normalizeSyncServerUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new InvalidRecoveryKeyError('Sync server URL must not be empty');
  }
  if (trimmed.length > SYNC_SERVER_URL_MAX_LENGTH) {
    throw new InvalidRecoveryKeyError(
      `Sync server URL must be at most ${SYNC_SERVER_URL_MAX_LENGTH} characters`
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (cause) {
    throw new InvalidRecoveryKeyError('Sync server URL is invalid', { cause });
  }

  if (parsed.protocol === 'http:') {
    if (!isLoopbackHost(parsed.hostname)) {
      throw new InvalidRecoveryKeyError('Sync server URL must use HTTPS for non-loopback hosts');
    }
  } else if (parsed.protocol !== 'https:') {
    throw new InvalidRecoveryKeyError('Sync server URL must use HTTPS');
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new InvalidRecoveryKeyError('Sync server URL must not contain credentials');
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new InvalidRecoveryKeyError('Sync server URL must not contain a subpath');
  }
  if (parsed.search !== '') {
    throw new InvalidRecoveryKeyError('Sync server URL must not contain a query string');
  }
  if (parsed.hash !== '') {
    throw new InvalidRecoveryKeyError('Sync server URL must not contain a fragment');
  }

  const normalized = parsed.origin;
  if (normalized.length > SYNC_SERVER_URL_MAX_LENGTH) {
    throw new InvalidRecoveryKeyError(
      `Sync server URL must be at most ${SYNC_SERVER_URL_MAX_LENGTH} characters`
    );
  }
  return normalized;
}

/** Encode `{ serverUrl, vaultId, masterKey }` into a copyable `ewa-sync-v1:` Recovery Key. */
export function encodeRecoveryKey(
  serverUrl: string,
  vaultId: string,
  masterKey: Uint8Array
): string {
  if (!UuidSchema.safeParse(vaultId).success) {
    throw new InvalidRecoveryKeyError('Vault ID must be a valid UUID');
  }
  if (masterKey.byteLength !== SYNC_MASTER_KEY_BYTES) {
    throw new InvalidRecoveryKeyError(`MasterKey must be ${SYNC_MASTER_KEY_BYTES} bytes`);
  }
  const normalizedUrl = normalizeSyncServerUrl(serverUrl);
  const payload = canonicalJson({
    s: normalizedUrl,
    v: vaultId,
    k: bytesToBase64Url(masterKey),
  });
  const payloadBytes = utf8ToBytes(payload);
  try {
    return `${RECOVERY_KEY_PREFIX}${bytesToBase64Url(payloadBytes)}`;
  } finally {
    zeroize(payloadBytes);
  }
}

/** Decode and strictly validate an `ewa-sync-v1:` Recovery Key string. */
export function decodeRecoveryKey(recoveryKey: string): DecodedRecoveryKey {
  const trimmed = recoveryKey.trim();
  if (!trimmed.startsWith(RECOVERY_KEY_PREFIX)) {
    throw new InvalidRecoveryKeyError('Recovery key must start with ewa-sync-v1:');
  }

  const encoded = trimmed.slice(RECOVERY_KEY_PREFIX.length);
  if (encoded.length === 0 || encoded.length > 2048) {
    throw new InvalidRecoveryKeyError('Recovery key payload length is invalid');
  }

  let rawBytes: Uint8Array;
  let parsedJson: unknown;
  try {
    rawBytes = base64UrlToBytes(encoded);
  } catch (cause) {
    throw new InvalidRecoveryKeyError('Recovery key payload is corrupted', { cause });
  }

  try {
    try {
      parsedJson = JSON.parse(bytesToUtf8(rawBytes));
    } catch (cause) {
      throw new InvalidRecoveryKeyError('Recovery key payload is corrupted', { cause });
    }
  } finally {
    zeroize(rawBytes);
  }

  const parsed = RecoveryKeyPayloadSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new InvalidRecoveryKeyError(
      `Invalid recovery key payload: ${parsed.error.issues[0]?.message ?? 'schema mismatch'}`
    );
  }

  const serverUrl = normalizeSyncServerUrl(parsed.data.s);
  let masterKey: Uint8Array;
  try {
    masterKey = base64UrlToBytes(parsed.data.k);
  } catch (cause) {
    throw new InvalidRecoveryKeyError('Recovery key contains invalid MasterKey encoding', {
      cause,
    });
  }

  if (masterKey.byteLength !== SYNC_MASTER_KEY_BYTES) {
    zeroize(masterKey);
    throw new InvalidRecoveryKeyError(
      `Recovery key MasterKey must be ${SYNC_MASTER_KEY_BYTES} bytes`
    );
  }

  return {
    serverUrl,
    vaultId: parsed.data.v,
    masterKey,
  };
}
