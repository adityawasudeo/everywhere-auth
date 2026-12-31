import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_VAULT_BYTES } from '../src/ipc-schema.js';
import { createVaultFileStore } from '../src/vault-fs.js';

describe('createVaultFileStore', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ewa-vault-fs-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('returns null when vault.enc does not exist', async () => {
    const store = createVaultFileStore(tmpDir);
    expect(await store.readEncryptedVault()).toBeNull();
  });

  it('writes and reads back identical bytes atomically without leftover tmp files', async () => {
    const store = createVaultFileStore(tmpDir);
    const payload1 = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const payload2 = new Uint8Array([9, 10, 11, 12]);

    await store.writeEncryptedVault(payload1);
    expect(await store.readEncryptedVault()).toEqual(payload1);

    await store.writeEncryptedVault(payload2);
    expect(await store.readEncryptedVault()).toEqual(payload2);

    const entries = await fs.readdir(tmpDir);
    expect(entries).toEqual(['vault.enc']);
  });

  it('handles Uint8Array subarrays with non-zero byteOffset accurately', async () => {
    const store = createVaultFileStore(tmpDir);
    const backing = new Uint8Array([0, 0, 11, 22, 33, 44, 0, 0]);
    const slice = backing.subarray(2, 6);

    await store.writeEncryptedVault(slice);
    expect(await store.readEncryptedVault()).toEqual(new Uint8Array([11, 22, 33, 44]));
  });

  it('sets 0o600 permissions on vault.enc and 0o700 on userDataDir on POSIX platforms', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const store = createVaultFileStore(tmpDir);
    await store.writeEncryptedVault(new Uint8Array([42]));
    const fileStat = await fs.stat(path.join(tmpDir, 'vault.enc'));
    const dirStat = await fs.stat(tmpDir);
    expect(fileStat.mode & 0o777).toBe(0o600);
    expect(dirStat.mode & 0o777).toBe(0o700);
  });

  it('rejects write payloads and existing files exceeding MAX_VAULT_BYTES', async () => {
    const store = createVaultFileStore(tmpDir);
    const oversized = new Uint8Array(MAX_VAULT_BYTES + 1);
    await expect(store.writeEncryptedVault(oversized)).rejects.toThrow(/exceeds maximum/i);

    const fh = await fs.open(path.join(tmpDir, 'vault.enc'), 'w');
    await fh.truncate(MAX_VAULT_BYTES + 1);
    await fh.close();
    await expect(store.readEncryptedVault()).rejects.toThrow(/exceeds maximum/i);
  });

  it('serializes concurrent writes and deleteVault cleanly', async () => {
    const store = createVaultFileStore(tmpDir);
    const writes = Array.from({ length: 10 }, (_, idx) =>
      store.writeEncryptedVault(new Uint8Array([idx, idx + 1, idx + 2]))
    );
    await Promise.all(writes);
    expect(await store.readEncryptedVault()).toEqual(new Uint8Array([9, 10, 11]));

    const wipePromise = store.deleteVault();
    await wipePromise;
    expect(await store.readEncryptedVault()).toBeNull();
  });

  it('deleteVault removes vault.enc and orphaned tmp files idempotently', async () => {
    const store = createVaultFileStore(tmpDir);
    await store.writeEncryptedVault(new Uint8Array([1, 2, 3]));
    await fs.writeFile(path.join(tmpDir, 'vault.enc.1234.abcdef.tmp'), Buffer.from('stale'));

    await store.deleteVault();
    expect(await store.readEncryptedVault()).toBeNull();
    expect(await fs.readdir(tmpDir)).toEqual([]);

    await expect(store.deleteVault()).resolves.toBeUndefined();
  });
});
