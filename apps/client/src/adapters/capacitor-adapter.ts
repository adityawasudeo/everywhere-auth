import { BiometricAuth, type CheckBiometryResult } from '@aparajita/capacitor-biometric-auth';
import { KeychainAccess, SecureStorage } from '@aparajita/capacitor-secure-storage';
import { BarcodeFormat, BarcodeScanner } from '@capacitor-mlkit/barcode-scanning';
import { Clipboard } from '@capacitor/clipboard';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Directory, Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { FilePicker } from '@capawesome/capacitor-file-picker';
import {
  SystemClock,
  type CameraPermissionStatus,
  type ClockProvider,
  type PickedFile,
  type PlatformAdapter,
  type SyncHttpRequest,
  type SyncHttpResponse,
} from '@everywhere-auth/platform';

export const MAX_VAULT_BYTES = 32 * 1024 * 1024; // 32 MiB
export const MAX_EXPORT_FILE_BYTES = 16 * 1024 * 1024; // 16 MiB
export const MAX_SECRET_VALUE_BYTES = 64 * 1024; // 64 KiB
export const SECRET_KEY_RE = /^[a-zA-Z0-9._-]{1,64}$/;
export const SECURE_STORAGE_PREFIX = 'ewa_';

const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VAULT_FILE = 'vault.enc';
const VAULT_TMP_FILE = 'vault.enc.tmp';
const EXPORT_CACHE_DIR = 'ewa-exports';
const DEFAULT_CLIPBOARD_CLEAR_MS = 30_000;
const MIN_CLIPBOARD_CLEAR_MS = 1_000;
const MAX_CLIPBOARD_CLEAR_MS = 300_000;
const BASE64_CHUNK_SIZE = 0x8000; // 32 KiB chunks avoid call-stack overflow
const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

const textEncoder = new TextEncoder();

export interface SensitiveClipboardPluginApi {
  copySensitive(options: { text: string; autoClearMs: number }): Promise<void>;
  clearSensitiveIfMatching?(options: {
    expectedSha256: string;
  }): Promise<{ cleared: boolean; deferred?: boolean }>;
}

export interface SyncHttpPluginApi {
  authorizeOrigin?(options: { url: string }): Promise<void>;
  revokeOrigin?(): Promise<void>;
  request(options: SyncHttpRequest): Promise<SyncHttpResponse>;
}

const MOBILE_LOOPBACK_HOSTS = new Set<string>(['127.0.0.1', 'localhost', '[::1]', '10.0.2.2']);

function isValidMobileSyncServerUrl(serverUrl: string): boolean {
  if (typeof serverUrl !== 'string' || serverUrl.length === 0 || serverUrl.length > 2048) {
    return false;
  }
  try {
    const parsed = new URL(serverUrl);
    if (parsed.username !== '' || parsed.password !== '') {
      return false;
    }
    return (
      parsed.protocol === 'https:' ||
      (parsed.protocol === 'http:' && MOBILE_LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase()))
    );
  } catch {
    return false;
  }
}

