import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_SECRET_KEYS, MAX_SECRET_VALUE_BYTES } from '../src/ipc-schema.js';
import { createElectronSecureStorage, type SafeStorageBackend } from '../src/secure-storage.js';

function createMockSafeStorage(
  available = true,
  selectedBackend = 'gnome_libsecret'
): SafeStorageBackend {
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => selectedBackend,
    encryptString: (plainText: string) => {
      const buf = Buffer.from(plainText, 'utf8');
      for (let i = 0; i < buf.length; i += 1) {
        buf[i] = (buf[i] ?? 0) ^ 0x5a;
      }
      return buf;
    },
    decryptString: (encrypted: Buffer) => {
      const buf = Buffer.from(encrypted);
      for (let i = 0; i < buf.length; i += 1) {
        buf[i] = (buf[i] ?? 0) ^ 0x5a;
      }
      return buf.toString('utf8');
    },
  };
}

describe('createElectronSecureStorage', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ewa-secure-storage-'));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('round-trips secrets across fresh store instances and stores zero plaintext bytes on disk', async () => {
    const backend = createMockSafeStorage(true);
    const store1 = createElectronSecureStorage({ userDataDir: tmpDir, backend });

    await store1.setSecret('ewa_vek_v1', 'super-secret-base64-vek-value');
    await store1.setSecret('ewa_theme_v1', 'dark');

    const diskBuf = await fs.readFile(path.join(tmpDir, 'secrets.enc'));
    for (const sensitive of ['super-secret-base64-vek-value', 'ewa_vek_v1', 'ewa_theme_v1']) {
      expect(diskBuf.includes(Buffer.from(sensitive, 'utf8'))).toBe(false);
    }

    if (process.platform !== 'win32') {
      const stat = await fs.stat(path.join(tmpDir, 'secrets.enc'));
      expect(stat.mode & 0o777).toBe(0o600);
    }

    store1.dispose();

    const store2 = createElectronSecureStorage({ userDataDir: tmpDir, backend });
    expect(await store2.getSecret('ewa_vek_v1')).toBe('super-secret-base64-vek-value');
    expect(await store2.getSecret('ewa_theme_v1')).toBe('dark');

    await store2.deleteSecret('ewa_theme_v1');
    expect(await store2.getSecret('ewa_theme_v1')).toBeNull();
    // Deleting missing key is a safe no-op
    await expect(store2.deleteSecret('nonexistent')).resolves.toBeUndefined();

    await store2.clearAll();
    expect(await store2.getSecret('ewa_vek_v1')).toBeNull();
    await expect(fs.stat(path.join(tmpDir, 'secrets.enc'))).rejects.toThrow();
  });

  it('fails closed when OS keyring is unavailable or Linux basic_text backend is selected', async () => {
    const unavailableStore = createElectronSecureStorage({
      userDataDir: tmpDir,
      backend: createMockSafeStorage(false),
      allowEphemeralTestFallback: false,
    });

    await expect(unavailableStore.setSecret('ewa_vek_v1', 'secret')).rejects.toThrow(
      /OS secure keyring is unavailable/i
    );
    expect(await fs.readdir(tmpDir)).toEqual([]);

    const basicTextLinuxStore = createElectronSecureStorage({
      userDataDir: tmpDir,
      backend: createMockSafeStorage(true, 'basic_text'),
      allowEphemeralTestFallback: false,
      platform: 'linux',
    });

    await expect(basicTextLinuxStore.setSecret('ewa_vek_v1', 'secret')).rejects.toThrow(
      /OS secure keyring is unavailable/i
    );
    expect(await fs.readdir(tmpDir)).toEqual([]);
  });

  it('supports AES-256-GCM E2E fallback when enabled and rejects it in production or when keyring is available', async () => {
    const backend = createMockSafeStorage(false);
    const store1 = createElectronSecureStorage({
      userDataDir: tmpDir,
      backend,
      allowEphemeralTestFallback: true,
    });

    await store1.setSecret('ewa_vek_v1', 'fallback-secret-value');
    const diskBuf = await fs.readFile(path.join(tmpDir, 'secrets.enc'));
    expect(diskBuf.includes(Buffer.from('fallback-secret-value', 'utf8'))).toBe(false);
    expect(diskBuf.includes(Buffer.from('ewa_vek_v1', 'utf8'))).toBe(false);

    const store2 = createElectronSecureStorage({
      userDataDir: tmpDir,
      backend,
      allowEphemeralTestFallback: true,
    });
    expect(await store2.getSecret('ewa_vek_v1')).toBe('fallback-secret-value');

    // Production mode must reject EWA_TS1\0 fallback files
    const prodStore = createElectronSecureStorage({
      userDataDir: tmpDir,
      backend: createMockSafeStorage(false),
      allowEphemeralTestFallback: false,
    });
    await expect(prodStore.getSecret('ewa_vek_v1')).rejects.toThrow(/cannot be decrypted/i);

    // Even with allowEphemeralTestFallback=true, reject downgrade if real keyring is available
    const realKeyringStore = createElectronSecureStorage({
      userDataDir: tmpDir,
      backend: createMockSafeStorage(true),
      allowEphemeralTestFallback: true,
    });
    await expect(realKeyringStore.getSecret('ewa_vek_v1')).rejects.toThrow(/cannot be decrypted/i);

    // clearAll removes secrets.enc and .e2e-test-key.bin
    await store2.clearAll();
    expect(await fs.readdir(tmpDir)).toEqual([]);
  });

  it('prevents Object.prototype collisions and rejects reserved/invalid keys and oversized values', async () => {
    const store = createElectronSecureStorage({
      userDataDir: tmpDir,
      backend: createMockSafeStorage(true),
    });

    // Safe prototype-named keys that are not reserved must return null (never Function)
    expect(await store.getSecret('toString')).toBeNull();
    expect(await store.getSecret('valueOf')).toBeNull();
    expect(await store.getSecret('hasOwnProperty')).toBeNull();

    // Reserved keys rejected
    await expect(store.setSecret('__proto__', 'x')).rejects.toThrow(/Invalid secret key/);
    await expect(store.setSecret('constructor', 'x')).rejects.toThrow(/Invalid secret key/);
    await expect(store.setSecret('prototype', 'x')).rejects.toThrow(/Invalid secret key/);

    // Invalid format / length rejected
    await expect(store.setSecret('../evil', 'x')).rejects.toThrow(/Invalid secret key/);
    await expect(store.setSecret('', 'x')).rejects.toThrow(/Invalid secret key/);
    await expect(store.setSecret('a'.repeat(65), 'x')).rejects.toThrow(/Invalid secret key/);

    // Multi-byte UTF-8 overflow rejected
    await expect(
      store.setSecret('valid_key', 'é'.repeat(Math.ceil(MAX_SECRET_VALUE_BYTES / 2) + 1))
    ).rejects.toThrow(/exceeds maximum/);
  });

  it('rejects corrupted secrets.enc files and enforces maximum key count', async () => {
    const backend = createMockSafeStorage(true);

    // Truncated header
    await fs.writeFile(path.join(tmpDir, 'secrets.enc'), Buffer.from('SHORT'));
    const s1 = createElectronSecureStorage({ userDataDir: tmpDir, backend });
    await expect(s1.getSecret('ewa_vek_v1')).rejects.toThrow(/Corrupted secrets\.enc/);

    // Unknown magic
    await fs.writeFile(path.join(tmpDir, 'secrets.enc'), Buffer.from('BADMAGIC1234'));
    const s2 = createElectronSecureStorage({ userDataDir: tmpDir, backend });
    await expect(s2.getSecret('ewa_vek_v1')).rejects.toThrow(/Unrecognized secrets\.enc/);

    // Clean up and test MAX_SECRET_KEYS bound
    await fs.unlink(path.join(tmpDir, 'secrets.enc'));
    const s3 = createElectronSecureStorage({ userDataDir: tmpDir, backend });
    for (let i = 0; i < MAX_SECRET_KEYS; i += 1) {
      await s3.setSecret(`key_${i}`, 'v');
    }
    await expect(s3.setSecret('key_overflow', 'v')).rejects.toThrow(/maximum key count/i);
  }, 30_000);

  it('serializes concurrent mutations without losing keys', async () => {
    const store = createElectronSecureStorage({
      userDataDir: tmpDir,
      backend: createMockSafeStorage(true),
    });

    await Promise.all([
      store.setSecret('key_a', 'val_a'),
      store.setSecret('key_b', 'val_b'),
      store.setSecret('key_c', 'val_c'),
    ]);

    expect(await store.getSecret('key_a')).toBe('val_a');
    expect(await store.getSecret('key_b')).toBe('val_b');
    expect(await store.getSecret('key_c')).toBe('val_c');
  });
});
