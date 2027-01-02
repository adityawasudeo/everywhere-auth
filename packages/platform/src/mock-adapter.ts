import { SystemClock } from './clock.js';
import type {
  ActiveTabContext,
  AutofillOverlayAdapter,
  BrowserTabAdapter,
  CameraPermissionStatus,
  ClockProvider,
  EphemeralSessionStorageAdapter,
  PickedFile,
  PlatformAdapter,
  PlatformCapabilities,
  SyncTransport,
} from './types.js';

export interface SavedFileRecord {
  filename: string;
  data: Uint8Array;
  mimeType: string;
}

export interface MockPlatformControls {
  getLastSavedFile(): SavedFileRecord | null;
  setNextPickedFile(file: PickedFile | null): void;
  setCameraPermission(status: CameraPermissionStatus): void;
  setNextQrScanResult(result: string | null): void;
  setQrScanQueue(results: Array<string | null>): void;
  getLastCopiedText(): string | null;
  setBiometricsAvailable(available: boolean): void;
  setNextBiometricResult(result: boolean): void;
  getSessionSecret(key: string): string | null;
  clearSessionAndNotify(): void;
  getLastNotifiedAutoLockMinutes(): number | null;
  setActiveTabHostname(hostname: string | null): void;
  setNextTabQrResult(result: string | Error | null): void;
  setNextQrImageResult(result: string | Error | null): void;
  setAutofillOverlayGrantResult(grant: boolean): void;
}

export interface MockPlatformAdapter extends PlatformAdapter {
  mockControls: MockPlatformControls;
}

export interface MockPlatformAdapterOptions {
  capabilities?: Partial<PlatformCapabilities>;
  clock?: ClockProvider;
  syncTransport?: SyncTransport;
}

const DEFAULT_CAPABILITIES: PlatformCapabilities = {
  platform: 'web',
  hasLiveQrScanner: false,
  hasBiometrics: false,
  supportsClipboardAutoClear: false,
};

