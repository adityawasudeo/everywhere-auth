import {
  AES_GCM_IV_BYTES,
  AES_GCM_TAG_BITS,
  decryptAesGcm,
  encryptAesGcm,
} from '../crypto/aead.js';
import {
  base64ToBytes,
  base64UrlToBytes,
  bytesToBase64,
  bytesToBase64Url,
  bytesToUtf8,
  canonicalJson,
  toBufferSource,
  utf8ToBytes,
  zeroize,
} from '../crypto/encoding.js';
import { deriveHkdfKey } from '../crypto/hkdf.js';
import { SyncPairingError } from '../errors.js';
import { SYNC_MASTER_KEY_BYTES, normalizeSyncServerUrl, sha256Bytes } from './key-hierarchy.js';
import {
  PairingBlobPayloadSchema,
  PairingUriPayloadSchema,
  STRICT_BASE64_RE,
  SYNC_PAIRING_MAX_CIPHERTEXT_B64_CHARS,
  type DecodedPairingUri,
  type PairingBlobPayload,
} from './types.js';

export const PAIRING_URI_PREFIX = 'ewapair1:';
export const P256_PUBLIC_KEY_RAW_BYTES = 65;

const HKDF_PAIR_KEY_INFO_PREFIX = 'everywhere-auth-pair-key-v1|';
const HKDF_PAIR_SAS_INFO_PREFIX = 'everywhere-auth-pair-sas-v1|';

/**
 * Matches ASCII/C1 control characters and invisible/BiDi formatting characters
 * that could spoof multi-line or visually reversed approval prompts.
 */
function isUnsafeDeviceLabelCharCode(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x061c ||
    (code >= 0x200b && code <= 0x200f) ||
    code === 0x2028 ||
    code === 0x2029 ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff
  );
}

export interface EphemeralPairingKeyPair {
  privateKey: CryptoKey;
  publicKeyRaw: Uint8Array;
}

/** Check raw uncompressed P-256 public key shape (`65` bytes starting with `0x04`). */
export function isValidP256PublicKeyBytes(raw: Uint8Array): boolean {
  return raw.byteLength === P256_PUBLIC_KEY_RAW_BYTES && raw[0] === 0x04;
}

/** Validate that a device label is 1..40 trimmed chars with no control or BiDi spoofing characters. */
export function isValidDeviceLabel(label: string): boolean {
  const trimmed = label.trim();
  if (trimmed.length < 1 || trimmed.length > 40) {
    return false;
  }
  for (let i = 0; i < trimmed.length; i += 1) {
    if (isUnsafeDeviceLabelCharCode(trimmed.charCodeAt(i))) {
      return false;
    }
  }
  return true;
}

/** Sanitize an arbitrary device label for safe display and pairing requests. */
export function sanitizeDeviceLabel(label: string): string {
  let stripped = '';
  for (let i = 0; i < label.length; i += 1) {
    const code = label.charCodeAt(i);
    if (!isUnsafeDeviceLabelCharCode(code)) {
      stripped += label[i];
    }
  }
  const cleaned = stripped.trim().slice(0, 40).trim();
  return cleaned || 'New Device';
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) {
    total += p.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

/** Validate raw bytes as an uncompressed P-256 curve point via Web Crypto `importKey`. */
export async function validateP256PublicKey(raw: Uint8Array): Promise<CryptoKey> {
  if (!isValidP256PublicKeyBytes(raw)) {
    throw new SyncPairingError('Invalid peer ECDH P-256 public key format');
  }
  try {
    return await globalThis.crypto.subtle.importKey(
      'raw',
      toBufferSource(raw),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      []
    );
  } catch (cause) {
    throw new SyncPairingError('Invalid peer ECDH P-256 public key point', { cause });
  }
}

/** Generate an ephemeral non-extractable ECDH P-256 keypair for pairing. */
export async function generateEphemeralPairingKeyPair(): Promise<EphemeralPairingKeyPair> {
  const keyPair = (await globalThis.crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  )) as CryptoKeyPair;
  const raw = await globalThis.crypto.subtle.exportKey('raw', keyPair.publicKey);
  return {
    privateKey: keyPair.privateKey,
    publicKeyRaw: new Uint8Array(raw),
  };
}

/** Encode a public-key-only `ewapair1:` QR URI (contains zero secrets). */
export function encodePairingUri(serverUrl: string, pairId: string, pk1Raw: Uint8Array): string {
  if (!isValidP256PublicKeyBytes(pk1Raw)) {
    throw new SyncPairingError(
      `Pairing public key must be an uncompressed ${P256_PUBLIC_KEY_RAW_BYTES}-byte P-256 point`
    );
  }
  const normalizedUrl = normalizeSyncServerUrl(serverUrl);
  const json = canonicalJson({
    s: normalizedUrl,
    p: pairId,
    k: bytesToBase64Url(pk1Raw),
  });
  return `${PAIRING_URI_PREFIX}${bytesToBase64Url(utf8ToBytes(json))}`;
}

