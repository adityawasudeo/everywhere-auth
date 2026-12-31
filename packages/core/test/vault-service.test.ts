import { ControllableTestClock, createMockPlatformAdapter } from '@everywhere-auth/platform';
import { describe, expect, it } from 'vitest';
import {
  AccountNotFoundError,
  AccountRecordSchema,
  bytesToBase64,
  bytesToUtf8,
  encodeVaultEnvelope,
  ExportedAccountRecordSchema,
  generateVek,
  InvalidAccountError,
  utf8ToBytes,
  VaultCryptoError,
  VaultLockedError,
  VaultService,
  VEK_STORAGE_KEY,
} from '../src/index.js';

describe('VaultService', () => {
  it('initializes encrypted vault, persists across instances, and stores zero plaintext on disk', async () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    const platform = createMockPlatformAdapter({ clock });
    let nextId = 1;
    const service1 = new VaultService(platform, { idGenerator: () => `id-${nextId++}` });

    expect(service1.isUnlocked()).toBe(false);
    expect(() => service1.listAccounts()).toThrow(VaultLockedError);

    const initialVault = await service1.initialize();
    expect(service1.isUnlocked()).toBe(true);
    expect(initialVault.accounts).toEqual([]);
    expect(await platform.secureStorage.getSecret(VEK_STORAGE_KEY)).not.toBeNull();

    const added = await service1.addAccount({
      displayName: 'GitHub Personal',
      issuer: 'GitHub',
      accountId: 'alice@github.invalid',
      secret: 'jbsw y3dp ehpk 3pxp',
    });
    expect(added.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(added.brandSlug).toBe('github');

    // Defensive clone check: mutating returned record does not mutate internal vault
    added.displayName = 'Mutated Outside';
    expect(service1.getAccount(added.id)?.displayName).toBe('GitHub Personal');

    // Zero-plaintext disk assertion (Security Invariant #3)
    const rawDiskBytes = await platform.vaultStorage.readEncryptedVault();
    expect(rawDiskBytes).not.toBeNull();
    const rawDiskText = bytesToUtf8(rawDiskBytes!);
    expect(rawDiskText).not.toContain('JBSWY3DPEHPK3PXP');
    expect(rawDiskText).not.toContain('alice@github.invalid');
    expect(rawDiskText).not.toContain('GitHub Personal');

    // Re-initializing while already unlocked replaces VEK cleanly
    const reinit = await service1.initialize();
    expect(reinit.accounts).toHaveLength(1);

    // Reload in a fresh VaultService instance sharing the same platform adapter
    const service2 = new VaultService(platform, { idGenerator: () => `id-${nextId++}` });
    const reloaded = await service2.initialize();
    expect(reloaded.accounts).toHaveLength(1);
    expect(reloaded.accounts[0]?.id).toBe(added.id);
    expect(service2.getAccount(added.id)?.secret).toBe('JBSWY3DPEHPK3PXP');
  });

  it('supports CRUD, scrubbed soft-delete tombstones, HOTP counter increments, search & sort', async () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    const platform = createMockPlatformAdapter({ clock });
    let nextId = 1;
    const service = new VaultService(platform, { idGenerator: () => `id-${nextId++}` });
    await service.initialize();

    const totp = await service.addAccount({
      displayName: 'Zeta Account',
      issuer: 'Zeta',
      accountId: 'z@example.com',
      secret: 'JBSWY3DPEHPK3PXP',
    });

    clock.advanceBy(1_000);
    const hotp = await service.addAccount({
      displayName: 'Alpha Hardware',
      issuer: 'Alpha',
      accountId: 'a@example.com',
      secret: 'GEZDGNBVGY3TQOJQ',
      type: 'hotp',
    });
    expect(hotp.counter).toBe(0);

    expect(service.listAccounts().map((a) => a.displayName)).toEqual([
      'Alpha Hardware',
      'Zeta Account',
    ]);
    expect(service.listAccounts({ query: 'zeta' })).toHaveLength(1);
    expect(service.listAccounts({ sortBy: 'createdAt' }).map((a) => a.id)).toEqual([
      totp.id,
      hotp.id,
    ]);

    const incremented = await service.incrementHotpCounter(hotp.id);
    expect(incremented.counter).toBe(1);
    expect(incremented.revision).toBe(2);
    await expect(service.incrementHotpCounter(totp.id)).rejects.toThrow(InvalidAccountError);

    const updated = await service.updateAccount(totp.id, {
      displayName: 'Zeta Updated',
      issuer: 'Zeta Corp',
      accountId: 'zeta@corp.invalid',
      customColor: '#1A73E8',
      brandSlug: null,
    });
    expect(updated.displayName).toBe('Zeta Updated');
    expect(updated.issuer).toBe('Zeta Corp');
    expect(updated.accountId).toBe('zeta@corp.invalid');
    expect(updated.customColor).toBe('#1A73E8');
    expect(updated.brandSlug).toBeUndefined();

    // Soft-delete hides from listAccounts, keeps tombstone, and scrubs live 2FA secret
    await service.deleteAccount(totp.id);
    expect(service.listAccounts().map((a) => a.id)).toEqual([hotp.id]);
    expect(service.getAccount(totp.id)).toBeNull();
    await expect(service.deleteAccount(totp.id)).rejects.toThrow(AccountNotFoundError);

    const reloaded = await service.initialize();
    const tombstone = reloaded.accounts.find((a) => a.id === totp.id);
    expect(tombstone?.deletedAt).not.toBeNull();
    expect(tombstone?.secret).toBe('');
  });

  it('keeps in-memory state atomic when storage write fails and handles missing/invalid VEK safely', async () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    const platform = createMockPlatformAdapter({ clock });
    const service = new VaultService(platform);
    await service.initialize();

    await service.addAccount({
      displayName: 'Saved Account',
      issuer: 'GitHub',
      secret: 'JBSWY3DPEHPK3PXP',
    });

    // Simulate storage failure on next write
    const origWrite = platform.vaultStorage.writeEncryptedVault;
    platform.vaultStorage.writeEncryptedVault = async () => {
      throw new Error('Disk full');
    };

    await expect(
      service.addAccount({
        displayName: 'Unpersisted Account',
        issuer: 'Slack',
        secret: 'GEZDGNBVGY3TQOJQ',
      })
    ).rejects.toThrow('Disk full');

    // In-memory vault must remain unmutated!
    expect(service.listAccounts().map((a) => a.displayName)).toEqual(['Saved Account']);
    platform.vaultStorage.writeEncryptedVault = origWrite;

    // Missing VEK when encrypted vault already exists must fail WITHOUT writing a bogus VEK
    await platform.secureStorage.deleteSecret(VEK_STORAGE_KEY);
    const freshService = new VaultService(platform);
    await expect(freshService.initialize()).rejects.toThrow(VaultCryptoError);
    expect(await platform.secureStorage.getSecret(VEK_STORAGE_KEY)).toBeNull();

    // Wrong-length VEK in secureStorage must fail cleanly
    await platform.secureStorage.setSecret(VEK_STORAGE_KEY, bytesToBase64(new Uint8Array(16)));
    await expect(freshService.initialize()).rejects.toThrow(VaultCryptoError);

    // wipeAllData still clears secureStorage even if deleteVault throws
    const origDelete = platform.vaultStorage.deleteVault;
    platform.vaultStorage.deleteVault = async () => {
      throw new Error('Unlink failed');
    };
    await expect(freshService.wipeAllData()).rejects.toThrow('Unlink failed');
    expect(await platform.secureStorage.getSecret(VEK_STORAGE_KEY)).toBeNull();
    platform.vaultStorage.deleteVault = origDelete;
  });

  it('supports lock, previewImport/commitImport, wipeAllData, and rejects tampered vault.enc', async () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    const platform = createMockPlatformAdapter({ clock });
    const service = new VaultService(platform);
    await service.initialize();

    const acc = await service.addAccount({
      displayName: 'Proton Mail',
      issuer: 'Proton',
      accountId: 'u@proton.me',
      secret: 'JBSWY3DPEHPK3PXP',
    });

    const ewaBytes = await service.exportEncrypted('backup-passphrase');
    const analysis = await service.previewImport(ewaBytes, 'backup-passphrase');
    expect(analysis.conflicts).toHaveLength(1);
    expect(analysis.conflicts[0]?.existing.id).toBe(acc.id);
    expect(service.listAccounts()).toHaveLength(1);

    const summary = await service.commitImport(analysis, new Map([[0, 'keep_both']]));
    expect(summary.keptBoth).toBe(1);
    expect(service.listAccounts()).toHaveLength(2);

    // Lock clears state across all operations
    service.lock();
    expect(service.isUnlocked()).toBe(false);
    expect(() => service.listAccounts()).toThrow(VaultLockedError);
    expect(() => service.getAccount(acc.id)).toThrow(VaultLockedError);
    await expect(service.exportEncrypted('backup-passphrase')).rejects.toThrow(VaultLockedError);

    // Tamper vault.enc vaultId -> fails AAD verification
    const rawVault = JSON.parse(bytesToUtf8((await platform.vaultStorage.readEncryptedVault())!));
    rawVault.vaultId = 'tampered-vault-id';
    await platform.vaultStorage.writeEncryptedVault(utf8ToBytes(JSON.stringify(rawVault)));
    await expect(service.initialize()).rejects.toThrow(VaultCryptoError);

    // Unauthenticated metadata smuggling in vault.enc -> strict schema rejects
    await platform.vaultStorage.writeEncryptedVault(
      utf8ToBytes(JSON.stringify({ ...rawVault, smuggled: true }))
    );
    await expect(service.initialize()).rejects.toThrow(VaultCryptoError);

    // Unsupported version, malformed envelope, and invalid JSON in vault.enc
    await platform.vaultStorage.writeEncryptedVault(
      utf8ToBytes(JSON.stringify({ ...rawVault, version: 2 }))
    );
    await expect(service.initialize()).rejects.toThrow(/Unsupported schema version/);

    await platform.vaultStorage.writeEncryptedVault(utf8ToBytes(JSON.stringify({ bad: true })));
    await expect(service.initialize()).rejects.toThrow(VaultCryptoError);

    await platform.vaultStorage.writeEncryptedVault(utf8ToBytes('{not-json'));
    await expect(service.initialize()).rejects.toThrow(VaultCryptoError);

    // encodeVaultEnvelope wraps schema errors as VaultCryptoError (never raw ZodError)
    await expect(
      encodeVaultEnvelope({ schemaVersion: 1, vaultId: '', accounts: [] }, generateVek())
    ).rejects.toThrow(VaultCryptoError);

    // Wipe clears vault and secureStorage
    await service.wipeAllData();
    expect(await platform.vaultStorage.readEncryptedVault()).toBeNull();
    expect(await platform.secureStorage.getSecret(VEK_STORAGE_KEY)).toBeNull();
  });

  it('validates account inputs, schemas, sorting, and missing-account error paths', async () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    const platform = createMockPlatformAdapter({ clock });
    const service = new VaultService(platform);
    await service.initialize();

    await expect(
      service.addAccount({ displayName: '   ', secret: 'JBSWY3DPEHPK3PXP' })
    ).rejects.toThrow(InvalidAccountError);
    await expect(
      service.addAccount({
        displayName: 'Long Issuer',
        issuer: 'x'.repeat(121),
        secret: 'JBSWY3DPEHPK3PXP',
      })
    ).rejects.toThrow(InvalidAccountError);
    await expect(
      service.addAccount({
        displayName: 'Long AccountId',
        accountId: 'x'.repeat(257),
        secret: 'JBSWY3DPEHPK3PXP',
      })
    ).rejects.toThrow(InvalidAccountError);
    await expect(
      service.addAccount({ displayName: 'Bad Period', secret: 'JBSWY3DPEHPK3PXP', period: 0 })
    ).rejects.toThrow(InvalidAccountError);
    await expect(
      service.addAccount({
        displayName: 'Bad Counter',
        secret: 'JBSWY3DPEHPK3PXP',
        type: 'hotp',
        counter: -1,
      })
    ).rejects.toThrow(InvalidAccountError);
    await expect(
      service.addAccount({
        displayName: 'Bad Color',
        secret: 'JBSWY3DPEHPK3PXP',
        customColor: 'red',
      })
    ).rejects.toThrow(InvalidAccountError);

    // Invalid attempts never poison the vault
    expect(service.listAccounts()).toEqual([]);

    // Direct schema validation checks (HOTP missing counter & invalid Base32)
    expect(
      AccountRecordSchema.safeParse({
        id: '1',
        displayName: 'Bad HOTP',
        issuer: '',
        accountId: '',
        secret: 'INVALID0189',
        type: 'hotp',
        algorithm: 'SHA-1',
        digits: 6,
        period: 30,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        deletedAt: null,
        revision: 1,
      }).success
    ).toBe(false);

    expect(
      ExportedAccountRecordSchema.safeParse({
        displayName: 'Bad Exported HOTP',
        issuer: '',
        accountId: '',
        secret: 'INVALID0189',
        type: 'hotp',
        algorithm: 'SHA-1',
        digits: 6,
        period: 30,
      }).success
    ).toBe(false);

    const a1 = await service.addAccount({
      displayName: 'B',
      issuer: 'Beta',
      secret: 'JBSWY3DPEHPK3PXP',
      brandSlug: 'github',
      customColor: '#112233',
    });
    const a2 = await service.addAccount({
      displayName: 'A',
      issuer: 'Alpha',
      secret: 'GEZDGNBVGY3TQOJQ',
    });

    expect(service.listAccounts({ sortBy: 'issuer' }).map((a) => a.id)).toEqual([a2.id, a1.id]);
    expect(service.getAccount('missing-id')).toBeNull();
    await expect(service.updateAccount('missing-id', { displayName: 'X' })).rejects.toThrow(
      AccountNotFoundError
    );
    await expect(service.incrementHotpCounter('missing-id')).rejects.toThrow(AccountNotFoundError);
    await expect(service.updateAccount(a1.id, { displayName: '' })).rejects.toThrow(
      InvalidAccountError
    );
    await expect(service.updateAccount(a1.id, { issuer: 'x'.repeat(121) })).rejects.toThrow(
      InvalidAccountError
    );
    await expect(service.updateAccount(a1.id, { accountId: 'x'.repeat(257) })).rejects.toThrow(
      InvalidAccountError
    );
    await expect(service.updateAccount(a1.id, { customColor: 'bad' })).rejects.toThrow(
      InvalidAccountError
    );
    const cleared = await service.updateAccount(a1.id, { customColor: null, brandSlug: 'slack' });
    expect(cleared.customColor).toBeUndefined();
    expect(cleared.brandSlug).toBe('slack');
  });
});
