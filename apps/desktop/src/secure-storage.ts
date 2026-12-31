import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { SecureStorageAdapter } from '@everywhere-auth/platform';
import { readRegularFileBounded, writeFileAtomic } from './atomic-fs.js';
import {
  FORBIDDEN_SECRET_KEYS,
  MAX_SECRETS_FILE_BYTES,
  MAX_SECRET_KEYS,
  MAX_SECRET_VALUE_BYTES,
  SECRET_KEY_RE,
} from './ipc-schema.js';

export interface SafeStorageBackend {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  getSelectedStorageBackend?(): string;
}

export interface CreateElectronSecureStorageOptions {
  userDataDir: string;
  backend: SafeStorageBackend;
  allowEphemeralTestFallback?: boolean;
  platform?: NodeJS.Platform;
}

const MAGIC_SAFE_STORAGE = Buffer.from('EWA_SS1\0', 'ascii');
const MAGIC_TEST_FALLBACK = Buffer.from('EWA_TS1\0', 'ascii');
const MAGIC_LEN = 8;
const TEST_IV_LEN = 12;
const TEST_TAG_LEN = 16;
const KEYRING_UNAVAILABLE_MSG =
  'OS secure keyring is unavailable. Please unlock or install your system keyring (Keychain, DPAPI, or gnome-keyring/kwallet).';

function validateSecretKey(key: string): void {
  if (!SECRET_KEY_RE.test(key) || FORBIDDEN_SECRET_KEYS.has(key)) {
    throw new Error('Invalid secret key format.');
  }
}

function validateSecretValue(value: string): void {
  if (Buffer.byteLength(value, 'utf8') > MAX_SECRET_VALUE_BYTES) {
    throw new Error('Secret value exceeds maximum allowed size.');
  }
}

