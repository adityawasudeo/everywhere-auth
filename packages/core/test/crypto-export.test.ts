import { ControllableTestClock } from '@everywhere-auth/platform';
import { describe, expect, it } from 'vitest';
import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  exportVaultToEwa,
  importVaultFromEwa,
  InvalidPassphraseOrCorruptFileError,
  UnsupportedSchemaVersionError,
  utf8ToBytes,
  WeakPassphraseError,
  type AccountRecord,
} from '../src/index.js';

function makeAccount(overrides: Partial<AccountRecord> = {}): AccountRecord {
  return {
    id: 'acc-1',
    displayName: 'GitHub Work',
    issuer: 'GitHub',
    accountId: 'alice@work.example',
    secret: 'JBSWY3DPEHPK3PXP',
    type: 'totp',
    algorithm: 'SHA-1',
    digits: 6,
    period: 30,
    brandSlug: 'github',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    revision: 1,
    ...overrides,
  };
}

describe('.ewa Encrypted Export & Import Codec', () => {
  it('round-trips active TOTP & HOTP accounts, excludes tombstones, and contains zero plaintext secrets', async () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    const activeTotp = makeAccount();
    const activeHotp = makeAccount({
      id: 'acc-hotp',
      displayName: 'YubiKey',
      issuer: 'Yubico',
      accountId: 'hw-1',
      secret: 'GEZDGNBVGY3TQOJQ',
      type: 'hotp',
      counter: 12,
      brandSlug: undefined,
      customColor: '#1D4ED8',
    });
    const tombstoned = makeAccount({
      id: 'acc-deleted',
      displayName: 'Deleted Account',
      issuer: 'DeletedIssuer',
      accountId: 'deleted@example.com',
      secret: 'MZXW6YTBOI',
      deletedAt: '2026-01-02T00:00:00.000Z',
    });

    const ewaBytes = await exportVaultToEwa(
      [activeTotp, activeHotp, tombstoned],
      'strong-passphrase-123',
      clock
    );
    const rawText = bytesToUtf8(ewaBytes);

    // Zero-plaintext assertion (Security Invariant #3)
    expect(rawText).not.toContain(activeTotp.secret);
    expect(rawText).not.toContain(activeTotp.displayName);
    expect(rawText).not.toContain(activeTotp.issuer);
    expect(rawText).not.toContain(activeTotp.accountId);
    expect(rawText).not.toContain(activeHotp.secret);
    expect(rawText).not.toContain(tombstoned.secret);

    const imported = await importVaultFromEwa(ewaBytes, 'strong-passphrase-123');
    expect(imported.schemaVersion).toBe(1);
    expect(imported.exportedAt).toBe(new Date(1_700_000_000_000).toISOString());
    expect(imported.accounts).toHaveLength(2);
    expect(imported.accounts[0]?.id).toBe('acc-1');
    expect(imported.accounts[0]?.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(imported.accounts[0]?.otpauthUri).toContain('otpauth://totp/');
    expect(imported.accounts[1]?.type).toBe('hotp');
    expect(imported.accounts[1]?.counter).toBe(12);
    expect(imported.accounts[1]?.customColor).toBe('#1D4ED8');
    expect(imported.accounts[1]?.otpauthUri).toContain('otpauth://hotp/');
  });

  it('rejects weak, whitespace-only, and wrong passphrases', async () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    await expect(exportVaultToEwa([makeAccount()], 'short', clock)).rejects.toThrow(
      WeakPassphraseError
    );
    await expect(exportVaultToEwa([makeAccount()], '        ', clock)).rejects.toThrow(
      WeakPassphraseError
    );

    const ewaBytes = await exportVaultToEwa([makeAccount()], 'correct-passphrase', clock);
    await expect(importVaultFromEwa(ewaBytes, 'wrong-passphrase')).rejects.toThrow(
      InvalidPassphraseOrCorruptFileError
    );
  });

  it('rejects tampered KDF params, salt, IV, ciphertext, extra smuggled keys, and unsupported versions', async () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    const ewaBytes = await exportVaultToEwa([makeAccount()], 'correct-passphrase', clock);
    const parsed = JSON.parse(bytesToUtf8(ewaBytes)) as {
      format: string;
      version: number;
      kdf: {
        name: string;
        memoryKiB: number;
        iterations: number;
        parallelism: number;
        salt: string;
      };
      cipher: { name: string; iv: string };
      ciphertext: string;
    };

    // KDF downgrade / memory-DoS tamper
    await expect(
      importVaultFromEwa(
        utf8ToBytes(JSON.stringify({ ...parsed, kdf: { ...parsed.kdf, memoryKiB: 1024 } })),
        'correct-passphrase'
      )
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    await expect(
      importVaultFromEwa(
        utf8ToBytes(JSON.stringify({ ...parsed, kdf: { ...parsed.kdf, iterations: 1 } })),
        'correct-passphrase'
      )
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    await expect(
      importVaultFromEwa(
        utf8ToBytes(JSON.stringify({ ...parsed, kdf: { ...parsed.kdf, parallelism: 2 } })),
        'correct-passphrase'
      )
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    // Valid-length flipped salt byte -> fails AAD / key derivation
    const flippedSalt = base64ToBytes(parsed.kdf.salt);
    flippedSalt[0] = (flippedSalt[0]! ^ 0xff) & 0xff;
    await expect(
      importVaultFromEwa(
        utf8ToBytes(
          JSON.stringify({ ...parsed, kdf: { ...parsed.kdf, salt: bytesToBase64(flippedSalt) } })
        ),
        'correct-passphrase'
      )
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    // Valid-length flipped IV byte -> fails AAD / GCM authentication
    const flippedIv = base64ToBytes(parsed.cipher.iv);
    flippedIv[0] = (flippedIv[0]! ^ 0xff) & 0xff;
    await expect(
      importVaultFromEwa(
        utf8ToBytes(
          JSON.stringify({
            ...parsed,
            cipher: { ...parsed.cipher, iv: bytesToBase64(flippedIv) },
          })
        ),
        'correct-passphrase'
      )
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    // Unauthenticated metadata smuggling (strict envelope rejects unknown keys)
    await expect(
      importVaultFromEwa(
        utf8ToBytes(JSON.stringify({ ...parsed, smuggled: 'evil' })),
        'correct-passphrase'
      )
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    // Unsupported version
    await expect(
      importVaultFromEwa(
        utf8ToBytes(JSON.stringify({ ...parsed, version: 2 })),
        'correct-passphrase'
      )
    ).rejects.toThrow(UnsupportedSchemaVersionError);

    // Tampered ciphertext
    const tamperedCt = { ...parsed, ciphertext: 'AAAA' + parsed.ciphertext.slice(4) };
    await expect(
      importVaultFromEwa(utf8ToBytes(JSON.stringify(tamperedCt)), 'correct-passphrase')
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    // Corrupt JSON
    await expect(
      importVaultFromEwa(utf8ToBytes('{bad-json'), 'correct-passphrase')
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    // Malformed Base64 salt and invalid salt length
    await expect(
      importVaultFromEwa(
        utf8ToBytes(JSON.stringify({ ...parsed, kdf: { ...parsed.kdf, salt: 'not_valid!' } })),
        'correct-passphrase'
      )
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    await expect(
      importVaultFromEwa(
        utf8ToBytes(JSON.stringify({ ...parsed, kdf: { ...parsed.kdf, salt: 'AAAA' } })),
        'correct-passphrase'
      )
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);
  });
});
