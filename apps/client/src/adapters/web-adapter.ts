import {
  SystemClock,
  type CameraPermissionStatus,
  type PickedFile,
  type PlatformAdapter,
  type SyncTransport,
} from '@everywhere-auth/platform';

const MAX_PICKED_FILE_BYTES = 16 * 1024 * 1024;

export interface WebAdapterOptions {
  syncTransport?: SyncTransport;
}

export function createWebAdapter(options: WebAdapterOptions = {}): PlatformAdapter {
  const clock = new SystemClock();
  const secrets = new Map<string, string>();
  let encryptedVault: Uint8Array | null = null;
  const syncTransport = options.syncTransport;

  return {
    capabilities: {
      platform: 'web',
      hasLiveQrScanner: false,
      hasBiometrics: false,
      supportsClipboardAutoClear: false,
      supportsSync: syncTransport !== undefined,
    },
    clock,
    ...(syncTransport ? { syncTransport } : {}),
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
        const copy = new Uint8Array(data);
        const blob = new Blob([copy.buffer], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => {
          URL.revokeObjectURL(url);
        }, 1_000);
        return true;
      },
      async pickFile(extensions: string[]): Promise<PickedFile | null> {
        return new Promise((resolve, reject) => {
          const input = document.createElement('input');
          input.type = 'file';
          input.accept = extensions.join(',');
          input.onchange = async () => {
            const file = input.files?.[0];
            if (!file) {
              resolve(null);
              return;
            }
            if (file.size > MAX_PICKED_FILE_BYTES) {
              reject(new Error('Selected backup file exceeds the 16 MiB size limit.'));
              return;
            }
            try {
              const buffer = await file.arrayBuffer();
              resolve({ name: file.name, data: new Uint8Array(buffer) });
            } catch (err) {
              reject(err instanceof Error ? err : new Error('Failed to read selected file.'));
            }
          };
          input.oncancel = () => resolve(null);
          input.click();
        });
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
      async copySensitive(text: string): Promise<void> {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
        }
      },
    },
    biometrics: {
      async isAvailable(): Promise<boolean> {
        return false;
      },
      async authenticate(): Promise<boolean> {
        return false;
      },
    },
  };
}