/** Decode and strictly validate an `ewapair1:` QR URI. */
export function decodePairingUri(uri: string): DecodedPairingUri {
  const trimmed = uri.trim();
  if (!trimmed.startsWith(PAIRING_URI_PREFIX)) {
    throw new SyncPairingError('Pairing URI must start with ewapair1:');
  }
  const encoded = trimmed.slice(PAIRING_URI_PREFIX.length);
  if (encoded.length === 0 || encoded.length > 2048) {
    throw new SyncPairingError('Pairing URI payload length is invalid');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(bytesToUtf8(base64UrlToBytes(encoded)));
  } catch (cause) {
    throw new SyncPairingError('Pairing URI payload is corrupted', { cause });
  }

  const parsed = PairingUriPayloadSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new SyncPairingError(
      `Invalid pairing URI payload: ${parsed.error.issues[0]?.message ?? 'schema mismatch'}`
    );
  }

  let serverUrl: string;
  try {
    serverUrl = normalizeSyncServerUrl(parsed.data.s);
  } catch (cause) {
    throw new SyncPairingError('Pairing URI contains an invalid server URL', { cause });
  }

  let pk1: Uint8Array;
  try {
    pk1 = base64UrlToBytes(parsed.data.k);
  } catch (cause) {
    throw new SyncPairingError('Pairing URI contains invalid public key encoding', { cause });
  }

  if (!isValidP256PublicKeyBytes(pk1)) {
    throw new SyncPairingError(
      `Pairing public key must be an uncompressed ${P256_PUBLIC_KEY_RAW_BYTES}-byte P-256 point`
    );
  }

  return {
    serverUrl,
    pairId: parsed.data.p,
    pk1,
  };
}

async function deriveSharedBits(
  privateKey: CryptoKey,
  peerPublicKeyRaw: Uint8Array
): Promise<Uint8Array> {
  const peerKey = await validateP256PublicKey(peerPublicKeyRaw);
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: 'ECDH', public: peerKey },
    privateKey,
    256
  );
  return new Uint8Array(bits);
}

/**
 * Derive the deterministic 6-digit SAS verification code from the ECDH shared secret
 * and full pairing transcript `(pairId, pk1Raw, pk2Raw)`.
 *
 * Because the SAS depends on `ECDH(sk1, pk2) == ECDH(sk2, pk1)`, an untrusted sync relay
 * cannot compute `sas2` or grind a substitute public key to collide with the displayed code.
 */
export async function derivePairingSasCode(params: {
  privateKey: CryptoKey;
  peerPublicKeyRaw: Uint8Array;
  pairId: string;
  pk1Raw: Uint8Array;
  pk2Raw: Uint8Array;
}): Promise<string> {
  if (!isValidP256PublicKeyBytes(params.pk1Raw) || !isValidP256PublicKeyBytes(params.pk2Raw)) {
    throw new SyncPairingError('Invalid ECDH public key format for SAS derivation');
  }

  const sharedBits = await deriveSharedBits(params.privateKey, params.peerPublicKeyRaw);
  let sasBytes: Uint8Array | null = null;
  try {
    const info = concatBytes(utf8ToBytes(HKDF_PAIR_SAS_INFO_PREFIX), params.pk1Raw, params.pk2Raw);
    sasBytes = await deriveHkdfKey(sharedBits, utf8ToBytes(params.pairId), info, 32);
    const view = new DataView(sasBytes.buffer, sasBytes.byteOffset, sasBytes.byteLength);
    const num = view.getUint32(0, false) % 1_000_000;
    return String(num).padStart(6, '0');
  } finally {
    zeroize(sharedBits);
    if (sasBytes) zeroize(sasBytes);
  }
}

/** Hash a host/join pairing token using SHA-256 (Base64URL). */
export async function computePairTokenHash(token: string): Promise<string> {
  const bytes = utf8ToBytes(token);
  let hash: Uint8Array | null = null;
  try {
    hash = await sha256Bytes(bytes);
    return bytesToBase64Url(hash);
  } finally {
    zeroize(bytes);
    if (hash) zeroize(hash);
  }
}

async function derivePairAesKey(params: {
  privateKey: CryptoKey;
  peerPublicKeyRaw: Uint8Array;
  pairId: string;
  pk1Raw: Uint8Array;
  pk2Raw: Uint8Array;
}): Promise<Uint8Array> {
  if (!isValidP256PublicKeyBytes(params.pk1Raw) || !isValidP256PublicKeyBytes(params.pk2Raw)) {
    throw new SyncPairingError('Invalid ECDH public key format for pairing key derivation');
  }

  const sharedBits = await deriveSharedBits(params.privateKey, params.peerPublicKeyRaw);
  try {
    const info = concatBytes(utf8ToBytes(HKDF_PAIR_KEY_INFO_PREFIX), params.pk1Raw, params.pk2Raw);
    return await deriveHkdfKey(sharedBits, utf8ToBytes(params.pairId), info, 32);
  } finally {
    zeroize(sharedBits);
  }
}

