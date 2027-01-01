import {
  CoreError,
  InvalidPassphraseOrCorruptFileError,
  UnsupportedSchemaVersionError,
  VaultCryptoError,
  WeakPassphraseError,
  type AccountRecord,
  type CoreErrorCode,
  type PinHashRecord,
  type VaultExportPayloadV1,
  type WrappedVekEnvelopeV1,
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
    case 'VAULT_CRYPTO_ERROR':
      return new VaultCryptoError(message);
    default:
      return code ? new CoreError(code, message) : new Error(message);
  }
}

export function createExtensionCryptoWorkerClient(): CryptoWorkerClient {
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
      if (!entry) {
        if (msg.result instanceof Uint8Array) {
          msg.result.fill(0);
        }
        return;
      }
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

  function call<T>(method: string, payload: unknown, transfer?: Transferable[]): Promise<T> {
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
        if (transfer && transfer.length > 0) {
          instance.postMessage({ id, method, payload }, transfer);
        } else {
          instance.postMessage({ id, method, payload });
        }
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
    wrapVek(vek: Uint8Array, passphrase: string) {
      const vekCopy = new Uint8Array(vek);
      return call<WrappedVekEnvelopeV1>('wrapVek', { vek: vekCopy, passphrase }, [vekCopy.buffer]);
    },
    unwrapVek(envelope: WrappedVekEnvelopeV1, passphrase: string) {
      return call<Uint8Array>('unwrapVek', { envelope, passphrase });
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
