import { describe, expect, it } from 'vitest';
import {
  ARGON2ID_PARAMS,
  ARGON2ID_SALT_BYTES,
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  canonicalJson,
  constantTimeEqual,
  decryptAesGcm,
  deriveArgon2idKey,
  deriveHkdfKey,
  encryptAesGcm,
  hashPin,
  randomBytes,
  utf8ToBytes,
  VaultCryptoError,
  verifyPin,
  WeakPassphraseError,
  zeroize,
} from '../src/index.js';

describe('Crypto AEAD, KDF & Encoding', () => {
  it('round-trips Base64 and rejects malformed Base64', () => {
    const samples = [
      new Uint8Array(0),
      new Uint8Array([1]),
      new Uint8Array([1, 2]),
      new Uint8Array([1, 2, 3]),
      randomBytes(37),
    ];

    for (const sample of samples) {
      const encoded = bytesToBase64(sample);
      expect(base64ToBytes(encoded)).toEqual(sample);
    }

    expect(() => base64ToBytes('abc')).toThrow(VaultCryptoError);
    expect(() => base64ToBytes('ab$d')).toThrow(VaultCryptoError);
    expect(() => base64ToBytes('a==d')).toThrow(VaultCryptoError);
    expect(() => base64ToBytes('ab\u00e9d')).toThrow(VaultCryptoError);
    // RFC 4648 §3.5: non-canonical trailing padding bits must be rejected
    expect(() => base64ToBytes('AB==')).toThrow(VaultCryptoError);
    expect(() => base64ToBytes('AAB=')).toThrow(VaultCryptoError);
    // Canonical zero trailing bits still decode properly
    expect(base64ToBytes('AA==')).toEqual(new Uint8Array([0]));
    expect(base64ToBytes('AAA=')).toEqual(new Uint8Array([0, 0]));
  });

  it('encrypts and decrypts AES-256-GCM with and without AAD, plus encoding edge cases', async () => {
    const key = randomBytes(32);
    const plaintext = utf8ToBytes('everywhere-auth-secret-payload');
    const aad = utf8ToBytes(canonicalJson({ v: 1, purpose: 'test', nested: [1, { b: 2, a: 1 }] }));

    const enc1 = await encryptAesGcm(key, plaintext, aad);
    const enc2 = await encryptAesGcm(key, plaintext, aad);
    expect(enc1.iv).not.toEqual(enc2.iv);

    const dec = await decryptAesGcm(key, enc1.iv, enc1.ciphertext, aad);
    expect(bytesToUtf8(dec)).toBe('everywhere-auth-secret-payload');

    // Round-trip without AAD
    const encNoAad = await encryptAesGcm(key, plaintext);
    const decNoAad = await decryptAesGcm(key, encNoAad.iv, encNoAad.ciphertext);
    expect(bytesToUtf8(decNoAad)).toBe('everywhere-auth-secret-payload');

    // canonicalJson preserves own __proto__ properties safely and strips undefined
    const parsedWithProto = JSON.parse('{"b":1,"__proto__":{"x":2}}') as Record<string, unknown>;
    expect(canonicalJson(parsedWithProto)).toBe('{"__proto__":{"x":2},"b":1}');
    expect(canonicalJson({ b: 1, a: undefined })).toBe('{"b":1}');

    // randomBytes chunks safely above 65,536 bytes
    expect(randomBytes(70_000).byteLength).toBe(70_000);

    // Wrong key
    await expect(decryptAesGcm(randomBytes(32), enc1.iv, enc1.ciphertext, aad)).rejects.toThrow(
      VaultCryptoError
    );

    // Tampered ciphertext
    const badCt = new Uint8Array(enc1.ciphertext);
    badCt[0] = (badCt[0]! ^ 0xff) & 0xff;
    await expect(decryptAesGcm(key, enc1.iv, badCt, aad)).rejects.toThrow(VaultCryptoError);

    // Tampered IV
    const badIv = new Uint8Array(enc1.iv);
    badIv[0] = (badIv[0]! ^ 0xff) & 0xff;
    await expect(decryptAesGcm(key, badIv, enc1.ciphertext, aad)).rejects.toThrow(VaultCryptoError);

    // Tampered AAD
    await expect(
      decryptAesGcm(key, enc1.iv, enc1.ciphertext, utf8ToBytes('tampered-aad'))
    ).rejects.toThrow(VaultCryptoError);

    // Invalid key/IV/truncated ciphertext lengths
    await expect(encryptAesGcm(new Uint8Array(16), plaintext)).rejects.toThrow(VaultCryptoError);
    await expect(encryptAesGcm(key, plaintext, undefined, new Uint8Array(8))).rejects.toThrow(
      VaultCryptoError
    );
    await expect(decryptAesGcm(new Uint8Array(16), enc1.iv, enc1.ciphertext)).rejects.toThrow(
      VaultCryptoError
    );
    await expect(decryptAesGcm(key, new Uint8Array(8), enc1.ciphertext)).rejects.toThrow(
      VaultCryptoError
    );
    await expect(decryptAesGcm(key, enc1.iv, new Uint8Array(8))).rejects.toThrow(VaultCryptoError);

    // Encoding helpers edge cases
    expect(() => bytesToUtf8(new Uint8Array([0xff, 0xfe]))).toThrow(VaultCryptoError);
    expect(() => randomBytes(-1)).toThrow(VaultCryptoError);
    expect(constantTimeEqual(new Uint8Array([1, 2]), new Uint8Array([1]))).toBe(false);
  });

  it('derives deterministic 32-byte keys with fixed Argon2id parameters', async () => {
    expect(ARGON2ID_PARAMS).toEqual({
      memoryKiB: 65536,
      iterations: 3,
      parallelism: 1,
      hashLength: 32,
    });

    const salt1 = randomBytes(ARGON2ID_SALT_BYTES);
    const salt2 = randomBytes(ARGON2ID_SALT_BYTES);

    const k1a = await deriveArgon2idKey('correct-horse-battery-staple', salt1);
    const k1b = await deriveArgon2idKey('correct-horse-battery-staple', salt1);
    const k2 = await deriveArgon2idKey('different-passphrase', salt1);
    const k3 = await deriveArgon2idKey('correct-horse-battery-staple', salt2);

    expect(k1a.byteLength).toBe(32);
    expect(constantTimeEqual(k1a, k1b)).toBe(true);
    expect(constantTimeEqual(k1a, k2)).toBe(false);
    expect(constantTimeEqual(k1a, k3)).toBe(false);

    await expect(deriveArgon2idKey('pass', new Uint8Array(8))).rejects.toThrow(VaultCryptoError);
    zeroize(k1a);
    expect(k1a.every((b) => b === 0)).toBe(true);
  });

  it('derives domain-separated keys with HKDF-SHA256', async () => {
    const ikm = randomBytes(32);
    const salt = randomBytes(16);

    const vaultKey = await deriveHkdfKey(ikm, salt, 'vault-key');
    const authKey = await deriveHkdfKey(ikm, salt, 'auth-key');

    expect(vaultKey.byteLength).toBe(32);
    expect(authKey.byteLength).toBe(32);
    expect(constantTimeEqual(vaultKey, authKey)).toBe(false);

    await expect(deriveHkdfKey(new Uint8Array(0), salt, 'vault-key')).rejects.toThrow(
      VaultCryptoError
    );
    await expect(deriveHkdfKey(ikm, salt, 'vault-key', 8)).rejects.toThrow(VaultCryptoError);
  });

  it('hashes and verifies local App Lock PINs', async () => {
    const record = await hashPin('847291');
    expect(record.algorithm).toBe('argon2id');
    expect(await verifyPin('847291', record)).toBe(true);
    expect(await verifyPin('000000', record)).toBe(false);
    expect(await verifyPin('', record)).toBe(false);
    expect(await verifyPin('847291', { ...record, salt: 'bad' })).toBe(false);
    expect(await verifyPin('847291', { ...record, salt: bytesToBase64(new Uint8Array(8)) })).toBe(
      false
    );
    expect(await verifyPin('847291', { ...record, hash: bytesToBase64(new Uint8Array(8)) })).toBe(
      false
    );
    await expect(hashPin('')).rejects.toThrow(WeakPassphraseError);
  });
});