export function createElectronSecureStorage(
  options: CreateElectronSecureStorageOptions
): SecureStorageAdapter & { dispose(): void } {
  const {
    userDataDir,
    backend,
    allowEphemeralTestFallback = false,
    platform = process.platform,
  } = options;
  const secretsPath = path.join(userDataDir, 'secrets.enc');
  const testKeyPath = path.join(userDataDir, '.e2e-test-key.bin');

  let cache: Map<string, string> | null = null;
  let disposed = false;
  let queue: Promise<void> = Promise.resolve();

  function isRealKeyringAvailable(): boolean {
    if (!backend.isEncryptionAvailable()) {
      return false;
    }
    if (platform === 'linux' && typeof backend.getSelectedStorageBackend === 'function') {
      const selected = backend.getSelectedStorageBackend();
      if (selected === 'basic_text' || selected === 'unknown') {
        return false;
      }
    }
    return true;
  }

  function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(fn, fn);
    queue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async function readExistingTestKey(): Promise<Buffer> {
    const existing = await readRegularFileBounded(testKeyPath, 64, 'Corrupted E2E test key file.');
    if (existing.byteLength !== 32) {
      existing.fill(0);
      throw new Error('Corrupted E2E test key length.');
    }
    return existing;
  }

  async function getOrCreateTestKey(): Promise<Buffer> {
    try {
      return await readExistingTestKey();
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
    const key = randomBytes(32);
    await writeFileAtomic(testKeyPath, key, {
      tempPrefix: '.e2e-test-key.bin',
      mode: 0o600,
      hardenDir: true,
    });
    return key;
  }

  async function loadSecretsMap(): Promise<Map<string, string>> {
    if (cache !== null) {
      return cache;
    }

    let raw: Buffer;
    try {
      raw = await readRegularFileBounded(
        secretsPath,
        MAX_SECRETS_FILE_BYTES,
        'Encrypted secrets store exceeds maximum allowed size.'
      );
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        const empty = new Map<string, string>();
        if (!disposed) {
          cache = empty;
        }
        return empty;
      }
      throw err;
    }

    if (raw.byteLength < MAGIC_LEN) {
      throw new Error('Corrupted secrets.enc header.');
    }

    const magic = raw.subarray(0, MAGIC_LEN);
    const payload = raw.subarray(MAGIC_LEN);

    let decryptedJson: string;
    if (magic.equals(MAGIC_SAFE_STORAGE)) {
      if (!isRealKeyringAvailable()) {
        throw new Error(KEYRING_UNAVAILABLE_MSG);
      }
      decryptedJson = backend.decryptString(payload);
    } else if (magic.equals(MAGIC_TEST_FALLBACK)) {
      if (!allowEphemeralTestFallback || isRealKeyringAvailable()) {
        throw new Error('E2E test fallback secrets cannot be decrypted in this mode.');
      }
      if (payload.byteLength < TEST_IV_LEN + TEST_TAG_LEN) {
        throw new Error('Corrupted test secrets.enc payload.');
      }
      const key = await readExistingTestKey();
      let plainBuf: Buffer | null = null;
      try {
        const iv = payload.subarray(0, TEST_IV_LEN);
        const tag = payload.subarray(TEST_IV_LEN, TEST_IV_LEN + TEST_TAG_LEN);
        const ciphertext = payload.subarray(TEST_IV_LEN + TEST_TAG_LEN);
        const decipher = createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAuthTag(tag);
        plainBuf = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
        decryptedJson = plainBuf.toString('utf8');
      } finally {
        key.fill(0);
        plainBuf?.fill(0);
      }
    } else {
      throw new Error('Unrecognized secrets.enc format.');
    }

    const parsed: unknown = JSON.parse(decryptedJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Invalid secrets.enc payload structure.');
    }

    const normalized = new Map<string, string>();
    for (const [k, v] of Object.entries(parsed)) {
      if (
        typeof v === 'string' &&
        SECRET_KEY_RE.test(k) &&
        !FORBIDDEN_SECRET_KEYS.has(k) &&
        Buffer.byteLength(v, 'utf8') <= MAX_SECRET_VALUE_BYTES
      ) {
        if (normalized.size >= MAX_SECRET_KEYS) {
          throw new Error('Secrets store exceeds maximum key count.');
        }
        normalized.set(k, v);
      }
    }
    if (!disposed) {
      cache = normalized;
    }
    return normalized;
  }

  async function persistSecretsMap(map: Map<string, string>): Promise<void> {
    const plainObj: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const [k, v] of map.entries()) {
      plainObj[k] = v;
    }
    const json = JSON.stringify(plainObj);

    if (isRealKeyringAvailable()) {
      const encrypted = backend.encryptString(json);
      const combined = Buffer.concat([MAGIC_SAFE_STORAGE, encrypted]);
      await writeFileAtomic(secretsPath, combined, {
        tempPrefix: 'secrets.enc',
        mode: 0o600,
        hardenDir: true,
      });
      return;
    }

    if (!allowEphemeralTestFallback) {
      throw new Error(KEYRING_UNAVAILABLE_MSG);
    }

    const key = await getOrCreateTestKey();
    try {
      const iv = randomBytes(TEST_IV_LEN);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const ciphertext = Buffer.concat([cipher.update(json, 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      const combined = Buffer.concat([MAGIC_TEST_FALLBACK, iv, tag, ciphertext]);
      await writeFileAtomic(secretsPath, combined, {
        tempPrefix: 'secrets.enc',
        mode: 0o600,
        hardenDir: true,
      });
    } finally {
      key.fill(0);
    }
  }

  return {
    async getSecret(key: string): Promise<string | null> {
      validateSecretKey(key);
      return runSerialized(async () => {
        const map = await loadSecretsMap();
        return map.get(key) ?? null;
      });
    },

    async setSecret(key: string, value: string): Promise<void> {
      validateSecretKey(key);
      validateSecretValue(value);
      return runSerialized(async () => {
        const map = await loadSecretsMap();
        if (!map.has(key) && map.size >= MAX_SECRET_KEYS) {
          throw new Error('Secrets store exceeds maximum key count.');
        }
        const nextMap = new Map(map);
        nextMap.set(key, value);
        await persistSecretsMap(nextMap);
        if (!disposed) {
          cache = nextMap;
        }
      });
    },

    async deleteSecret(key: string): Promise<void> {
      validateSecretKey(key);
      return runSerialized(async () => {
        const map = await loadSecretsMap();
        if (!map.has(key)) {
          return;
        }
        const nextMap = new Map(map);
        nextMap.delete(key);
        await persistSecretsMap(nextMap);
        if (!disposed) {
          cache = nextMap;
        }
      });
    },

    clearAll(): Promise<void> {
      return runSerialized(async () => {
        try {
          await fs.unlink(secretsPath).catch((err: NodeJS.ErrnoException) => {
            if (err.code !== 'ENOENT') {
              throw err;
            }
          });
          await fs.unlink(testKeyPath).catch((err: NodeJS.ErrnoException) => {
            if (err.code !== 'ENOENT') {
              throw err;
            }
          });
        } catch (err) {
          cache = null;
          throw err;
        }

        if (!disposed) {
          cache = new Map<string, string>();
        }

        try {
          const entries = await fs.readdir(userDataDir);
          await Promise.all(
            entries
              .filter(
                (name) =>
                  (name.startsWith('secrets.enc.') || name.startsWith('.secrets.enc.')) &&
                  name.endsWith('.tmp')
              )
              .map((name) => fs.unlink(path.join(userDataDir, name)).catch(() => undefined))
          );
        } catch {
          // Ignore if userDataDir does not exist
        }
      });
    },

    dispose(): void {
      disposed = true;
      cache?.clear();
      cache = null;
    },
  };
}
