export const APP_SCHEME = 'app' as const;
export const APP_HOST = 'everywhere-auth' as const;
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}` as const;

export const IPC_CHANNELS = {
  SECURE_GET: 'ewa:secure:get',
  SECURE_SET: 'ewa:secure:set',
  SECURE_DELETE: 'ewa:secure:delete',
  SECURE_CLEAR_ALL: 'ewa:secure:clearAll',
  VAULT_READ: 'ewa:vault:read',
  VAULT_WRITE: 'ewa:vault:write',
  VAULT_DELETE: 'ewa:vault:delete',
  FILE_SAVE: 'ewa:file:save',
  FILE_PICK: 'ewa:file:pick',
  CLIPBOARD_COPY: 'ewa:clipboard:copy',
  BIOMETRICS_AVAILABLE: 'ewa:biometrics:available',
  BIOMETRICS_AUTH: 'ewa:biometrics:auth',
  SYNC_REQUEST: 'ewa:sync:request',
  SYNC_AUTHORIZE_ORIGIN: 'ewa:sync:authorizeOrigin',
  SYNC_REVOKE_ORIGIN: 'ewa:sync:revokeOrigin',
} as const;

export interface SyncHttpRequest {
  method: 'GET' | 'POST' | 'DELETE';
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

export interface ElectronBridgeApi {
  capabilities: {
    platform: 'macos' | 'windows' | 'linux';
    hasLiveQrScanner: false;
    hasBiometrics: boolean;
    supportsClipboardAutoClear: true;
    supportsSync: true;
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
  syncRequest(req: SyncHttpRequest): Promise<SyncHttpResponse>;
  syncAuthorizeOrigin(serverUrl: string): Promise<boolean>;
  syncRevokeOrigin(): Promise<void>;
}