export interface CapacitorPluginDeps {
  getPlatform: () => string;
  clock: ClockProvider;
  keychainAccessWhenUnlockedThisDeviceOnly: KeychainAccess;
  libraryNoCloudDirectory: Directory;
  cacheDirectory: Directory;
  qrBarcodeFormat: BarcodeFormat;
  secureStorage: {
    setKeyPrefix(prefix: string): Promise<void>;
    setSynchronize(sync: boolean): Promise<void>;
    setDefaultKeychainAccess(access: KeychainAccess): Promise<void>;
    get(key: string, convertDate?: boolean): Promise<unknown>;
    set(key: string, value: string, convertDate?: boolean): Promise<void>;
    remove(key: string): Promise<unknown>;
    clear(): Promise<void>;
  };
  filesystem: {
    readFile(options: { path: string; directory: Directory }): Promise<{ data: string | Blob }>;
    writeFile(options: {
      path: string;
      data: string;
      directory: Directory;
      recursive?: boolean;
    }): Promise<unknown>;
    rename(options: { from: string; to: string; directory: Directory }): Promise<unknown>;
    deleteFile(options: { path: string; directory?: Directory }): Promise<unknown>;
    rmdir?(options: { path: string; directory: Directory; recursive?: boolean }): Promise<unknown>;
    getUri(options: { path: string; directory: Directory }): Promise<{ uri: string }>;
  };
  share: {
    share(options: { title?: string; url?: string; dialogTitle?: string }): Promise<unknown>;
  };
  filePicker: {
    pickFiles(options: { limit?: number; readData?: boolean }): Promise<{
      files?: Array<{ name?: string; size?: number; data?: string; path?: string }>;
    }>;
  };
  barcodeScanner: {
    checkPermissions(): Promise<{ camera?: string }>;
    requestPermissions(): Promise<{ camera?: string }>;
    scan(options: { formats: BarcodeFormat[] }): Promise<{
      barcodes: Array<{ rawValue?: string; displayValue?: string }>;
    }>;
  };
  clipboard: {
    write(options: { string: string }): Promise<void>;
    read(): Promise<{ value?: string }>;
  };
  sensitiveClipboard?: SensitiveClipboardPluginApi;
  syncHttp?: SyncHttpPluginApi;
  biometricAuth: {
    checkBiometry(): Promise<Pick<CheckBiometryResult, 'isAvailable'>>;
    authenticate(options: {
      reason?: string;
      cancelTitle?: string;
      iosFallbackTitle?: string;
      androidTitle?: string;
      androidSubtitle?: string;
      allowDeviceCredential?: boolean;
    }): Promise<void>;
  };
}

