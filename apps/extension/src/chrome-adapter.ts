import { base64ToBytes, bytesToBase64, normalizeHostname, zeroize } from '@everywhere-auth/core';
import {
  SystemClock,
  type ActiveTabContext,
  type ClockProvider,
  type PickedFile,
  type PlatformAdapter,
  type PlatformCapabilities,
  type SyncHttpRequest,
  type SyncHttpResponse,
  type SyncPermissionStatus,
} from '@everywhere-auth/platform';
import {
  ActiveTabPermissionError,
  decodeQrFromBlob,
  decodeQrFromDataUrl,
} from './tab-qr-scanner.js';
import { extractPinnedOriginFromConfigJson, toSyncOriginPattern } from './sync-origin.js';

export const VAULT_ENC_STORAGE_KEY = 'ewa_vault_enc_v1';
export const SESSION_VEK_STORAGE_KEY = 'ewa_session_vek_v1';
export const SYNC_CONFIG_STORAGE_KEY = 'ewa_sync_config_v1';
export const SYNC_STATE_STORAGE_KEY = 'ewa_sync_state_v1';
export const SYNC_PENDING_ROTATION_STORAGE_KEY = 'ewa_sync_pending_rotation_v1';
export const AUTOFILL_OVERLAY_SCRIPT_ID = 'ewa-2fa-overlay';
export const AUTOFILL_OVERLAY_ENABLED_KEY = 'ewa_autofill_overlay_enabled_v1';
/** Requested/removed via optional_host_permissions (required by chrome.tabs.captureVisibleTab). */
export const REQUESTED_HOST_ORIGINS = ['<all_urls>'] as const;
/** Checked via permissions.contains() and matched in registerContentScripts (avoids withheld file:///*). */
export const WEB_HOST_ORIGINS = ['https://*/*', 'http://*/*'] as const;
const MAX_PICKED_FILE_BYTES = 16 * 1024 * 1024;
const DEFAULT_CLIPBOARD_AUTO_CLEAR_MS = 30_000;
const VALID_SECURE_STORAGE_KEY_RE = /^ewa_[a-z0-9_]+$/;
const VALID_SESSION_STORAGE_KEY_RE = /^ewa_session_[a-z0-9_]+$/;

function assertValidSecureStorageKey(key: string): void {
  if (!VALID_SECURE_STORAGE_KEY_RE.test(key) || key === VAULT_ENC_STORAGE_KEY) {
    throw new Error(`Invalid extension secureStorage key: ${key}`);
  }
}

function assertValidSessionStorageKey(key: string): void {
  if (!VALID_SESSION_STORAGE_KEY_RE.test(key)) {
    throw new Error(`Invalid extension sessionStorage key: ${key}`);
  }
}

export interface ChromeMessageSenderLike {
  id?: string;
}

export interface ChromeApiLike {
  runtime: {
    id?: string;
    sendMessage(message: unknown): Promise<unknown>;
    onMessage: {
      addListener(listener: (message: unknown, sender?: ChromeMessageSenderLike) => void): void;
      removeListener(listener: (message: unknown, sender?: ChromeMessageSenderLike) => void): void;
    };
  };
  storage: {
    local: {
      get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
      clear(): Promise<void>;
    };
    session: {
      get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
      clear(): Promise<void>;
    };
    onChanged: {
      addListener(
        listener: (
          changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
          areaName: string
        ) => void
      ): void;
      removeListener(
        listener: (
          changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
          areaName: string
        ) => void
      ): void;
    };
  };
  tabs: {
    query(
      queryInfo: chrome.tabs.QueryInfo
    ): Promise<Array<{ id?: number; url?: string; windowId?: number }>>;
    captureVisibleTab(windowId: number, options: { format: 'png' }): Promise<string>;
  };
  permissions?: {
    contains(permissions: { origins: string[] }): Promise<boolean>;
    request(permissions: { origins: string[] }): Promise<boolean>;
    remove(permissions: { origins: string[] }): Promise<boolean>;
    getAll?(): Promise<{ origins?: string[] }>;
  };
  scripting?: {
    getRegisteredContentScripts(filter?: { ids?: string[] }): Promise<Array<{ id: string }>>;
    registerContentScripts(
      scripts: Array<{
        id: string;
        js: string[];
        matches: string[];
        runAt: 'document_idle';
        allFrames: boolean;
      }>
    ): Promise<void>;
    unregisterContentScripts(filter?: { ids?: string[] }): Promise<void>;
    executeScript?(injection: { target: { tabId: number }; files: string[] }): Promise<unknown>;
  };
}

