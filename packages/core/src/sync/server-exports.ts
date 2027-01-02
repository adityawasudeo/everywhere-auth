/**
 * Zero-WASM / pure Web Crypto subpath export for `services/sync-server`.
 * Guarantees `hash-wasm` is never pulled into the sync server bundle.
 */
export {
  base64UrlToBytes,
  bytesToBase64Url,
  constantTimeEqual,
  utf8ToBytes,
  zeroize,
} from '../crypto/encoding.js';
export { SYNC_MASTER_KEY_BYTES, sha256Bytes } from './key-hierarchy.js';
export {
  P256_PUBLIC_KEY_RAW_BYTES,
  computePairTokenHash,
  isValidDeviceLabel,
  isValidP256PublicKeyBytes,
} from './pairing.js';
export {
  HEADER_AUTH_KEY,
  HEADER_NONCE,
  HEADER_PAIR_TOKEN,
  HEADER_SIGNATURE,
  HEADER_TIMESTAMP,
  verifySyncRequestSignature,
} from './request-signer.js';
export {
  STRICT_BASE64_RE,
  SYNC_CLOCK_SKEW_MS,
  SYNC_MAX_PUSH_BATCH,
  SYNC_PAIRING_TTL_MS,
  type SyncAcceptedItem,
  type SyncPullItem,
  type SyncPushItem,
  type SyncRotateItem,
} from './types.js';
