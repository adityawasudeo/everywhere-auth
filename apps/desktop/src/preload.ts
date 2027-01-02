import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS, type ElectronBridgeApi } from './ipc-contract.js';

const platform: ElectronBridgeApi['capabilities']['platform'] =
  process.platform === 'darwin' ? 'macos' : process.platform === 'win32' ? 'windows' : 'linux';

const bridge: ElectronBridgeApi = {
  capabilities: {
    platform,
    hasLiveQrScanner: false,
    // Indicates platform-level Touch ID API availability; callers gate UI on biometrics.isAvailable().
    hasBiometrics: process.platform === 'darwin',
    supportsClipboardAutoClear: true,
    supportsSync: true,
  },
  secureStorage: {
    getSecret: (key: string) => ipcRenderer.invoke(IPC_CHANNELS.SECURE_GET, key),
    setSecret: (key: string, value: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.SECURE_SET, { key, value }),
    deleteSecret: (key: string) => ipcRenderer.invoke(IPC_CHANNELS.SECURE_DELETE, key),
    clearAll: () => ipcRenderer.invoke(IPC_CHANNELS.SECURE_CLEAR_ALL),
  },
  vaultStorage: {
    readEncryptedVault: () => ipcRenderer.invoke(IPC_CHANNELS.VAULT_READ),
    writeEncryptedVault: (data: Uint8Array) => ipcRenderer.invoke(IPC_CHANNELS.VAULT_WRITE, data),
    deleteVault: () => ipcRenderer.invoke(IPC_CHANNELS.VAULT_DELETE),
  },
  fileIO: {
    saveFile: (filename: string, data: Uint8Array, mimeType: string) =>
      ipcRenderer.invoke(IPC_CHANNELS.FILE_SAVE, { filename, data, mimeType }),
    pickFile: (extensions: string[]) => ipcRenderer.invoke(IPC_CHANNELS.FILE_PICK, extensions),
  },
  clipboard: {
    copySensitive: (text: string, autoClearMs?: number) =>
      ipcRenderer.invoke(IPC_CHANNELS.CLIPBOARD_COPY, { text, autoClearMs }),
  },
  biometrics: {
    isAvailable: () => ipcRenderer.invoke(IPC_CHANNELS.BIOMETRICS_AVAILABLE),
    authenticate: (reason: string) => ipcRenderer.invoke(IPC_CHANNELS.BIOMETRICS_AUTH, reason),
  },
  syncRequest: (req) => ipcRenderer.invoke(IPC_CHANNELS.SYNC_REQUEST, req),
  syncAuthorizeOrigin: (serverUrl: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.SYNC_AUTHORIZE_ORIGIN, serverUrl),
  syncRevokeOrigin: () => ipcRenderer.invoke(IPC_CHANNELS.SYNC_REVOKE_ORIGIN),
};

contextBridge.exposeInMainWorld('everywhereAuth', bridge);
