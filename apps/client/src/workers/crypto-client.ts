import {
  CoreError,
  InvalidPassphraseOrCorruptFileError,
  UnsupportedSchemaVersionError,
  WeakPassphraseError,
  type AccountRecord,
  type CoreErrorCode,
  type PinHashRecord,
  type VaultExportPayloadV1,
} from '@everywhere-auth/core';
import type { CryptoWorkerClient } from '@everywhere-auth/ui';

function reconstructError(code: CoreErrorCode | undefined, message: string): Error {
  switch (code) {
    case 'INVALID_PASSPHRASE_OR_CORRUPT_FILE':
      return new InvalidPassphraseOrCorruptFileError(message);
    case 'WEAK_PASSPHRASE':
      return new WeakPassphraseError(message);
    case 'UNSUPPORTED_SCHEMA_VERSION': {
      const err = new UnsupportedSchemaVersionError('');
      err.message = message;
      return err;
    }
    default:
      return code ? new CoreError(code, message) : new Error(message);
  }
}

export function createCryptoWorkerClient(): CryptoWorkerClient {
  let worker: Worker | null = null;
  let terminated = false;
  let nextId = 1;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (reason: Error) => void }
  >();

  function rejectAllPending(reason: Error): void {
    for (const entry of pending.values()) {
      entry.reject(reason);
    }
    pending.clear();
  }

  function ensureWorker(): Worker {
    if (terminated) {
      throw new Error('Crypto worker has been terminated');
    }
    if (worker) {
      return worker;
    }

    const instance = new Worker(new URL('./crypto.worker.ts', import.meta.url), {
      type: 'module',
    });

    instance.addEventListener('message', (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (typeof data !== 'object' || data === null) {
        return;
      }
      const msg = data as Record<string, unknown>;
      if (typeof msg.id !== 'number') {
        return;
      }
      const entry = pending.get(msg.id);
      if (!entry) return;
      pending.delete(msg.id);
      if (msg.ok === true) {
        entry.resolve(msg.result);
      } else {
        const errorMessage =
          typeof msg.errorMessage === 'string' && msg.errorMessage.length > 0
            ? msg.errorMessage
            : 'Worker crypto operation failed';
        const errorCode =
          typeof msg.errorCode === 'string' ? (msg.errorCode as CoreErrorCode) : undefined;
        entry.reject(reconstructError(errorCode, errorMessage));
      }
    });

    instance.addEventListener('error', (event: ErrorEvent) => {
      const err = new Error(event.message || 'Crypto worker failed to execute');
      worker = null;
      instance.terminate();
      rejectAllPending(err);
    });

    instance.addEventListener('messageerror', () => {
      rejectAllPending(new Error('Crypto worker received an unreadable message'));
    });

    worker = instance;
    return instance;
  }

  function call<T>(method: string, payload: unknown): Promise<T> {
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      let instance: Worker;
      try {
        instance = ensureWorker();
      } catch (err) {
        reject(err instanceof Error ? err : new Error('Failed to start crypto worker'));
        return;
      }
      pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      try {
        instance.postMessage({ id, method, payload });
      } catch (err) {
        pending.delete(id);
        reject(err instanceof Error ? err : new Error('Failed to dispatch crypto worker request'));
      }
    });
  }

  return {
    exportVaultToEwa(accounts: readonly AccountRecord[], passphrase: string, nowMs: number) {
      return call<Uint8Array>('exportVaultToEwa', { accounts, passphrase, nowMs });
    },
    importVaultFromEwa(bytes: Uint8Array, passphrase: string) {
      return call<VaultExportPayloadV1>('importVaultFromEwa', { bytes, passphrase });
    },
    hashPin(pin: string) {
      return call<PinHashRecord>('hashPin', { pin });
    },
    verifyPin(pin: string, record: PinHashRecord) {
      return call<boolean>('verifyPin', { pin, record });
    },
    terminate() {
      terminated = true;
      if (worker) {
        worker.terminate();
        worker = null;
      }
      rejectAllPending(new Error('Crypto worker terminated'));
    },
  };
}
