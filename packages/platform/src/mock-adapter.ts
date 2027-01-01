import { SystemClock } from './clock.js';
import type {
  CameraPermissionStatus,
  ClockProvider,
  PickedFile,
  PlatformAdapter,
  PlatformCapabilities,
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
}

export interface MockPlatformAdapter extends PlatformAdapter {
  mockControls: MockPlatformControls;
}

export interface MockPlatformAdapterOptions {
  capabilities?: Partial<PlatformCapabilities>;
  clock?: ClockProvider;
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
    ...options.capabilities,
  };
  const clock = options.clock ?? new SystemClock();

  const secrets = new Map<string, string>();
  let encryptedVault: Uint8Array | null = null;
  let lastSavedFile: SavedFileRecord | null = null;
  let nextPickedFile: PickedFile | null = null;
  let cameraPermission: CameraPermissionStatus = 'prompt';
  let qrScanQueue: Array<string | null> = [];
  let lastCopiedText: string | null = null;
  let biometricsAvailable = capabilities.hasBiometrics;
  let nextBiometricResult = false;

  return {
    capabilities,
    clock,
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
    },
  };
}
