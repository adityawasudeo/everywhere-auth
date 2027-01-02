import {
  base64UrlToBytes,
  bytesToBase64Url,
  constantTimeEqual,
  randomBytes,
  toBufferSource,
  utf8ToBytes,
  zeroize,
} from '../crypto/encoding.js';
import { VaultCryptoError } from '../errors.js';
import { SYNC_MASTER_KEY_BYTES, sha256Bytes } from './key-hierarchy.js';

export const HEADER_AUTH_KEY = 'X-Ewa-Auth-Key';
export const HEADER_TIMESTAMP = 'X-Ewa-Timestamp';
export const HEADER_NONCE = 'X-Ewa-Nonce';
export const HEADER_SIGNATURE = 'X-Ewa-Signature';
export const HEADER_PAIR_TOKEN = 'X-Ewa-Pair-Token';

export const SYNC_NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/;

export interface SignedSyncHeaders {
  [HEADER_AUTH_KEY]: string;
  [HEADER_TIMESTAMP]: string;
  [HEADER_NONCE]: string;
  [HEADER_SIGNATURE]: string;
}

export async function buildCanonicalRequestString(
  method: string,
  path: string,
  timestamp: string,
  nonce: string,
  bodyBytes: Uint8Array
): Promise<string> {
  const bodyHash = await sha256Bytes(bodyBytes);
  try {
    return `${method.toUpperCase()}\n${path}\n${timestamp}\n${nonce}\n${bytesToBase64Url(bodyHash)}`;
  } finally {
    zeroize(bodyHash);
  }
}

async function computeHmacSha256(keyBytes: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  const keySource = toBufferSource(keyBytes);
  const msgSource = toBufferSource(message);
  try {
    const key = await globalThis.crypto.subtle.importKey(
      'raw',
      keySource,
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const sig = await globalThis.crypto.subtle.sign('HMAC', key, msgSource);
    return new Uint8Array(sig);
  } finally {
    zeroize(keySource);
    zeroize(msgSource);
  }
}

/**
 * Sign a sync HTTP request with HMAC-SHA256 using `authKey`.
 * Includes timestamp and random 16-byte nonce for replay protection.
 */
export async function signSyncRequest(params: {
  authKey: Uint8Array;
  method: string;
  path: string;
  body: string;
  timestampMs: number;
  nonce?: string;
}): Promise<SignedSyncHeaders> {
  if (params.authKey.byteLength !== SYNC_MASTER_KEY_BYTES) {
    throw new VaultCryptoError(`Sync AuthKey must be ${SYNC_MASTER_KEY_BYTES} bytes`);
  }
  const timestamp = String(Math.trunc(params.timestampMs));
  const nonce = params.nonce ?? bytesToBase64Url(randomBytes(16));
  if (!SYNC_NONCE_RE.test(nonce)) {
    throw new VaultCryptoError('Sync request nonce format is invalid');
  }
  const bodyBytes = utf8ToBytes(params.body);
  let canonicalBytes: Uint8Array | null = null;
  let signature: Uint8Array | null = null;
  try {
    const canonical = await buildCanonicalRequestString(
      params.method,
      params.path,
      timestamp,
      nonce,
      bodyBytes
    );
    canonicalBytes = utf8ToBytes(canonical);
    signature = await computeHmacSha256(params.authKey, canonicalBytes);
    return {
      [HEADER_AUTH_KEY]: bytesToBase64Url(params.authKey),
      [HEADER_TIMESTAMP]: timestamp,
      [HEADER_NONCE]: nonce,
      [HEADER_SIGNATURE]: bytesToBase64Url(signature),
    };
  } finally {
    zeroize(bodyBytes);
    if (canonicalBytes) zeroize(canonicalBytes);
    if (signature) zeroize(signature);
  }
}

/** Verify an incoming sync request signature and compare `SHA-256(authKey)` against `storedAuthVerifier`. */
export async function verifySyncRequestSignature(params: {
  method: string;
  path: string;
  bodyBytes: Uint8Array;
  authKeyHeader: string;
  timestampHeader: string;
  nonceHeader: string;
  signatureHeader: string;
  storedAuthVerifier: string;
}): Promise<boolean> {
  if (!SYNC_NONCE_RE.test(params.nonceHeader)) {
    return false;
  }

  let receivedAuthKey: Uint8Array | null = null;
  let receivedSig: Uint8Array | null = null;
  let storedVerifierBytes: Uint8Array | null = null;
  try {
    try {
      receivedAuthKey = base64UrlToBytes(params.authKeyHeader);
      receivedSig = base64UrlToBytes(params.signatureHeader);
      storedVerifierBytes = base64UrlToBytes(params.storedAuthVerifier);
    } catch {
      return false;
    }

    if (
      receivedAuthKey.byteLength !== SYNC_MASTER_KEY_BYTES ||
      storedVerifierBytes.byteLength !== SYNC_MASTER_KEY_BYTES ||
      receivedSig.byteLength !== 32
    ) {
      return false;
    }

    const computedVerifier = await sha256Bytes(receivedAuthKey);
    try {
      if (!constantTimeEqual(computedVerifier, storedVerifierBytes)) {
        return false;
      }

      const canonical = await buildCanonicalRequestString(
        params.method,
        params.path,
        params.timestampHeader,
        params.nonceHeader,
        params.bodyBytes
      );
      const canonicalBytes = utf8ToBytes(canonical);
      const expectedSig = await computeHmacSha256(receivedAuthKey, canonicalBytes);
      try {
        return constantTimeEqual(expectedSig, receivedSig);
      } finally {
        zeroize(canonicalBytes);
        zeroize(expectedSig);
      }
    } finally {
      zeroize(computedVerifier);
    }
  } finally {
    if (receivedAuthKey) zeroize(receivedAuthKey);
    if (receivedSig) zeroize(receivedSig);
    if (storedVerifierBytes) zeroize(storedVerifierBytes);
  }
}
