import { describe, expect, it } from 'vitest';
import { createMockPlatformAdapter } from '@everywhere-auth/platform';
import {
  InvalidPassphraseOrCorruptFileError,
  UnsupportedSchemaVersionError,
  VEK_STORAGE_KEY,
  VaultCryptoError,
  VaultService,
  WeakPassphraseError,
  base64ToBytes,
  bytesToBase64,
  generateVek,
  parseWrappedVekEnvelope,
  unwrapVekWithPassphrase,
  wrapVekWithPassphrase,
} from '../src/index.js';

function flipFirstByteBase64(b64: string): string {
  const bytes = base64ToBytes(b64);
  bytes[0] = (bytes[0]! ^ 0xff) & 0xff;
  return bytesToBase64(bytes);
}

describe('vek-wrap', () => {
  it('round-trips a 256-bit VEK with Argon2id + AES-256-GCM', async () => {
    const vek = generateVek();
    const envelope = await wrapVekWithPassphrase(vek, 'correct-horse-battery');
    expect(envelope.format).toBe('everywhere-auth-wrapped-vek');
    expect(envelope.version).toBe(1);
    expect(envelope.kdf.name).toBe('argon2id');
    expect(envelope.kdf.memoryKiB).toBe(65536);
    expect(envelope.kdf.iterations).toBe(3);
    expect(envelope.kdf.parallelism).toBe(1);

    const parsed = parseWrappedVekEnvelope(JSON.stringify(envelope));
    expect(parsed).toEqual(envelope);

    const unwrapped = await unwrapVekWithPassphrase(envelope, 'correct-horse-battery');
    expect(unwrapped).toEqual(vek);
  });

  it('rejects wrong passphrase', async () => {
    const vek = generateVek();
    const envelope = await wrapVekWithPassphrase(vek, 'correct-horse-battery');
    await expect(unwrapVekWithPassphrase(envelope, 'wrong-passphrase')).rejects.toThrow(
      InvalidPassphraseOrCorruptFileError
    );
  });

  it('rejects weak/whitespace passphrase and invalid VEK length', async () => {
    const vek = generateVek();
    await expect(wrapVekWithPassphrase(vek, 'short')).rejects.toThrow(WeakPassphraseError);
    await expect(wrapVekWithPassphrase(vek, '        ')).rejects.toThrow(WeakPassphraseError);
    await expect(wrapVekWithPassphrase(new Uint8Array(16), 'valid-passphrase')).rejects.toThrow(
      VaultCryptoError
    );
  });

  it('rejects tampered salt, iv, ciphertext, kdf params, extra properties, and unsupported version', async () => {
    const vek = generateVek();
    const envelope = await wrapVekWithPassphrase(vek, 'correct-horse-battery');

    // Valid-length flipped salt, iv, and ciphertext must fail GCM authentication
    await expect(
      unwrapVekWithPassphrase(
        {
          ...envelope,
          kdf: { ...envelope.kdf, salt: flipFirstByteBase64(envelope.kdf.salt) },
        },
        'correct-horse-battery'
      )
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    await expect(
      unwrapVekWithPassphrase(
        {
          ...envelope,
          cipher: { ...envelope.cipher, iv: flipFirstByteBase64(envelope.cipher.iv) },
        },
        'correct-horse-battery'
      )
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    await expect(
      unwrapVekWithPassphrase(
        {
          ...envelope,
          ciphertext: flipFirstByteBase64(envelope.ciphertext),
        },
        'correct-horse-battery'
      )
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    const tamperedIterations = {
      ...envelope,
      kdf: { ...envelope.kdf, iterations: 4 },
    };
    await expect(
      unwrapVekWithPassphrase(JSON.stringify(tamperedIterations), 'correct-horse-battery')
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    const tamperedMemory = {
      ...envelope,
      kdf: { ...envelope.kdf, memoryKiB: 32768 },
    };
    await expect(
      unwrapVekWithPassphrase(JSON.stringify(tamperedMemory), 'correct-horse-battery')
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    const unsupportedVersion = {
      ...envelope,
      version: 99,
    };
    await expect(
      unwrapVekWithPassphrase(JSON.stringify(unsupportedVersion), 'correct-horse-battery')
    ).rejects.toThrow(UnsupportedSchemaVersionError);

    expect(parseWrappedVekEnvelope('')).toBeNull();
    expect(parseWrappedVekEnvelope('a'.repeat(9000))).toBeNull();
    expect(parseWrappedVekEnvelope('not-json')).toBeNull();
    expect(parseWrappedVekEnvelope('{"format":"wrong"}')).toBeNull();
    expect(parseWrappedVekEnvelope(JSON.stringify({ ...envelope, extra: true }))).toBeNull();
    expect(
      parseWrappedVekEnvelope(
        JSON.stringify({ ...envelope, kdf: { ...envelope.kdf, salt: 'AAAA' } })
      )
    ).toBeNull();

    await expect(unwrapVekWithPassphrase('', 'correct-horse-battery')).rejects.toThrow(
      InvalidPassphraseOrCorruptFileError
    );
    await expect(
      unwrapVekWithPassphrase('a'.repeat(9000), 'correct-horse-battery')
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);
    await expect(unwrapVekWithPassphrase('not-json', 'correct-horse-battery')).rejects.toThrow(
      InvalidPassphraseOrCorruptFileError
    );
    await expect(unwrapVekWithPassphrase(envelope, '')).rejects.toThrow(
      InvalidPassphraseOrCorruptFileError
    );
    await expect(
      unwrapVekWithPassphrase(
        { ...envelope, kdf: { ...envelope.kdf, salt: 'AAAA' } },
        'correct-horse-battery'
      )
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);
  });

  it('supports VaultService.initializeWithVek and exportVekCopy without touching VEK_STORAGE_KEY', async () => {
    const platform = createMockPlatformAdapter();
    const service = new VaultService(platform);
    const vek = generateVek();

    await expect(service.initializeWithVek(new Uint8Array(16))).rejects.toThrow(VaultCryptoError);

    await service.initializeWithVek(vek);
    expect(await platform.secureStorage.getSecret(VEK_STORAGE_KEY)).toBeNull();
    expect(service.exportVekCopy()).toEqual(vek);

    await service.addAccount({
      displayName: 'GitHub',
      issuer: 'GitHub',
      accountId: 'alice@example.com',
      secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
    });

    service.lock();
    // Wrong VEK must fail to decrypt existing vault.enc
    await expect(service.initializeWithVek(generateVek())).rejects.toThrow(VaultCryptoError);

    await service.initializeWithVek(vek);
    expect(service.listAccounts()).toHaveLength(1);
  });
});