export interface ChromeExtensionAdapterDeps {
  chromeApi?: ChromeApiLike;
  clock?: ClockProvider;
  decodeDataUrl?: (dataUrl: string) => Promise<string | null>;
  decodeBlob?: (blob: Blob) => Promise<string | null>;
}

const CAPABILITIES: PlatformCapabilities = {
  platform: 'chrome-extension',
  hasLiveQrScanner: false,
  hasBiometrics: false,
  supportsClipboardAutoClear: true,
  supportsPassphraseVekWrap: true,
  hasTabQrScanner: true,
  hasAutofillOverlay: true,
  supportsSync: true,
};

function openFileInput(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.position = 'fixed';
    input.style.left = '-9999px';
    input.style.opacity = '0';

    let settled = false;
    const cleanup = () => {
      input.remove();
    };
    const finish = (file: File | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(file);
    };

    input.addEventListener('change', () => {
      finish(input.files?.[0] ?? null);
    });
    input.addEventListener('cancel', () => {
      finish(null);
    });

    document.body.appendChild(input);
    input.click();
  });
}

export function createChromeExtensionAdapter(
  deps: ChromeExtensionAdapterDeps = {}
): PlatformAdapter {
  const api = deps.chromeApi ?? (globalThis.chrome as unknown as ChromeApiLike);
  const clock = deps.clock ?? new SystemClock();
  const decodeDataUrl = deps.decodeDataUrl ?? decodeQrFromDataUrl;
  const decodeBlob = deps.decodeBlob ?? decodeQrFromBlob;

  let copyGeneration = 0;
  let clearTimer: ReturnType<typeof setTimeout> | undefined;

  return {
    capabilities: CAPABILITIES,
    clock,
    secureStorage: {
      async getSecret(key: string): Promise<string | null> {
        assertValidSecureStorageKey(key);
        const result = await api.storage.local.get(key);
        const value = result[key];
        return typeof value === 'string' ? value : null;
      },
      async setSecret(key: string, value: string): Promise<void> {
        assertValidSecureStorageKey(key);
        await api.storage.local.set({ [key]: value });
      },
      async deleteSecret(key: string): Promise<void> {
        assertValidSecureStorageKey(key);
        await api.storage.local.remove(key);
      },
      async clearAll(): Promise<void> {
        const localConfig = await api.storage.local
          .get(SYNC_CONFIG_STORAGE_KEY)
          .catch(() => ({}) as Record<string, unknown>);
        const syncOrigin = extractPinnedOriginFromConfigJson(localConfig[SYNC_CONFIG_STORAGE_KEY]);
        await api.runtime.sendMessage({ type: 'EWA_SYNC_REVOKE_ORIGIN' }).catch(() => undefined);
        await api.scripting
          ?.unregisterContentScripts?.({ ids: [AUTOFILL_OVERLAY_SCRIPT_ID] })
          .catch(() => undefined);
        await api.permissions
          ?.remove?.({ origins: [...REQUESTED_HOST_ORIGINS] })
          .catch(() => undefined);
        if (api.permissions?.getAll) {
          const allPerms = await api.permissions.getAll().catch(() => ({ origins: [] }));
          const origins = Array.isArray(allPerms?.origins) ? allPerms.origins : [];
          for (const origin of origins) {
            if (typeof origin === 'string' && origin.length > 0) {
              await api.permissions?.remove?.({ origins: [origin] }).catch(() => undefined);
            }
          }
        } else if (syncOrigin) {
          await api.permissions?.remove?.({ origins: [`${syncOrigin}/*`] }).catch(() => undefined);
        }
        await api.storage.local.clear();
      },
    },
    vaultStorage: {
      async readEncryptedVault(): Promise<Uint8Array | null> {
        const result = await api.storage.local.get(VAULT_ENC_STORAGE_KEY);
        const value = result[VAULT_ENC_STORAGE_KEY];
        if (typeof value !== 'string' || value.length === 0) {
          return null;
        }
        return base64ToBytes(value);
      },
      async writeEncryptedVault(data: Uint8Array): Promise<void> {
        await api.storage.local.set({ [VAULT_ENC_STORAGE_KEY]: bytesToBase64(data) });
      },
      async deleteVault(): Promise<void> {
        await api.storage.local.remove(VAULT_ENC_STORAGE_KEY);
      },
    },
    sessionStorage: {
      async getSessionSecret(key: string): Promise<string | null> {
        assertValidSessionStorageKey(key);
        const result = await api.storage.session.get(key);
        const value = result[key];
        return typeof value === 'string' ? value : null;
      },
      async setSessionSecret(key: string, value: string): Promise<void> {
        assertValidSessionStorageKey(key);
        await api.storage.session.set({ [key]: value });
      },
      async deleteSessionSecret(key: string): Promise<void> {
        assertValidSessionStorageKey(key);
        await api.storage.session.remove(key);
      },
      async clearSession(): Promise<void> {
        await api.storage.session.clear();
        // Only clear the background alarm (session storage was already cleared above, avoiding a double-remove race).
        await api.runtime.sendMessage({ type: 'EWA_CLEAR_AUTOLOCK' }).catch(() => undefined);
      },
      onSessionCleared(listener: () => void): () => void {
        const handleChange = (
          changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
          areaName: string
        ) => {
          if (areaName === 'session' && SESSION_VEK_STORAGE_KEY in changes) {
            if (changes[SESSION_VEK_STORAGE_KEY]?.newValue === undefined) {
              listener();
            }
          }
        };
        api.storage.onChanged.addListener(handleChange);
        return () => {
          api.storage.onChanged.removeListener(handleChange);
        };
      },
      notifyActivity(autoLockMinutes: number): void {
        api.runtime
          .sendMessage({ type: 'EWA_RESET_AUTOLOCK', minutes: autoLockMinutes })
          .catch(() => undefined);
      },
    },
    fileIO: {
      async saveFile(filename: string, data: Uint8Array, mimeType: string): Promise<boolean> {
        const blob = new Blob([data as unknown as BlobPart], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.style.display = 'none';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
        return true;
      },
      async pickFile(extensions: string[]): Promise<PickedFile | null> {
        const accept = extensions.map((ext) => (ext.startsWith('.') ? ext : `.${ext}`)).join(',');
        const file = await openFileInput(accept);
        if (!file) {
          return null;
        }
        if (file.size > MAX_PICKED_FILE_BYTES) {
          throw new Error('Selected file exceeds the 16 MiB size limit.');
        }
        const buffer = await file.arrayBuffer();
        return {
          name: file.name,
          data: new Uint8Array(buffer),
        };
      },
    },
    camera: {
      async checkPermission() {
        return 'denied' as const;
      },
      async scanQrCode() {
        return null;
      },
    },
    clipboard: {
      async copySensitive(text: string, autoClearMs = DEFAULT_CLIPBOARD_AUTO_CLEAR_MS) {
        const generation = ++copyGeneration;
        if (clearTimer !== undefined) {
          clearTimeout(clearTimer);
          clearTimer = undefined;
        }
        await navigator.clipboard.writeText(text);
        if (generation !== copyGeneration) {
          return;
        }
        if (autoClearMs > 0) {
          clearTimer = setTimeout(() => {
            if (generation !== copyGeneration) return;
            clearTimer = undefined;
            if (typeof document !== 'undefined' && !document.hasFocus()) {
              return;
            }
            void navigator.clipboard
              .readText()
              .then((current) => {
                if (generation === copyGeneration && current === text) {
                  return navigator.clipboard.writeText('');
                }
                return undefined;
              })
              .catch(() => undefined);
          }, autoClearMs);
        }
      },
    },
    biometrics: {
      async isAvailable() {
        return false;
      },
      async authenticate() {
        return false;
      },
    },
    browserTab: {
      async getActiveTabContext(): Promise<ActiveTabContext> {
        try {
          const tabs = await api.tabs.query({ active: true, currentWindow: true });
          const tab = tabs[0];
          return { hostname: normalizeHostname(tab?.url) };
        } catch {
          return { hostname: null };
        }
      },
      onActiveTabChanged(listener: (context: ActiveTabContext) => void): () => void {
        let disposed = false;
        let currentWindowId: number | undefined;

        void api.tabs
          .query({ active: true, currentWindow: true })
          .then((tabs) => {
            if (!disposed && typeof tabs[0]?.windowId === 'number') {
              currentWindowId = tabs[0].windowId;
            }
          })
          .catch(() => undefined);

        const handleMessage = (message: unknown, sender?: ChromeMessageSenderLike) => {
          if (disposed || typeof message !== 'object' || message === null) return;
          if (api.runtime.id && sender?.id !== api.runtime.id) return;
          const msg = message as { type?: unknown; hostname?: unknown; windowId?: unknown };
          if (msg.type === 'EWA_ACTIVE_TAB_UPDATED') {
            if (
              typeof currentWindowId === 'number' &&
              typeof msg.windowId === 'number' &&
              msg.windowId !== currentWindowId
            ) {
              return;
            }
            listener({
              hostname: typeof msg.hostname === 'string' ? normalizeHostname(msg.hostname) : null,
            });
          }
        };

        const requery = () => {
          if (disposed) return;
          void api.tabs
            .query({ active: true, currentWindow: true })
            .then((tabs) => {
              if (disposed) return;
              if (typeof tabs[0]?.windowId === 'number') {
                currentWindowId = tabs[0].windowId;
              }
              listener({ hostname: normalizeHostname(tabs[0]?.url) });
            })
            .catch(() => undefined);
        };

        const handleVisibility = () => {
          if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
            requery();
          }
        };

        api.runtime.onMessage.addListener(handleMessage);
        if (typeof window !== 'undefined') {
          window.addEventListener('focus', requery);
        }
        if (typeof document !== 'undefined') {
          document.addEventListener('visibilitychange', handleVisibility);
        }
        return () => {
          disposed = true;
          api.runtime.onMessage.removeListener(handleMessage);
          if (typeof window !== 'undefined') {
            window.removeEventListener('focus', requery);
          }
          if (typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', handleVisibility);
          }
        };
      },
      async scanActiveTabQr(): Promise<string | null> {
        // Call permissions.request() synchronously BEFORE any await so Chrome preserves
        // the user-gesture token. Resolves immediately with no prompt if already granted.
        if (api.permissions?.request) {
          const granted = await api.permissions
            .request({ origins: [...REQUESTED_HOST_ORIGINS] })
            .catch(() => false);
          if (!granted) {
            throw new ActiveTabPermissionError();
          }
        }
        const tabs = await api.tabs.query({ active: true, currentWindow: true });
        const windowId = tabs[0]?.windowId;
        if (typeof windowId !== 'number') {
          throw new ActiveTabPermissionError();
        }
        let dataUrl: string;
        try {
          dataUrl = await api.tabs.captureVisibleTab(windowId, { format: 'png' });
        } catch {
          throw new ActiveTabPermissionError();
        }
        return decodeDataUrl(dataUrl);
      },
      async scanQrImageFile(): Promise<string | null> {
        const file = await openFileInput('image/png,image/jpeg,image/webp,image/gif,image/bmp');
        if (!file) {
          return null;
        }
        if (file.size > MAX_PICKED_FILE_BYTES) {
          throw new Error('Selected image exceeds the 16 MiB size limit.');
        }
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        try {
          const blob = new Blob([bytes as unknown as BlobPart], {
            type: file.type || 'image/png',
          });
          const decoded = await decodeBlob(blob);
          if (!decoded) {
            throw new Error(
              'No QR code found in the selected image. Make sure the image clearly shows a 2FA QR code.'
            );
          }
          return decoded;
        } finally {
          zeroize(bytes);
        }
      },
    },
    autofillOverlay: {
      async isEnabled(): Promise<boolean> {
        if (!api.permissions?.contains || !api.scripting?.getRegisteredContentScripts) {
          return false;
        }
        try {
          const hasPermission = await api.permissions.contains({ origins: [...WEB_HOST_ORIGINS] });
          if (!hasPermission) {
            return false;
          }
          const scripts = await api.scripting.getRegisteredContentScripts({
            ids: [AUTOFILL_OVERLAY_SCRIPT_ID],
          });
          return scripts.length > 0;
        } catch {
          return false;
        }
      },
      async setEnabled(enabled: boolean): Promise<boolean> {
        if (enabled) {
          if (!api.permissions?.request || !api.scripting?.registerContentScripts) {
            return false;
          }
          const granted = await api.permissions.request({ origins: [...REQUESTED_HOST_ORIGINS] });
          if (!granted) {
            return false;
          }
          await api.scripting
            .unregisterContentScripts?.({ ids: [AUTOFILL_OVERLAY_SCRIPT_ID] })
            .catch(() => undefined);
          await api.scripting.registerContentScripts([
            {
              id: AUTOFILL_OVERLAY_SCRIPT_ID,
              js: ['autofill-overlay.js'],
              matches: [...WEB_HOST_ORIGINS],
              runAt: 'document_idle',
              allFrames: false,
            },
          ]);
          await api.storage.local.set({ [AUTOFILL_OVERLAY_ENABLED_KEY]: '1' });
          // Best-effort inject into the active web tab immediately so already-open 2FA pages work without reload
          try {
            const tabs = await api.tabs.query({ active: true, currentWindow: true });
            const activeTab = tabs[0];
            if (
              typeof activeTab?.id === 'number' &&
              typeof activeTab.url === 'string' &&
              (activeTab.url.startsWith('https://') || activeTab.url.startsWith('http://'))
            ) {
              await api.scripting.executeScript?.({
                target: { tabId: activeTab.id },
                files: ['autofill-overlay.js'],
              });
            }
          } catch {
            // Ignore restricted tabs
          }
          return true;
        }

        await api.scripting
          ?.unregisterContentScripts?.({ ids: [AUTOFILL_OVERLAY_SCRIPT_ID] })
          .catch(() => undefined);
        await api.permissions
          ?.remove?.({ origins: [...REQUESTED_HOST_ORIGINS] })
          .catch(() => undefined);
        await api.storage.local.remove(AUTOFILL_OVERLAY_ENABLED_KEY);
        return false;
      },
    },
    syncTransport: {
      async checkPermission(serverUrl: string): Promise<SyncPermissionStatus> {
        let pattern: string;
        try {
          pattern = toSyncOriginPattern(serverUrl);
        } catch {
          return 'denied';
        }
        if (!api.permissions?.contains) {
          return 'denied';
        }
        const granted = await api.permissions.contains({ origins: [pattern] }).catch(() => false);
        return granted ? 'granted' : 'prompt';
      },
      async requestPermission(serverUrl: string): Promise<boolean> {
        let pattern: string;
        try {
          pattern = toSyncOriginPattern(serverUrl);
        } catch {
          return false;
        }
        if (!api.permissions?.request) {
          return false;
        }
        const granted = await api.permissions.request({ origins: [pattern] }).catch(() => false);
        if (!granted) {
          return false;
        }
        await api.runtime
          .sendMessage({ type: 'EWA_SYNC_AUTHORIZE_ORIGIN', serverUrl })
          .catch(() => undefined);
        return true;
      },
      async revokePermission(serverUrl: string): Promise<void> {
        await api.runtime.sendMessage({ type: 'EWA_SYNC_REVOKE_ORIGIN' }).catch(() => undefined);
        let pattern: string;
        try {
          pattern = toSyncOriginPattern(serverUrl);
        } catch {
          return;
        }
        await api.permissions?.remove?.({ origins: [pattern] }).catch(() => undefined);
      },
      async request(req: SyncHttpRequest): Promise<SyncHttpResponse> {
        const result = (await api.runtime.sendMessage({
          type: 'EWA_SYNC_REQUEST',
          request: req,
        })) as { ok: true; response: SyncHttpResponse } | { ok: false; error?: string } | undefined;
        if (!result || result.ok !== true) {
          throw new Error(result?.error ?? 'Sync request failed.');
        }
        return result.response;
      },
    },
  };
}