export function createMockPlatformAdapter(
  options: MockPlatformAdapterOptions = {}
): MockPlatformAdapter {
  const capabilities: PlatformCapabilities = {
    ...DEFAULT_CAPABILITIES,
    ...(options.syncTransport ? { supportsSync: true } : {}),
    ...options.capabilities,
  };
  const clock = options.clock ?? new SystemClock();

  const secrets = new Map<string, string>();
  const sessionSecrets = new Map<string, string>();
  const sessionClearedListeners = new Set<() => void>();
  const activeTabListeners = new Set<(context: ActiveTabContext) => void>();
  let lastNotifiedAutoLockMinutes: number | null = null;
  let activeTabHostname: string | null = null;
  let nextTabQrResult: string | Error | null = null;
  let nextQrImageResult: string | Error | null = null;
  let autofillOverlayEnabled = false;
  let autofillOverlayGrantResult = true;

  let encryptedVault: Uint8Array | null = null;
  let lastSavedFile: SavedFileRecord | null = null;
  let nextPickedFile: PickedFile | null = null;
  let cameraPermission: CameraPermissionStatus = 'prompt';
  let qrScanQueue: Array<string | null> = [];
  let lastCopiedText: string | null = null;
  let biometricsAvailable = capabilities.hasBiometrics;
  let nextBiometricResult = false;

  const sessionStorage: EphemeralSessionStorageAdapter | undefined =
    capabilities.supportsPassphraseVekWrap
      ? {
          async getSessionSecret(key: string): Promise<string | null> {
            return sessionSecrets.get(key) ?? null;
          },
          async setSessionSecret(key: string, value: string): Promise<void> {
            sessionSecrets.set(key, value);
          },
          async deleteSessionSecret(key: string): Promise<void> {
            sessionSecrets.delete(key);
          },
          async clearSession(): Promise<void> {
            sessionSecrets.clear();
          },
          onSessionCleared(listener: () => void): () => void {
            sessionClearedListeners.add(listener);
            return () => {
              sessionClearedListeners.delete(listener);
            };
          },
          notifyActivity(autoLockMinutes: number): void {
            lastNotifiedAutoLockMinutes = autoLockMinutes;
          },
        }
      : undefined;

  const browserTab: BrowserTabAdapter | undefined = capabilities.hasTabQrScanner
    ? {
        async getActiveTabContext(): Promise<ActiveTabContext> {
          return { hostname: activeTabHostname };
        },
        onActiveTabChanged(listener: (context: ActiveTabContext) => void): () => void {
          activeTabListeners.add(listener);
          return () => {
            activeTabListeners.delete(listener);
          };
        },
        async scanActiveTabQr(): Promise<string | null> {
          const result = nextTabQrResult;
          nextTabQrResult = null;
          if (result instanceof Error) {
            throw result;
          }
          return result;
        },
        async scanQrImageFile(): Promise<string | null> {
          const result = nextQrImageResult;
          nextQrImageResult = null;
          if (result instanceof Error) {
            throw result;
          }
          return result;
        },
      }
    : undefined;

  const autofillOverlay: AutofillOverlayAdapter | undefined = capabilities.hasAutofillOverlay
    ? {
        async isEnabled(): Promise<boolean> {
          return autofillOverlayEnabled;
        },
        async setEnabled(enabled: boolean): Promise<boolean> {
          if (!enabled) {
            autofillOverlayEnabled = false;
            return false;
          }
          if (!autofillOverlayGrantResult) {
            return false;
          }
          autofillOverlayEnabled = true;
          return true;
        },
      }
    : undefined;

  return {
    capabilities,
    clock,
    ...(sessionStorage ? { sessionStorage } : {}),
    ...(browserTab ? { browserTab } : {}),
    ...(autofillOverlay ? { autofillOverlay } : {}),
    ...(options.syncTransport ? { syncTransport: options.syncTransport } : {}),
    secureStorage: {
      async getSecret(key: string): Promise<string | null> {
        return secrets.get(key) ?? null;
      },
      async setSecret(key: string, value: string): Promise<void> {
        secrets.set(key, value);
      },
      async deleteSecret(key: string): Promise<void> {
        secrets.delete(key);
      },
      async clearAll(): Promise<void> {
        secrets.clear();
      },
    },
    vaultStorage: {
      async readEncryptedVault(): Promise<Uint8Array | null> {
        return encryptedVault ? new Uint8Array(encryptedVault) : null;
      },
      async writeEncryptedVault(data: Uint8Array): Promise<void> {
        encryptedVault = new Uint8Array(data);
      },
      async deleteVault(): Promise<void> {
        encryptedVault = null;
      },
    },
    fileIO: {
      async saveFile(filename: string, data: Uint8Array, mimeType: string): Promise<boolean> {
        lastSavedFile = {
          filename,
          data: new Uint8Array(data),
          mimeType,
        };
        return true;
      },
      async pickFile(_extensions: string[]): Promise<PickedFile | null> {
        if (!nextPickedFile) {
          return null;
        }
        const picked: PickedFile = {
          name: nextPickedFile.name,
          data: new Uint8Array(nextPickedFile.data),
        };
        nextPickedFile = null;
        return picked;
      },
    },
    camera: {
      async checkPermission(): Promise<CameraPermissionStatus> {
        return cameraPermission;
      },
      async scanQrCode(): Promise<string | null> {
        return qrScanQueue.length > 0 ? (qrScanQueue.shift() ?? null) : null;
      },
    },
    clipboard: {
      async copySensitive(text: string, _autoClearMs?: number): Promise<void> {
        lastCopiedText = text;
      },
    },
    biometrics: {
      async isAvailable(): Promise<boolean> {
        return biometricsAvailable;
      },
      async authenticate(_reason: string): Promise<boolean> {
        return nextBiometricResult;
      },
    },
    mockControls: {
      getLastSavedFile(): SavedFileRecord | null {
        if (!lastSavedFile) {
          return null;
        }
        return {
          filename: lastSavedFile.filename,
          data: new Uint8Array(lastSavedFile.data),
          mimeType: lastSavedFile.mimeType,
        };
      },
      setNextPickedFile(file: PickedFile | null): void {
        nextPickedFile = file
          ? {
              name: file.name,
              data: new Uint8Array(file.data),
            }
          : null;
      },
      setCameraPermission(status: CameraPermissionStatus): void {
        cameraPermission = status;
      },
      setNextQrScanResult(result: string | null): void {
        qrScanQueue = result === null ? [] : [result];
      },
      setQrScanQueue(results: Array<string | null>): void {
        qrScanQueue = [...results];
      },
      getLastCopiedText(): string | null {
        return lastCopiedText;
      },
      setBiometricsAvailable(available: boolean): void {
        biometricsAvailable = available;
      },
      setNextBiometricResult(result: boolean): void {
        nextBiometricResult = result;
      },
      getSessionSecret(key: string): string | null {
        return sessionSecrets.get(key) ?? null;
      },
      clearSessionAndNotify(): void {
        sessionSecrets.clear();
        for (const listener of sessionClearedListeners) {
          listener();
        }
      },
      getLastNotifiedAutoLockMinutes(): number | null {
        return lastNotifiedAutoLockMinutes;
      },
      setActiveTabHostname(hostname: string | null): void {
        activeTabHostname = hostname;
        for (const listener of activeTabListeners) {
          listener({ hostname });
        }
      },
      setNextTabQrResult(result: string | Error | null): void {
        nextTabQrResult = result;
      },
      setNextQrImageResult(result: string | Error | null): void {
        nextQrImageResult = result;
      },
      setAutofillOverlayGrantResult(grant: boolean): void {
        autofillOverlayGrantResult = grant;
      },
    },
  };
}
