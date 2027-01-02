import { afterEach, describe, expect, it, vi } from 'vitest';
import { encode } from 'uqr';
import {
  createChromeExtensionAdapter,
  type ChromeApiLike,
  type ChromeMessageSenderLike,
} from '../src/chrome-adapter.js';
import {
  ActiveTabPermissionError,
  MAX_IMAGE_EDGE_PX,
  decodeQrFromBlob,
  decodeQrFromDataUrl,
  decodeQrFromRgba,
} from '../src/tab-qr-scanner.js';

function createMockChromeApi(options?: {
  tabUrl?: string | undefined;
  tabWindowId?: number | undefined;
  captureShouldThrow?: boolean;
  runtimeId?: string;
}): {
  api: ChromeApiLike;
  localStore: Map<string, unknown>;
  sessionStore: Map<string, unknown>;
  messages: unknown[];
  syncCalled: { count: number };
  triggerSessionChange: (key: string, newValue: unknown) => void;
  triggerRuntimeMessage: (message: unknown, sender?: ChromeMessageSenderLike) => void;
} {
  const localStore = new Map<string, unknown>();
  const sessionStore = new Map<string, unknown>();
  const messages: unknown[] = [];
  const syncCalled = { count: 0 };
  const runtimeId = options?.runtimeId ?? 'ext-test-id';
  const storageListeners = new Set<
    (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void
  >();
  const messageListeners = new Set<(message: unknown, sender?: ChromeMessageSenderLike) => void>();

  const api: ChromeApiLike & {
    storage: ChromeApiLike['storage'] & {
      sync: { get: () => void; set: () => void };
    };
  } = {
    runtime: {
      id: runtimeId,
      async sendMessage(message: unknown) {
        messages.push(message);
      },
      onMessage: {
        addListener(listener) {
          messageListeners.add(listener);
        },
        removeListener(listener) {
          messageListeners.delete(listener);
        },
      },
    },
    storage: {
      local: {
        async get(keys) {
          if (typeof keys === 'string') {
            return localStore.has(keys) ? { [keys]: localStore.get(keys) } : {};
          }
          return Object.fromEntries(localStore.entries());
        },
        async set(items) {
          for (const [k, v] of Object.entries(items)) {
            localStore.set(k, v);
          }
        },
        async remove(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) {
            localStore.delete(k);
          }
        },
        async clear() {
          localStore.clear();
        },
      },
      session: {
        async get(keys) {
          if (typeof keys === 'string') {
            return sessionStore.has(keys) ? { [keys]: sessionStore.get(keys) } : {};
          }
          return Object.fromEntries(sessionStore.entries());
        },
        async set(items) {
          for (const [k, v] of Object.entries(items)) {
            sessionStore.set(k, v);
          }
        },
        async remove(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) {
            sessionStore.delete(k);
          }
        },
        async clear() {
          sessionStore.clear();
        },
      },
      sync: {
        get() {
          syncCalled.count += 1;
          throw new Error('chrome.storage.sync must never be called');
        },
        set() {
          syncCalled.count += 1;
          throw new Error('chrome.storage.sync must never be called');
        },
      },
      onChanged: {
        addListener(listener) {
          storageListeners.add(listener);
        },
        removeListener(listener) {
          storageListeners.delete(listener);
        },
      },
    },
    tabs: {
      async query() {
        return [
          {
            url: options && 'tabUrl' in options ? options.tabUrl : 'https://www.github.com/login',
            windowId: options && 'tabWindowId' in options ? options.tabWindowId : 1,
          },
        ];
      },
      async captureVisibleTab() {
        if (options?.captureShouldThrow) {
          throw new Error('Either the activeTab permission is required...');
        }
        return 'data:image/png;base64,AAAA';
      },
    },
  };

  return {
    api,
    localStore,
    sessionStore,
    messages,
    syncCalled,
    triggerSessionChange(key: string, newValue: unknown) {
      for (const listener of storageListeners) {
        listener({ [key]: { oldValue: 'old', newValue } }, 'session');
      }
    },
    triggerRuntimeMessage(message: unknown, sender?: ChromeMessageSenderLike) {
      for (const listener of messageListeners) {
        listener(message, sender);
      }
    },
  };
}

