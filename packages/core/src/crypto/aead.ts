import { VaultCryptoError } from '../errors.js';
import { randomBytes, toBufferSource, zeroize } from './encoding.js';

export const AES_GCM_KEY_BYTES = 32;
export const AES_GCM_IV_BYTES = 12;
export const AES_GCM_TAG_BITS = 128;

export interface AesGcmEncrypted {
  iv: Uint8Array;
  ciphertext: Uint8Array;
}

/**
 * Encrypt plaintext using AES-256-GCM with optional Additional Authenticated Data (AAD).
 *
 * WARNING: Never reuse an `ivOverride` with the same key; omit `ivOverride` to generate
 * a fresh 96-bit CSPRNG nonce automatically.
 */
export async function encryptAesGcm(
  key: Uint8Array,
  plaintext: Uint8Array,
  aad?: Uint8Array,
  ivOverride?: Uint8Array
): Promise<AesGcmEncrypted> {
  if (key.byteLength !== AES_GCM_KEY_BYTES) {
    throw new VaultCryptoError(`AES-256-GCM key must be ${AES_GCM_KEY_BYTES} bytes`);
  }
  const iv = ivOverride ? new Uint8Array(ivOverride) : randomBytes(AES_GCM_IV_BYTES);
  if (iv.byteLength !== AES_GCM_IV_BYTES) {
    throw new VaultCryptoError(`AES-256-GCM IV must be ${AES_GCM_IV_BYTES} bytes`);
  }

  const keySource = toBufferSource(key);
  const plaintextSource = toBufferSource(plaintext);
  try {
    const cryptoKey = await globalThis.crypto.subtle.importKey('raw', keySource, 'AES-GCM', false, [
      'encrypt',
    ]);

    const encrypted = await globalThis.crypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: toBufferSource(iv),
        tagLength: AES_GCM_TAG_BITS,
        ...(aad !== undefined ? { additionalData: toBufferSource(aad) } : {}),
      },
      cryptoKey,
      plaintextSource
    );

    return {
      iv,
      ciphertext: new Uint8Array(encrypted),
    };
  } finally {
    zeroize(keySource);
    zeroize(plaintextSource);
  }
}

/** Decrypt AES-256-GCM ciphertext and verify its authentication tag and optional AAD. */
export async function decryptAesGcm(
  key: Uint8Array,
  iv: Uint8Array,
  ciphertext: Uint8Array,
  aad?: Uint8Array
): Promise<Uint8Array> {
  if (key.byteLength !== AES_GCM_KEY_BYTES) {
    throw new VaultCryptoError(`AES-256-GCM key must be ${AES_GCM_KEY_BYTES} bytes`);
  }
  if (iv.byteLength !== AES_GCM_IV_BYTES) {
    throw new VaultCryptoError(`AES-256-GCM IV must be ${AES_GCM_IV_BYTES} bytes`);
  }
  if (ciphertext.byteLength < AES_GCM_TAG_BITS / 8) {
    throw new VaultCryptoError('AES-256-GCM ciphertext is truncated');
  }

  const keySource = toBufferSource(key);
  try {
    const cryptoKey = await globalThis.crypto.subtle.importKey('raw', keySource, 'AES-GCM', false, [
      'decrypt',
    ]);

    const decrypted = await globalThis.crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toBufferSource(iv),
        tagLength: AES_GCM_TAG_BITS,
        ...(aad !== undefined ? { additionalData: toBufferSource(aad) } : {}),
      },
      cryptoKey,
      toBufferSource(ciphertext)
    );
    return new Uint8Array(decrypted);
  } catch (cause) {
    throw new VaultCryptoError('AES-GCM authentication failed', { cause });
  } finally {
    zeroize(keySource);
  }
}
