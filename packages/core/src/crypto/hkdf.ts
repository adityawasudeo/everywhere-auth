import { VaultCryptoError } from '../errors.js';
import { toBufferSource, utf8ToBytes, zeroize } from './encoding.js';

/** Derive a domain-separated key via Web Crypto HKDF-SHA256. */
export async function deriveHkdfKey(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: string | Uint8Array,
  lengthBytes = 32
): Promise<Uint8Array> {
  if (ikm.byteLength === 0) {
    throw new VaultCryptoError('HKDF input key material must not be empty');
  }
  if (!Number.isInteger(lengthBytes) || lengthBytes < 16 || lengthBytes > 64) {
    throw new VaultCryptoError(`HKDF output length must be between 16 and 64 bytes`);
  }

  const ikmSource = toBufferSource(ikm);
  const saltSource = toBufferSource(salt);
  const infoSource = toBufferSource(typeof info === 'string' ? utf8ToBytes(info) : info);
  try {
    const baseKey = await globalThis.crypto.subtle.importKey('raw', ikmSource, 'HKDF', false, [
      'deriveBits',
    ]);

    const bits = await globalThis.crypto.subtle.deriveBits(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: saltSource,
        info: infoSource,
      },
      baseKey,
      lengthBytes * 8
    );

    return new Uint8Array(bits);
  } finally {
    zeroize(ikmSource);
    zeroize(saltSource);
    zeroize(infoSource);
  }
}
