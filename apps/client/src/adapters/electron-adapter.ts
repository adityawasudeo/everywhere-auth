import {
  SystemClock,
  type CameraPermissionStatus,
  type PickedFile,
  type PlatformAdapter,
} from '@everywhere-auth/platform';

export interface ElectronBridgeApi {
  capabilities: {
    platform: 'macos' | 'windows' | 'linux';
    hasLiveQrScanner: false;
    hasBiometrics: boolean;
    supportsClipboardAutoClear: true;
  };
  secureStorage: {
    getSecret(key: string): Promise<string | null>;
    setSecret(key: string, value: string): Promise<void>;
    deleteSecret(key: string): Promise<void>;
    clearAll(): Promise<void>;
  };
  vaultStorage: {
    readEncryptedVault(): Promise<Uint8Array | null>;
    writeEncryptedVault(data: Uint8Array): Promise<void>;
    deleteVault(): Promise<void>;
  };
  fileIO: {
    saveFile(filename: string, data: Uint8Array, mimeType: string): Promise<boolean>;
    pickFile(extensions: string[]): Promise<{ name: string; data: Uint8Array } | null>;
  };
  clipboard: {
    copySensitive(text: string, autoClearMs?: number): Promise<void>;
  };
  biometrics: {
    isAvailable(): Promise<boolean>;
    authenticate(reason: string): Promise<boolean>;
  };
}

declare global {
  interface Window {
    everywhereAuth?: ElectronBridgeApi;
  }
}

export function isElectronRuntime(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.everywhereAuth === 'object' &&
    window.everywhereAuth !== null
  );
}

export function createElectronAdapter(): PlatformAdapter {
  const bridge = window.everywhereAuth;
  if (!bridge) {
    throw new Error('Electron preload bridge (window.everywhereAuth) is unavailable.');
  }

  const clock = new SystemClock();

  return {
    capabilities: {
      platform: bridge.capabilities.platform,
      hasLiveQrScanner: false,
      hasBiometrics: bridge.capabilities.hasBiometrics,
      supportsClipboardAutoClear: true,
    },
    clock,
    secureStorage: {
      getSecret: (key: string) => bridge.secureStorage.getSecret(key),
      setSecret: (key: string, value: string) => bridge.secureStorage.setSecret(key, value),
      deleteSecret: (key: string) => bridge.secureStorage.deleteSecret(key),
      clearAll: () => bridge.secureStorage.clearAll(),
    },
    vaultStorage: {
      async readEncryptedVault(): Promise<Uint8Array | null> {
        const bytes = await bridge.vaultStorage.readEncryptedVault();
        return bytes ? new Uint8Array(bytes) : null;
      },
      writeEncryptedVault: (data: Uint8Array) =>
        bridge.vaultStorage.writeEncryptedVault(new Uint8Array(data)),
      deleteVault: () => bridge.vaultStorage.deleteVault(),
    },
    fileIO: {
      saveFile: (filename: string, data: Uint8Array, mimeType: string) =>
        bridge.fileIO.saveFile(filename, new Uint8Array(data), mimeType),
      async pickFile(extensions: string[]): Promise<PickedFile | null> {
        const picked = await bridge.fileIO.pickFile(extensions);
        if (!picked) {
          return null;
        }
        return {
          name: picked.name,
          data: new Uint8Array(picked.data),
        };
      },
    },
    camera: {
      async checkPermission(): Promise<CameraPermissionStatus> {
        return 'denied';
      },
      async scanQrCode(): Promise<string | null> {
        return null;
      },
    },
    clipboard: {
      copySensitive: (text: string, autoClearMs?: number) =>
        bridge.clipboard.copySensitive(text, autoClearMs),
    },
    biometrics: {
      isAvailable: () => bridge.biometrics.isAvailable(),
      authenticate: (reason: string) => bridge.biometrics.authenticate(reason),
    },
  };
}
