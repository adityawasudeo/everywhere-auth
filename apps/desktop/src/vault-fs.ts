import fs from 'node:fs/promises';
import path from 'node:path';
import type { VaultStorageAdapter } from '@everywhere-auth/platform';
import { readRegularFileBounded, writeFileAtomic } from './atomic-fs.js';
import { MAX_VAULT_BYTES } from './ipc-schema.js';

export function createVaultFileStore(userDataDir: string): VaultStorageAdapter {
  const vaultPath = path.join(userDataDir, 'vault.enc');
  let queue: Promise<void> = Promise.resolve();

  function runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(fn, fn);
    queue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  return {
    readEncryptedVault(): Promise<Uint8Array | null> {
      return runSerialized(async () => {
        try {
          const buf = await readRegularFileBounded(
            vaultPath,
            MAX_VAULT_BYTES,
            `Vault file exceeds maximum allowed size (${MAX_VAULT_BYTES} bytes).`
          );
          return new Uint8Array(buf);
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
            return null;
          }
          throw err;
        }
      });
    },

    writeEncryptedVault(data: Uint8Array): Promise<void> {
      if (data.byteLength > MAX_VAULT_BYTES) {
        return Promise.reject(
          new Error(`Vault payload exceeds maximum allowed size (${MAX_VAULT_BYTES} bytes).`)
        );
      }

      return runSerialized(async () => {
        await writeFileAtomic(vaultPath, data, {
          tempPrefix: 'vault.enc',
          mode: 0o600,
          hardenDir: true,
        });
      });
    },

    deleteVault(): Promise<void> {
      return runSerialized(async () => {
        await fs.unlink(vaultPath).catch((err: NodeJS.ErrnoException) => {
          if (err.code !== 'ENOENT') {
            throw err;
          }
        });

        try {
          const entries = await fs.readdir(userDataDir);
          await Promise.all(
            entries
              .filter(
                (name) =>
                  (name.startsWith('vault.enc.') || name.startsWith('.vault.enc.')) &&
                  name.endsWith('.tmp')
              )
              .map((name) => fs.unlink(path.join(userDataDir, name)).catch(() => undefined))
          );
        } catch {
          // Ignore if userDataDir does not exist
        }
      });
    },
  };
}