describe('chrome-adapter', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('stores secrets and vault in chrome.storage.local (never sync), validates keys, and manages session VEK', async () => {
    const mock = createMockChromeApi();
    const adapter = createChromeExtensionAdapter({ chromeApi: mock.api });

    await adapter.secureStorage.setSecret('ewa_test', 'value');
    expect(await adapter.secureStorage.getSecret('ewa_test')).toBe('value');
    await expect(adapter.secureStorage.setSecret('evil_key', 'x')).rejects.toThrow(
      'Invalid extension secureStorage key'
    );
    await expect(adapter.secureStorage.setSecret('ewa_vault_enc_v1', 'x')).rejects.toThrow(
      'Invalid extension secureStorage key'
    );

    const payload = new Uint8Array([1, 2, 3, 4]);
    await adapter.vaultStorage.writeEncryptedVault(payload);
    expect(await adapter.vaultStorage.readEncryptedVault()).toEqual(payload);

    await adapter.sessionStorage?.setSessionSecret('ewa_session_vek_v1', 'abc');
    expect(await adapter.sessionStorage?.getSessionSecret('ewa_session_vek_v1')).toBe('abc');
    await expect(adapter.sessionStorage?.setSessionSecret('bad_key', 'x')).rejects.toThrow(
      'Invalid extension sessionStorage key'
    );

    const onCleared = vi.fn();
    const unsub = adapter.sessionStorage?.onSessionCleared?.(onCleared);
    mock.triggerSessionChange('ewa_session_vek_v1', undefined);
    expect(onCleared).toHaveBeenCalledTimes(1);
    unsub?.();

    await adapter.sessionStorage?.clearSession();
    expect(mock.sessionStore.size).toBe(0);
    expect(mock.messages).toContainEqual({ type: 'EWA_CLEAR_AUTOLOCK' });

    adapter.sessionStorage?.notifyActivity?.(5);
    expect(mock.messages).toContainEqual({ type: 'EWA_RESET_AUTOLOCK', minutes: 5 });
    expect(mock.syncCalled.count).toBe(0);
  });

  it('normalizes active tab hostname, handles missing/non-web URLs, and filters sender & windowId', async () => {
    const mock = createMockChromeApi({ tabUrl: 'https://www.github.com/settings/security' });
    const adapter = createChromeExtensionAdapter({ chromeApi: mock.api });
    expect((await adapter.browserTab?.getActiveTabContext())?.hostname).toBe('github.com');

    const received: Array<string | null> = [];
    const unsub = adapter.browserTab?.onActiveTabChanged?.((ctx) => received.push(ctx.hostname));
    await Promise.resolve();

    // Untrusted sender must be ignored
    mock.triggerRuntimeMessage(
      { type: 'EWA_ACTIVE_TAB_UPDATED', hostname: 'evil.com', windowId: 1 },
      { id: 'other-extension-id' }
    );
    // Different windowId must be ignored
    mock.triggerRuntimeMessage(
      { type: 'EWA_ACTIVE_TAB_UPDATED', hostname: 'otherwindow.com', windowId: 99 },
      { id: 'ext-test-id' }
    );
    // Trusted same-window message is normalized and delivered
    mock.triggerRuntimeMessage(
      { type: 'EWA_ACTIVE_TAB_UPDATED', hostname: 'https://www.Cloudflare.com/dash', windowId: 1 },
      { id: 'ext-test-id' }
    );
    expect(received).toEqual(['cloudflare.com']);
    unsub?.();

    const missingUrlMock = createMockChromeApi({ tabUrl: undefined });
    const missingAdapter = createChromeExtensionAdapter({ chromeApi: missingUrlMock.api });
    expect((await missingAdapter.browserTab?.getActiveTabContext())?.hostname).toBeNull();

    const chromeUrlMock = createMockChromeApi({ tabUrl: 'chrome://extensions' });
    const chromeAdapter = createChromeExtensionAdapter({ chromeApi: chromeUrlMock.api });
    expect((await chromeAdapter.browserTab?.getActiveTabContext())?.hostname).toBeNull();
  });

  it('captures active tab QR via decodeDataUrl and throws ActiveTabPermissionError when capture fails', async () => {
    const mock = createMockChromeApi();
    const decodeDataUrl = vi.fn(async () => 'otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP');
    const adapter = createChromeExtensionAdapter({ chromeApi: mock.api, decodeDataUrl });

    expect(await adapter.browserTab?.scanActiveTabQr()).toBe(
      'otpauth://totp/Test?secret=JBSWY3DPEHPK3PXP'
    );
    expect(decodeDataUrl).toHaveBeenCalledWith('data:image/png;base64,AAAA');

    const deniedMock = createMockChromeApi({ captureShouldThrow: true });
    const deniedAdapter = createChromeExtensionAdapter({ chromeApi: deniedMock.api });
    await expect(deniedAdapter.browserTab?.scanActiveTabQr()).rejects.toBeInstanceOf(
      ActiveTabPermissionError
    );
  });

  it('supports generation-guarded 30s clipboard auto-clear', async () => {
    vi.useFakeTimers();
    let clipboardText = '';
    const writeText = vi.fn(async (text: string) => {
      clipboardText = text;
    });
    const readText = vi.fn(async () => clipboardText);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText, readText },
    });
    vi.spyOn(document, 'hasFocus').mockReturnValue(true);

    const mock = createMockChromeApi();
    const adapter = createChromeExtensionAdapter({ chromeApi: mock.api });

    await adapter.clipboard.copySensitive('111222', 30_000);
    await vi.advanceTimersByTimeAsync(15_000);
    // Second copy supersedes first timer
    await adapter.clipboard.copySensitive('333444', 30_000);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(clipboardText).toBe('333444');

    await vi.advanceTimersByTimeAsync(10_000);
    expect(clipboardText).toBe('');
  });

  it('decodes a real QR matrix rendered via uqr offline using jsQR', () => {
    const uri = 'otpauth://totp/GitHub:alice@example.com?secret=JBSWY3DPEHPK3PXP&issuer=GitHub';
    const qr = encode(uri, { ecc: 'M', border: 2 });
    const scale = 4;
    const width = qr.size * scale;
    const height = qr.size * scale;
    const rgba = new Uint8ClampedArray(width * height * 4);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const dark = qr.data[Math.floor(y / scale)]?.[Math.floor(x / scale)] === true;
        const c = dark ? 0 : 255;
        const i = (y * width + x) * 4;
        rgba[i] = c;
        rgba[i + 1] = c;
        rgba[i + 2] = c;
        rgba[i + 3] = 255;
      }
    }

    expect(decodeQrFromRgba(rgba, width, height)).toBe(uri);
  });

  it('rejects non-image/malformed data URLs and decompression-bomb image dimensions', async () => {
    expect(await decodeQrFromDataUrl('data:text/html;base64,PGh0bWw+')).toBeNull();
    expect(await decodeQrFromDataUrl('data:image/png;base64,***not-base64***')).toBeNull();

    const closeMock = vi.fn();
    const originalCreateImageBitmap = globalThis.createImageBitmap;
    Object.defineProperty(globalThis, 'createImageBitmap', {
      configurable: true,
      value: vi.fn(async () => ({
        width: MAX_IMAGE_EDGE_PX + 1,
        height: 100,
        close: closeMock,
      })),
    });
    try {
      const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
      await expect(decodeQrFromBlob(blob)).rejects.toThrow('too large to scan safely');
      expect(closeMock).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(globalThis, 'createImageBitmap', {
        configurable: true,
        value: originalCreateImageBitmap,
      });
    }
  });

  it('manages opt-in autofillOverlay permission grant, deny, and disable', async () => {
    let permGranted = false;
    let grantResult = true;
    const registeredScripts: Array<{ id: string }> = [];
    const mock = createMockChromeApi();
    mock.api.permissions = {
      async contains() {
        return permGranted;
      },
      async request() {
        if (grantResult) permGranted = true;
        return grantResult;
      },
      async remove() {
        permGranted = false;
        return true;
      },
    };
    mock.api.scripting = {
      async getRegisteredContentScripts(filter) {
        return registeredScripts.filter((s) => !filter?.ids || filter.ids.includes(s.id));
      },
      async registerContentScripts(scripts) {
        for (const s of scripts) registeredScripts.push({ id: s.id });
      },
      async unregisterContentScripts(filter) {
        const ids = new Set(filter?.ids ?? []);
        for (let i = registeredScripts.length - 1; i >= 0; i -= 1) {
          if (ids.has(registeredScripts[i]!.id)) registeredScripts.splice(i, 1);
        }
      },
    };

    const adapter = createChromeExtensionAdapter({ chromeApi: mock.api });
    expect(await adapter.autofillOverlay?.isEnabled()).toBe(false);

    // Denied grant keeps overlay disabled
    grantResult = false;
    expect(await adapter.autofillOverlay?.setEnabled(true)).toBe(false);
    expect(await adapter.autofillOverlay?.isEnabled()).toBe(false);
    expect(registeredScripts).toHaveLength(0);

    // Approved grant registers script and persists flag
    grantResult = true;
    expect(await adapter.autofillOverlay?.setEnabled(true)).toBe(true);
    expect(await adapter.autofillOverlay?.isEnabled()).toBe(true);
    expect(registeredScripts.map((s) => s.id)).toEqual(['ewa-2fa-overlay']);
    expect(mock.localStore.get('ewa_autofill_overlay_enabled_v1')).toBe('1');

    // Disabling unregisters script, removes permission, and clears flag
    expect(await adapter.autofillOverlay?.setEnabled(false)).toBe(false);
    expect(await adapter.autofillOverlay?.isEnabled()).toBe(false);
    expect(registeredScripts).toHaveLength(0);
    expect(mock.localStore.has('ewa_autofill_overlay_enabled_v1')).toBe(false);
  });

  it('allows sync storage keys, pins sync permissions per-origin, and revokes on clearAll()', async () => {
    const mock = createMockChromeApi();
    const grantedOrigins = new Set<string>();
    const removedBatches: string[][] = [];

    mock.api.permissions = {
      contains: vi.fn(async ({ origins }: { origins: string[] }) =>
        origins.every((o) => grantedOrigins.has(o))
      ),
      request: vi.fn(async ({ origins }: { origins: string[] }) => {
        for (const o of origins) grantedOrigins.add(o);
        return true;
      }),
      remove: vi.fn(async ({ origins }: { origins: string[] }) => {
        removedBatches.push(origins);
        for (const o of origins) grantedOrigins.delete(o);
        return true;
      }),
    };
    mock.api.runtime.sendMessage = vi.fn(async (msg: unknown) => {
      const payload = msg as { type?: string };
      if (payload.type === 'EWA_SYNC_REQUEST') {
        return {
          ok: true,
          response: { status: 200, headers: { 'content-type': 'application/json' }, body: '{}' },
        };
      }
      return { ok: true };
    });

    const adapter = createChromeExtensionAdapter({ chromeApi: mock.api });
    expect(adapter.capabilities.supportsSync).toBe(true);

    // Storage keys allowlist check
    await adapter.secureStorage.setSecret(
      'ewa_sync_config_v1',
      JSON.stringify({ serverUrl: 'https://sync.example.com' })
    );
    await adapter.secureStorage.setSecret('ewa_sync_state_v1', '{}');
    await adapter.secureStorage.setSecret('ewa_sync_pending_rotation_v1', '{}');

    // Per-origin permission lifecycle
    expect(await adapter.syncTransport?.checkPermission('https://sync.example.com')).toBe('prompt');
    expect(await adapter.syncTransport?.requestPermission('https://sync.example.com')).toBe(true);
    expect(await adapter.syncTransport?.checkPermission('https://sync.example.com')).toBe(
      'granted'
    );
    expect(await adapter.syncTransport?.checkPermission('http://evil.example.com')).toBe('denied');

    const res = await adapter.syncTransport?.request({
      method: 'GET',
      url: 'https://sync.example.com/health',
      headers: {},
    });
    expect(res?.status).toBe(200);

    await adapter.syncTransport?.revokePermission?.('https://sync.example.com');
    expect(await adapter.syncTransport?.checkPermission('https://sync.example.com')).toBe('prompt');

    // Re-grant and verify clearAll() revokes saved sync origin in its own call (not only batched with <all_urls>)
    removedBatches.length = 0;
    await adapter.syncTransport?.requestPermission('https://sync.example.com');
    await adapter.secureStorage.clearAll();
    expect(removedBatches).toContainEqual(['https://sync.example.com/*']);
    expect(mock.localStore.size).toBe(0);
  });
});