function buildPairBlobAad(pairId: string, pk1Raw: Uint8Array, pk2Raw: Uint8Array): Uint8Array {
  return utf8ToBytes(
    `ewa-pair-v1|${pairId}|${bytesToBase64Url(pk1Raw)}|${bytesToBase64Url(pk2Raw)}`
  );
}

/** Encrypt `{ vaultId, masterKey }` with the ephemeral ECDH-derived AES-256-GCM key. */
export async function encryptPairingPayload(params: {
  privateKey: CryptoKey;
  peerPublicKeyRaw: Uint8Array;
  pairId: string;
  pk1Raw: Uint8Array;
  pk2Raw: Uint8Array;
  vaultId: string;
  masterKey: Uint8Array;
}): Promise<string> {
  if (params.masterKey.byteLength !== SYNC_MASTER_KEY_BYTES) {
    throw new SyncPairingError(`MasterKey must be ${SYNC_MASTER_KEY_BYTES} bytes`);
  }
  const pairKey = await derivePairAesKey({
    privateKey: params.privateKey,
    peerPublicKeyRaw: params.peerPublicKeyRaw,
    pairId: params.pairId,
    pk1Raw: params.pk1Raw,
    pk2Raw: params.pk2Raw,
  });
  const plaintext = utf8ToBytes(
    canonicalJson({
      vaultId: params.vaultId,
      masterKey: bytesToBase64Url(params.masterKey),
    })
  );
  let combined: Uint8Array | null = null;
  try {
    const aad = buildPairBlobAad(params.pairId, params.pk1Raw, params.pk2Raw);
    const { iv, ciphertext } = await encryptAesGcm(pairKey, plaintext, aad);
    combined = new Uint8Array(iv.byteLength + ciphertext.byteLength);
    combined.set(iv, 0);
    combined.set(ciphertext, iv.byteLength);
    return bytesToBase64(combined);
  } finally {
    zeroize(pairKey);
    zeroize(plaintext);
    if (combined) zeroize(combined);
  }
}

/** Decrypt `{ vaultId, masterKey }` using the ephemeral ECDH-derived AES-256-GCM key. */
export async function decryptPairingPayload(params: {
  privateKey: CryptoKey;
  peerPublicKeyRaw: Uint8Array;
  pairId: string;
  pk1Raw: Uint8Array;
  pk2Raw: Uint8Array;
  ciphertextB64: string;
}): Promise<PairingBlobPayload> {
  if (
    params.ciphertextB64.length === 0 ||
    params.ciphertextB64.length > SYNC_PAIRING_MAX_CIPHERTEXT_B64_CHARS ||
    params.ciphertextB64.length % 4 !== 0 ||
    !STRICT_BASE64_RE.test(params.ciphertextB64)
  ) {
    throw new SyncPairingError('Pairing blob is not valid Base64');
  }

  let raw: Uint8Array;
  try {
    raw = base64ToBytes(params.ciphertextB64);
  } catch (cause) {
    throw new SyncPairingError('Pairing blob is not valid Base64', { cause });
  }
  if (raw.byteLength < AES_GCM_IV_BYTES + AES_GCM_TAG_BITS / 8) {
    throw new SyncPairingError('Pairing blob is truncated');
  }

  const pairKey = await derivePairAesKey({
    privateKey: params.privateKey,
    peerPublicKeyRaw: params.peerPublicKeyRaw,
    pairId: params.pairId,
    pk1Raw: params.pk1Raw,
    pk2Raw: params.pk2Raw,
  });
  const iv = raw.subarray(0, AES_GCM_IV_BYTES);
  const ct = raw.subarray(AES_GCM_IV_BYTES);
  const aad = buildPairBlobAad(params.pairId, params.pk1Raw, params.pk2Raw);

  let plaintext: Uint8Array | null = null;
  try {
    try {
      plaintext = await decryptAesGcm(pairKey, iv, ct, aad);
    } catch (cause) {
      throw new SyncPairingError('Failed to decrypt pairing payload', { cause });
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(bytesToUtf8(plaintext));
    } catch (cause) {
      throw new SyncPairingError('Pairing payload is not valid JSON', { cause });
    }

    const parsed = PairingBlobPayloadSchema.safeParse(parsedJson);
    if (!parsed.success) {
      throw new SyncPairingError('Pairing payload failed schema validation');
    }

    const masterKey = base64UrlToBytes(parsed.data.masterKey);
    if (masterKey.byteLength !== SYNC_MASTER_KEY_BYTES) {
      zeroize(masterKey);
      throw new SyncPairingError('Pairing payload contains invalid MasterKey length');
    }

    return {
      vaultId: parsed.data.vaultId,
      masterKey,
    };
  } finally {
    zeroize(pairKey);
    if (plaintext) zeroize(plaintext);
  }
}
