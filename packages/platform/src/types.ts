export type PlatformKind =
  'ios' | 'android' | 'macos' | 'windows' | 'linux' | 'web' | 'chrome-extension';

export interface PlatformCapabilities {
  platform: PlatformKind;
  hasLiveQrScanner: boolean;
  hasBiometrics: boolean;
  supportsClipboardAutoClear: boolean;
  supportsPassphraseVekWrap?: boolean;
  hasTabQrScanner?: boolean;
  hasAutofillOverlay?: boolean;
  supportsSync?: boolean;
}

export interface ClockProvider {
  /** Returns current Unix epoch time in milliseconds */
  now(): number;
}

export interface SecureStorageAdapter {
  getSecret(key: string): Promise<string | null>;
  setSecret(key: string, value: string): Promise<void>;
  deleteSecret(key: string): Promise<void>;
  clearAll(): Promise<void>;
}

export interface VaultStorageAdapter {
  readEncryptedVault(): Promise<Uint8Array | null>;
  writeEncryptedVault(data: Uint8Array): Promise<void>;
  deleteVault(): Promise<void>;
}

export interface PickedFile {
  name: string;
  data: Uint8Array;
}

export interface FileIOAdapter {
  saveFile(filename: string, data: Uint8Array, mimeType: string): Promise<boolean>;
  pickFile(extensions: string[]): Promise<PickedFile | null>;
}

export type CameraPermissionStatus = 'granted' | 'denied' | 'prompt';

export interface CameraScannerAdapter {
  checkPermission(): Promise<CameraPermissionStatus>;
  /** Resolves raw QR payload string, or null if user cancels */
  scanQrCode(): Promise<string | null>;
}

export interface ClipboardAdapter {
  copySensitive(text: string, autoClearMs?: number): Promise<void>;
}

export interface BiometricAuthAdapter {
  isAvailable(): Promise<boolean>;
  authenticate(reason: string): Promise<boolean>;
}

export interface EphemeralSessionStorageAdapter {
  getSessionSecret(key: string): Promise<string | null>;
  setSessionSecret(key: string, value: string): Promise<void>;
  deleteSessionSecret(key: string): Promise<void>;
  clearSession(): Promise<void>;
  onSessionCleared?(listener: () => void): () => void;
  notifyActivity?(autoLockMinutes: number): void;
}

export interface ActiveTabContext {
  hostname: string | null;
}

export interface BrowserTabAdapter {
  getActiveTabContext(): Promise<ActiveTabContext>;
  onActiveTabChanged?(listener: (context: ActiveTabContext) => void): () => void;
  /** Captures visible active tab via activeTab and decodes QR payload, or throws a user-facing Error if activeTab gesture is required. Returns null if no QR found. */
  scanActiveTabQr(): Promise<string | null>;
  /** Opens a local image file picker and decodes a QR code offline. Returns null if cancelled or no QR found. */
  scanQrImageFile(): Promise<string | null>;
}

export interface AutofillOverlayAdapter {
  isEnabled(): Promise<boolean>;
  setEnabled(enabled: boolean): Promise<boolean>;
}

export type SyncPermissionStatus = 'granted' | 'denied' | 'prompt';

export interface SyncHttpRequest {
  method: 'GET' | 'POST' | 'DELETE';
  /** Fully normalized URL (origin + path, no query/hash/credentials). */
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs?: number;
}

export interface SyncHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface SyncTransport {
  /** Check whether requests to `serverUrl`'s origin are currently permitted. */
  checkPermission(serverUrl: string): Promise<SyncPermissionStatus>;
  /** Request permission to talk to `serverUrl`'s origin (e.g. Chrome optional_host_permissions). */
  requestPermission(serverUrl: string): Promise<boolean>;
  /** Revoke permission for `serverUrl`'s origin when disabling sync (no-op if unsupported). */
  revokePermission?(serverUrl: string): Promise<void>;
  /** Execute an origin-pinned HTTP request with zero ambient cookies or credentials. */
  request(req: SyncHttpRequest): Promise<SyncHttpResponse>;
}

export interface PlatformAdapter {
  capabilities: PlatformCapabilities;
  secureStorage: SecureStorageAdapter;
  vaultStorage: VaultStorageAdapter;
  fileIO: FileIOAdapter;
  camera: CameraScannerAdapter;
  clipboard: ClipboardAdapter;
  biometrics: BiometricAuthAdapter;
  clock: ClockProvider;
  sessionStorage?: EphemeralSessionStorageAdapter;
  browserTab?: BrowserTabAdapter;
  autofillOverlay?: AutofillOverlayAdapter;
  syncTransport?: SyncTransport;
}
