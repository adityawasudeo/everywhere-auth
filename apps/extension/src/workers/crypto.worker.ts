import {
  CoreError,
  exportVaultToEwa,
  hashPin,
  importVaultFromEwa,
  unwrapVekWithPassphrase,
  verifyPin,
  wrapVekWithPassphrase,
  type AccountRecord,
  type CoreErrorCode,
  type PinHashRecord,
  type WrappedVekEnvelopeV1,
} from '@everywhere-auth/core';

type WorkerRequest =
  | {
      id: number;
      method: 'exportVaultToEwa';
      payload: { accounts: readonly AccountRecord[]; passphrase: string; nowMs: number };
    }
  | {
      id: number;
      method: 'importVaultFromEwa';
      payload: { bytes: Uint8Array; passphrase: string };
    }
  | {
      id: number;
      method: 'hashPin';
      payload: { pin: string };
    }
  | {
      id: number;
      method: 'verifyPin';
      payload: { pin: string; record: PinHashRecord };
    }
  | {
      id: number;
      method: 'wrapVek';
      payload: { vek: Uint8Array; passphrase: string };
    }
  | {
      id: number;
      method: 'unwrapVek';
      payload: { envelope: WrappedVekEnvelopeV1; passphrase: string };
    };

type WorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; errorCode?: CoreErrorCode; errorMessage: string };

interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
}

const workerScope = self as unknown as WorkerScope;

workerScope.addEventListener('message', (event: MessageEvent<unknown>) => {
  void handleMessage(event.data);
});

async function handleMessage(rawData: unknown): Promise<void> {
  if (typeof rawData !== 'object' || rawData === null) {
    return;
  }
  const req = rawData as Partial<WorkerRequest>;
  if (typeof req.id !== 'number' || typeof req.method !== 'string') {
    return;
  }

  try {
    let result: unknown;
    switch (req.method) {
      case 'exportVaultToEwa': {
        const payload = req.payload as {
          accounts: readonly AccountRecord[];
          passphrase: string;
          nowMs: number;
        };
        result = await exportVaultToEwa(payload.accounts, payload.passphrase, {
          now: () => payload.nowMs,
        });
        break;
      }
      case 'importVaultFromEwa': {
        const payload = req.payload as { bytes: Uint8Array; passphrase: string };
        try {
          result = await importVaultFromEwa(payload.bytes, payload.passphrase);
        } finally {
          if (payload.bytes instanceof Uint8Array) {
            payload.bytes.fill(0);
          }
        }
        break;
      }
      case 'hashPin': {
        const payload = req.payload as { pin: string };
        result = await hashPin(payload.pin);
        break;
      }
      case 'verifyPin': {
        const payload = req.payload as { pin: string; record: PinHashRecord };
        result = await verifyPin(payload.pin, payload.record);
        break;
      }
      case 'wrapVek': {
        const payload = req.payload as { vek: Uint8Array; passphrase: string };
        try {
          result = await wrapVekWithPassphrase(payload.vek, payload.passphrase);
        } finally {
          if (payload.vek instanceof Uint8Array) {
            payload.vek.fill(0);
          }
        }
        break;
      }
      case 'unwrapVek': {
        const payload = req.payload as { envelope: WrappedVekEnvelopeV1; passphrase: string };
        result = await unwrapVekWithPassphrase(payload.envelope, payload.passphrase);
        break;
      }
      default: {
        const response: WorkerResponse = {
          id: req.id,
          ok: false,
          errorMessage: 'Unknown crypto worker method',
        };
        workerScope.postMessage(response);
        return;
      }
    }

    const response: WorkerResponse = { id: req.id, ok: true, result };
    if (result instanceof Uint8Array) {
      const isWholeBuffer =
        result.byteOffset === 0 && result.byteLength === result.buffer.byteLength;
      const copy = isWholeBuffer ? result : result.slice();
      if (!isWholeBuffer) {
        result.fill(0);
      }
      try {
        workerScope.postMessage({ id: req.id, ok: true, result: new Uint8Array(copy.buffer) }, [
          copy.buffer,
        ]);
      } catch (postErr) {
        copy.fill(0);
        throw postErr;
      }
    } else {
      workerScope.postMessage(response);
    }
  } catch (err) {
    const response: WorkerResponse = {
      id: req.id,
      ok: false,
      errorCode: err instanceof CoreError ? err.code : undefined,
      errorMessage: err instanceof Error ? err.message : 'Worker crypto operation failed',
    };
    workerScope.postMessage(response);
  }
}