export function isCapacitorNativeRuntime(): boolean {
  return Capacitor.isNativePlatform();
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_SIZE) {
    const chunk = bytes.subarray(offset, offset + BASE64_CHUNK_SIZE);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const normalized = b64.replace(/\s+/g, '');
  if (normalized.length === 0) {
    return new Uint8Array(0);
  }
  if (normalized.length % 4 !== 0 || !BASE64_RE.test(normalized)) {
    throw new Error('Invalid base64 data');
  }
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function sanitizeExportFilename(filename: string): string {
  const basename = filename.split(/[/\\]/).pop() ?? '';
  const cleaned = basename
    .replace(/\0/g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '');
  const bounded = cleaned.slice(0, 128);
  return bounded.length > 0 ? bounded : 'everywhere-auth-backup.ewa';
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}

function isNotFoundError(err: unknown): boolean {
  return /does not exist|no such file|enoent|file not found|not found/i.test(getErrorMessage(err));
}

function isCancelError(err: unknown): boolean {
  return /cancel|abort/i.test(getErrorMessage(err));
}

function isUnimplementedError(err: unknown): boolean {
  return /unimplemented|not implemented|does not have web implementation/i.test(
    getErrorMessage(err)
  );
}

function isMissingSecretError(err: unknown): boolean {
  return /item not found|does not exist|not found|errsecitemnotfound/i.test(getErrorMessage(err));
}

function assertValidSecretKey(key: string): void {
  if (!SECRET_KEY_RE.test(key) || RESERVED_KEYS.has(key)) {
    throw new Error('Invalid secure storage key');
  }
}

function mapCameraPermission(status: string | undefined): CameraPermissionStatus {
  if (status === 'granted' || status === 'limited') {
    return 'granted';
  }
  if (status === 'denied') {
    return 'denied';
  }
  return 'prompt';
}

function clampAutoClearMs(autoClearMs: number | undefined): number {
  if (typeof autoClearMs !== 'number' || !Number.isFinite(autoClearMs)) {
    return DEFAULT_CLIPBOARD_CLEAR_MS;
  }
  return Math.min(
    MAX_CLIPBOARD_CLEAR_MS,
    Math.max(MIN_CLIPBOARD_CLEAR_MS, Math.trunc(autoClearMs))
  );
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', textEncoder.encode(value));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

export function createCapacitorAdapterWithPlugins(deps: CapacitorPluginDeps): PlatformAdapter {
  const platform = deps.getPlatform() === 'ios' ? 'ios' : 'android';

  let configPromise: Promise<void> | null = null;
  const ensureSecureStorageConfigured = async (): Promise<void> => {
    if (!configPromise) {
      configPromise = (async () => {
        await deps.secureStorage.setKeyPrefix(SECURE_STORAGE_PREFIX);
        await deps.secureStorage.setSynchronize(false);
        if (platform === 'ios') {
          await deps.secureStorage.setDefaultKeychainAccess(
            deps.keychainAccessWhenUnlockedThisDeviceOnly
          );
        }
      })().catch((err: unknown) => {
        configPromise = null;
        throw err;
      });
    }
    return configPromise;
  };

  let vaultQueue: Promise<unknown> = Promise.resolve();
  const enqueueVaultOp = <T>(op: () => Promise<T>): Promise<T> => {
    const next = vaultQueue.then(op, op);
    vaultQueue = next.catch(() => undefined);
    return next;
  };

  let clipboardClearTimer: ReturnType<typeof setTimeout> | null = null;
  let expectedClipboardHash: string | null = null;
  let clipboardClearAtMs = 0;
  let copyGeneration = 0;
  let visibilityHandler: (() => void) | null = null;
  let authorizedSyncOrigin = false;

  const cancelClipboardTimer = (): void => {
    if (clipboardClearTimer !== null) {
      clearTimeout(clipboardClearTimer);
      clipboardClearTimer = null;
    }
  };

  const detachVisibilityListener = (): void => {
    if (visibilityHandler !== null && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', visibilityHandler);
      visibilityHandler = null;
    }
  };

  const clearClipboardIfOwned = async (): Promise<void> => {
    const targetHash = expectedClipboardHash;
    const gen = copyGeneration;
    if (!targetHash) {
      return;
    }
    // On Android 10+, background apps cannot read/verify the clipboard; defer until visible
    // rather than falsely assuming the clipboard is empty and disarming the listener.
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      cancelClipboardTimer();
      ensureVisibilityListener();
      return;
    }

    cancelClipboardTimer();
    let keepArmed = false;
    try {
      if (deps.sensitiveClipboard?.clearSensitiveIfMatching) {
        try {
          const nativeResult = await deps.sensitiveClipboard.clearSensitiveIfMatching({
            expectedSha256: targetHash,
          });
          if (gen !== copyGeneration) {
            return;
          }
          if (nativeResult.deferred) {
            keepArmed = true;
            ensureVisibilityListener();
            return;
          }
          return;
        } catch (err) {
          if (!isUnimplementedError(err)) {
            throw err;
          }
        }
      }

      const current = await deps.clipboard.read();
      if (gen !== copyGeneration) {
        return;
      }
      const value = typeof current.value === 'string' ? current.value : '';
      if (value.length === 0) {
        return;
      }
      const currentHash = await sha256Hex(value);
      if (gen !== copyGeneration) {
        return;
      }
      if (currentHash === targetHash) {
        await deps.clipboard.write({ string: '' });
      }
    } catch {
      // Ignore clipboard read/clear failures when backgrounded or restricted by OS.
    } finally {
      if (!keepArmed && gen === copyGeneration && expectedClipboardHash === targetHash) {
        expectedClipboardHash = null;
        clipboardClearAtMs = 0;
        detachVisibilityListener();
      }
    }
  };

  const ensureVisibilityListener = (): void => {
    if (visibilityHandler !== null || typeof document === 'undefined') {
      return;
    }
    visibilityHandler = () => {
      if (
        document.visibilityState === 'visible' &&
        expectedClipboardHash !== null &&
        deps.clock.now() >= clipboardClearAtMs
      ) {
        void clearClipboardIfOwned();
      }
    };
    document.addEventListener('visibilitychange', visibilityHandler);
  };

  return {
    capabilities: {
      platform,
      hasLiveQrScanner: true,
      hasBiometrics: true,
      supportsClipboardAutoClear: true,
      supportsSync: Boolean(deps.syncHttp),
    },
    clock: deps.clock,

    secureStorage: {
      async getSecret(key: string): Promise<string | null> {
        assertValidSecretKey(key);
        await ensureSecureStorageConfigured();
        try {
          const raw = await deps.secureStorage.get(key, false);
          return typeof raw === 'string' ? raw : null;
        } catch (err) {
          if (isMissingSecretError(err)) {
            return null;
          }
          throw err;
        }
      },

      async setSecret(key: string, value: string): Promise<void> {
        assertValidSecretKey(key);
        const byteLength = textEncoder.encode(value).byteLength;
        if (byteLength > MAX_SECRET_VALUE_BYTES) {
          throw new Error('Secure storage value exceeds maximum allowed size (64 KiB)');
        }
        await ensureSecureStorageConfigured();
        await deps.secureStorage.set(key, value, false);
      },

      async deleteSecret(key: string): Promise<void> {
        assertValidSecretKey(key);
        await ensureSecureStorageConfigured();
        try {
          await deps.secureStorage.remove(key);
        } catch (err) {
          if (!isMissingSecretError(err)) {
            throw err;
          }
        }
      },

      async clearAll(): Promise<void> {
        authorizedSyncOrigin = false;
        await deps.syncHttp?.revokeOrigin?.().catch(() => undefined);
        await ensureSecureStorageConfigured();
        await deps.secureStorage.clear();
      },
    },

    vaultStorage: {
      readEncryptedVault(): Promise<Uint8Array | null> {
        return enqueueVaultOp(async () => {
          let result: { data: string | Blob };
          try {
            result = await deps.filesystem.readFile({
              path: VAULT_FILE,
              directory: deps.libraryNoCloudDirectory,
            });
          } catch (err) {
            if (isNotFoundError(err)) {
              return null;
            }
            throw err;
          }

          if (typeof result.data !== 'string') {
            throw new Error('Unexpected non-string payload from native vault storage');
          }

          const bytes = base64ToBytes(result.data);
          if (bytes.byteLength > MAX_VAULT_BYTES) {
            throw new Error('Encrypted vault exceeds maximum allowed size (32 MiB)');
          }
          return bytes;
        });
      },

      writeEncryptedVault(data: Uint8Array): Promise<void> {
        return enqueueVaultOp(async () => {
          if (data.byteLength > MAX_VAULT_BYTES) {
            throw new Error('Encrypted vault exceeds maximum allowed size (32 MiB)');
          }
          const b64 = bytesToBase64(data);
          try {
            await deps.filesystem.writeFile({
              path: VAULT_TMP_FILE,
              data: b64,
              directory: deps.libraryNoCloudDirectory,
            });
            await deps.filesystem.rename({
              from: VAULT_TMP_FILE,
              to: VAULT_FILE,
              directory: deps.libraryNoCloudDirectory,
            });
          } catch (err) {
            await deps.filesystem
              .deleteFile({ path: VAULT_TMP_FILE, directory: deps.libraryNoCloudDirectory })
              .catch(() => undefined);
            throw err;
          }
        });
      },

      deleteVault(): Promise<void> {
        return enqueueVaultOp(async () => {
          for (const path of [VAULT_FILE, VAULT_TMP_FILE]) {
            try {
              await deps.filesystem.deleteFile({ path, directory: deps.libraryNoCloudDirectory });
            } catch (err) {
              if (!isNotFoundError(err)) {
                throw err;
              }
            }
          }
          if (deps.filesystem.rmdir) {
            await deps.filesystem
              .rmdir({
                path: EXPORT_CACHE_DIR,
                directory: deps.cacheDirectory,
                recursive: true,
              })
              .catch(() => undefined);
          }
        });
      },
    },

    fileIO: {
      async saveFile(filename: string, data: Uint8Array, _mimeType: string): Promise<boolean> {
        if (data.byteLength > MAX_EXPORT_FILE_BYTES) {
          throw new Error('Backup file exceeds the 16 MiB size limit.');
        }

        const safeName = sanitizeExportFilename(filename);
        const nonceBytes = new Uint8Array(6);
        crypto.getRandomValues(nonceBytes);
        const nonce = Array.from(nonceBytes, (b) => b.toString(16).padStart(2, '0')).join('');
        const tempPath = `${EXPORT_CACHE_DIR}/ewa-export-${deps.clock.now()}-${nonce}-${safeName}`;

        await deps.filesystem.writeFile({
          path: tempPath,
          data: bytesToBase64(data),
          directory: deps.cacheDirectory,
          recursive: true,
        });

        try {
          const { uri } = await deps.filesystem.getUri({
            path: tempPath,
            directory: deps.cacheDirectory,
          });
          await deps.share.share({
            title: 'Save Encrypted Backup',
            url: uri,
            dialogTitle: 'Save Encrypted Backup',
          });
          return true;
        } catch (err) {
          if (isCancelError(err)) {
            return false;
          }
          throw err;
        } finally {
          await deps.filesystem
            .deleteFile({ path: tempPath, directory: deps.cacheDirectory })
            .catch(() => undefined);
        }
      },

      async pickFile(_extensions: string[]): Promise<PickedFile | null> {
        let result: {
          files?: Array<{ name?: string; size?: number; data?: string; path?: string }>;
        };
        try {
          result = await deps.filePicker.pickFiles({
            limit: 1,
            readData: true,
          });
        } catch (err) {
          if (isCancelError(err)) {
            return null;
          }
          throw err;
        }

        const file = result.files?.[0];
        if (!file) {
          return null;
        }

        try {
          if (typeof file.size === 'number' && file.size > MAX_EXPORT_FILE_BYTES) {
            throw new Error('Selected backup file exceeds the 16 MiB size limit.');
          }

          if (typeof file.data !== 'string' || file.data.length === 0) {
            throw new Error('Selected backup file could not be read.');
          }

          const bytes = base64ToBytes(file.data);
          if (bytes.byteLength > MAX_EXPORT_FILE_BYTES) {
            throw new Error('Selected backup file exceeds the 16 MiB size limit.');
          }

          return {
            name: file.name || 'backup.ewa',
            data: bytes,
          };
        } finally {
          // On iOS, @capawesome/capacitor-file-picker copies picked documents into
          // Library/Caches/<UUID>/<name> and does not clean them up automatically.
          if (
            platform === 'ios' &&
            typeof file.path === 'string' &&
            file.path.startsWith('file://')
          ) {
            await deps.filesystem.deleteFile({ path: file.path }).catch(() => undefined);
          }
        }
      },
    },

    camera: {
      async checkPermission(): Promise<CameraPermissionStatus> {
        const res = await deps.barcodeScanner.checkPermissions();
        return mapCameraPermission(res.camera);
      },

      async scanQrCode(): Promise<string | null> {
        const current = await deps.barcodeScanner.checkPermissions();
        let status = mapCameraPermission(current.camera);
        if (status !== 'granted') {
          const requested = await deps.barcodeScanner.requestPermissions();
          status = mapCameraPermission(requested.camera);
          if (status !== 'granted') {
            return null;
          }
        }

        try {
          const result = await deps.barcodeScanner.scan({
            formats: [deps.qrBarcodeFormat],
          });
          const first = result.barcodes[0];
          return first?.rawValue ?? first?.displayValue ?? null;
        } catch (err) {
          if (isCancelError(err)) {
            return null;
          }
          throw err;
        }
      },
    },

    clipboard: {
      async copySensitive(text: string, autoClearMs?: number): Promise<void> {
        const gen = ++copyGeneration;
        const clampedMs = clampAutoClearMs(autoClearMs);
        cancelClipboardTimer();
        const hash = await sha256Hex(text);
        if (gen !== copyGeneration) {
          return;
        }

        let copiedNatively = false;
        if (deps.sensitiveClipboard) {
          try {
            await deps.sensitiveClipboard.copySensitive({ text, autoClearMs: clampedMs });
            copiedNatively = true;
          } catch (err) {
            if (!isUnimplementedError(err)) {
              throw err;
            }
          }
        }

        if (gen !== copyGeneration) {
          return;
        }

        if (!copiedNatively) {
          await deps.clipboard.write({ string: text });
        }

        if (gen !== copyGeneration) {
          return;
        }

        cancelClipboardTimer();
        // On iOS, SensitiveClipboardPlugin sets UIPasteboard .localOnly + .expirationDate
        // natively at the OS level (expires even when backgrounded/terminated). Skip JS
        // Clipboard.read() polling so iOS 16+ never triggers paste-permission alerts or
        // pulls unrelated clipboard content from other apps into the WebView.
        if (platform === 'ios' && copiedNatively) {
          expectedClipboardHash = null;
          clipboardClearAtMs = 0;
          detachVisibilityListener();
          return;
        }

        expectedClipboardHash = hash;
        clipboardClearAtMs = deps.clock.now() + clampedMs;
        ensureVisibilityListener();
        clipboardClearTimer = setTimeout(() => {
          void clearClipboardIfOwned();
        }, clampedMs);
      },
    },

    biometrics: {
      async isAvailable(): Promise<boolean> {
        try {
          const result = await deps.biometricAuth.checkBiometry();
          return Boolean(result.isAvailable);
        } catch {
          return false;
        }
      },

      async authenticate(reason: string): Promise<boolean> {
        try {
          await deps.biometricAuth.authenticate({
            reason,
            cancelTitle: 'Use PIN',
            iosFallbackTitle: 'Use PIN',
            androidTitle: 'Unlock Everywhere Auth',
            androidSubtitle: reason,
            allowDeviceCredential: false,
          });
          return true;
        } catch {
          return false;
        }
      },
    },
    ...(deps.syncHttp
      ? {
          syncTransport: {
            checkPermission: async (serverUrl: string) =>
              isValidMobileSyncServerUrl(serverUrl) ? ('granted' as const) : ('denied' as const),
            requestPermission: async (serverUrl: string) => {
              if (!isValidMobileSyncServerUrl(serverUrl)) {
                return false;
              }
              try {
                await deps.syncHttp!.authorizeOrigin?.({ url: serverUrl });
                authorizedSyncOrigin = true;
                return true;
              } catch {
                return false;
              }
            },
            revokePermission: async () => {
              authorizedSyncOrigin = false;
              await deps.syncHttp!.revokeOrigin?.().catch(() => undefined);
            },
            request: async (req: SyncHttpRequest) => {
              if (!authorizedSyncOrigin && deps.syncHttp!.authorizeOrigin) {
                await ensureSecureStorageConfigured();
                try {
                  const rawConfig = await deps.secureStorage.get('ewa_sync_config_v1');
                  if (typeof rawConfig === 'string' && rawConfig.length > 0) {
                    const parsed = JSON.parse(rawConfig) as { serverUrl?: unknown };
                    if (
                      typeof parsed?.serverUrl === 'string' &&
                      isValidMobileSyncServerUrl(parsed.serverUrl)
                    ) {
                      await deps.syncHttp!.authorizeOrigin({ url: parsed.serverUrl });
                      authorizedSyncOrigin = true;
                    }
                  }
                } catch {
                  // Ignore missing/invalid config; native plugin will fail closed.
                }
              }
              return deps.syncHttp!.request(req);
            },
          },
        }
      : {}),
  };
}

export function createCapacitorAdapter(): PlatformAdapter {
  const sensitiveClipboard = registerPlugin<SensitiveClipboardPluginApi>('SensitiveClipboard');
  const syncHttp = registerPlugin<SyncHttpPluginApi>('SyncHttp');

  return createCapacitorAdapterWithPlugins({
    getPlatform: () => Capacitor.getPlatform(),
    clock: new SystemClock(),
    keychainAccessWhenUnlockedThisDeviceOnly: KeychainAccess.whenUnlockedThisDeviceOnly,
    libraryNoCloudDirectory: Directory.LibraryNoCloud,
    cacheDirectory: Directory.Cache,
    qrBarcodeFormat: BarcodeFormat.QrCode,
    secureStorage: SecureStorage,
    filesystem: Filesystem,
    share: Share,
    filePicker: FilePicker,
    barcodeScanner: BarcodeScanner,
    clipboard: Clipboard,
    sensitiveClipboard,
    syncHttp,
    biometricAuth: BiometricAuth,
  });
}
