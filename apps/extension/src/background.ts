import {
  base64ToBytes,
  bytesToBase64,
  decodeVaultEnvelope,
  encodeVaultEnvelope,
  generateHotp,
  generateTotp,
  matchAccountsForHostname,
  normalizeHostname,
  rankAccountsForPage,
  zeroize,
  type VaultPayloadV1,
} from '@everywhere-auth/core';
import type { SyncHttpRequest } from '@everywhere-auth/platform';
import { executeExtensionSyncRequest } from './sync-http.js';
import { extractPinnedOriginFromConfigJson, validateSyncOrigin } from './sync-origin.js';

export const AUTOLOCK_ALARM_NAME = 'ewa-autolock';
export const VAULT_ENC_STORAGE_KEY = 'ewa_vault_enc_v1';
export const WRAPPED_VEK_STORAGE_KEY = 'ewa_wrapped_vek_v1';
export const RAW_VEK_STORAGE_KEY = 'ewa_vek_v1';
export const SESSION_VEK_STORAGE_KEY = 'ewa_session_vek_v1';
export const SYNC_CONFIG_STORAGE_KEY = 'ewa_sync_config_v1';
export const AUTOFILL_OVERLAY_SCRIPT_ID = 'ewa-2fa-overlay';
export const AUTOFILL_OVERLAY_ENABLED_KEY = 'ewa_autofill_overlay_enabled_v1';
export const WEB_HOST_ORIGINS = ['https://*/*', 'http://*/*'] as const;

let authorizedSyncOrigin: string | null = null;

const VALID_AUTOLOCK_MINUTES = new Set([1, 2, 5, 15]);
const MAX_HINTS = 20;
const MAX_HINT_LEN = 128;

export interface ProbeMatchPayload {
  id: string;
  displayName: string;
  accountId: string;
  issuer: string;
  exactMatch: boolean;
}

export interface Probe2faResponse {
  locked: boolean;
  hostname: string | null;
  matches: ProbeMatchPayload[];
}

export interface RequestFillCodeResponse {
  ok: boolean;
  code?: string;
  error?: string;
}

export interface BackgroundStorageLike {
  local: {
    get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
    set(items: Record<string, unknown>): Promise<void>;
  };
  session: {
    get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
    clear(): Promise<void>;
  };
}

export interface BackgroundAutofillDeps {
  extensionId: string;
  storage: BackgroundStorageLike;
  nowMs?: () => number;
}

function configureSidePanel(): void {
  chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => undefined);
  chrome.storage.session
    ?.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })
    .catch(() => undefined);
}

function broadcastActiveTab(url?: string, windowId?: number): void {
  const hostname = normalizeHostname(url);
  chrome.runtime
    .sendMessage({ type: 'EWA_ACTIVE_TAB_UPDATED', hostname, windowId })
    .catch(() => undefined);
}

export function isTrustedExtensionSender(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id) {
    return false;
  }
  const expectedPrefix = chrome.runtime.getURL('');
  return typeof sender.url === 'string' && sender.url.startsWith(expectedPrefix);
}

function isTopFramePageSender(
  sender: chrome.runtime.MessageSender,
  extensionId: string
): { hostname: string; tab: chrome.tabs.Tab } | null {
  if (sender.id !== extensionId || sender.frameId !== 0 || !sender.tab?.url) {
    return null;
  }
  const hostname = normalizeHostname(sender.tab.url);
  if (!hostname) {
    return null;
  }
  return { hostname, tab: sender.tab };
}

function sanitizeHints(rawHints: unknown): string[] {
  if (!Array.isArray(rawHints)) {
    return [];
  }
  const result: string[] = [];
  for (const item of rawHints) {
    if (result.length >= MAX_HINTS) {
      break;
    }
    if (typeof item !== 'string') {
      continue;
    }
    const trimmed = item.trim();
    if (trimmed.length >= 3 && trimmed.length <= MAX_HINT_LEN) {
      result.push(trimmed);
    }
  }
  return result;
}

type LoadedVaultResult =
  | { state: 'empty' }
  | { state: 'locked' }
  | { state: 'unlocked'; payload: VaultPayloadV1; vek: Uint8Array };

async function loadVaultForAutofill(storage: BackgroundStorageLike): Promise<LoadedVaultResult> {
  const local = await storage.local.get([
    VAULT_ENC_STORAGE_KEY,
    WRAPPED_VEK_STORAGE_KEY,
    RAW_VEK_STORAGE_KEY,
  ]);
  const vaultEncB64 = local[VAULT_ENC_STORAGE_KEY];
  if (typeof vaultEncB64 !== 'string' || vaultEncB64.length === 0) {
    return { state: 'empty' };
  }

  let vekB64: unknown;
  const wrappedVekB64 = local[WRAPPED_VEK_STORAGE_KEY];
  if (typeof wrappedVekB64 === 'string' && wrappedVekB64.length > 0) {
    const session = await storage.session.get(SESSION_VEK_STORAGE_KEY);
    const sessionVekB64 = session[SESSION_VEK_STORAGE_KEY];
    if (typeof sessionVekB64 !== 'string' || sessionVekB64.length === 0) {
      return { state: 'locked' };
    }
    vekB64 = sessionVekB64;
  } else {
    const rawVekB64 = local[RAW_VEK_STORAGE_KEY];
    if (typeof rawVekB64 !== 'string' || rawVekB64.length === 0) {
      return { state: 'empty' };
    }
    vekB64 = rawVekB64;
  }

  let vek: Uint8Array | null = null;
  try {
    vek = base64ToBytes(vekB64 as string);
    const vaultBytes = base64ToBytes(vaultEncB64);
    const payload = await decodeVaultEnvelope(vaultBytes, vek);
    return { state: 'unlocked', payload, vek };
  } catch {
    if (vek) {
      zeroize(vek);
    }
    return { state: 'empty' };
  }
}

export async function handleProbe2fa(
  message: { hints?: unknown },
  sender: chrome.runtime.MessageSender,
  deps: BackgroundAutofillDeps
): Promise<Probe2faResponse> {
  const topFrame = isTopFramePageSender(sender, deps.extensionId);
  if (!topFrame) {
    return { locked: false, hostname: null, matches: [] };
  }

  const loaded = await loadVaultForAutofill(deps.storage);
  if (loaded.state === 'locked') {
    return { locked: true, hostname: topFrame.hostname, matches: [] };
  }
  if (loaded.state === 'empty') {
    return { locked: false, hostname: topFrame.hostname, matches: [] };
  }

  try {
    const hints = sanitizeHints(message.hints);
    const ranked = rankAccountsForPage(loaded.payload.accounts, topFrame.hostname, hints);
    return {
      locked: false,
      hostname: topFrame.hostname,
      matches: ranked.map(({ account, exactMatch }) => ({
        id: account.id,
        displayName: account.displayName,
        accountId: account.accountId,
        issuer: account.issuer,
        exactMatch,
      })),
    };
  } finally {
    zeroize(loaded.vek);
  }
}

let fillRequestQueue: Promise<void> = Promise.resolve();

function serializeFillOperation<T>(task: () => Promise<T>): Promise<T> {
  const result = fillRequestQueue.then(task, task);
  fillRequestQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

export async function handleRequestFillCode(
  message: { accountId?: unknown },
  sender: chrome.runtime.MessageSender,
  deps: BackgroundAutofillDeps
): Promise<RequestFillCodeResponse> {
  return serializeFillOperation(async () => {
    const topFrame = isTopFramePageSender(sender, deps.extensionId);
    if (!topFrame) {
      return { ok: false, error: 'Unsupported page' };
    }
    if (typeof message.accountId !== 'string' || message.accountId.length === 0) {
      return { ok: false, error: 'Invalid account identifier.' };
    }

    const loaded = await loadVaultForAutofill(deps.storage);
    if (loaded.state === 'locked') {
      return { ok: false, error: 'Vault is locked.' };
    }
    if (loaded.state === 'empty') {
      return { ok: false, error: 'Vault is empty.' };
    }

    try {
      const matchedIds = matchAccountsForHostname(loaded.payload.accounts, topFrame.hostname);
      if (!matchedIds.has(message.accountId)) {
        return { ok: false, error: 'Account does not match this site.' };
      }

      const accountIdx = loaded.payload.accounts.findIndex((a) => a.id === message.accountId);
      const account = loaded.payload.accounts[accountIdx];
      if (!account || account.deletedAt !== null) {
        return { ok: false, error: 'Account not found.' };
      }

      const nowMs = deps.nowMs ? deps.nowMs() : Date.now();
      if (account.type === 'hotp') {
        const counter = account.counter ?? 0;
        const code = await generateHotp({
          secret: account.secret,
          counter,
          digits: account.digits,
          algorithm: account.algorithm,
        });
        const updatedAccounts = [...loaded.payload.accounts];
        updatedAccounts[accountIdx] = {
          ...account,
          counter: counter + 1,
          updatedAt: new Date(nowMs).toISOString(),
          revision: account.revision + 1,
        };
        const updatedPayload: VaultPayloadV1 = {
          ...loaded.payload,
          accounts: updatedAccounts,
        };
        const encrypted = await encodeVaultEnvelope(updatedPayload, loaded.vek);
        await deps.storage.local.set({ [VAULT_ENC_STORAGE_KEY]: bytesToBase64(encrypted) });
        return { ok: true, code };
      }

      const totp = await generateTotp({
        secret: account.secret,
        digits: account.digits,
        algorithm: account.algorithm,
        period: account.period,
        nowMs,
      });
      return { ok: true, code: totp.code };
    } catch {
      return { ok: false, error: 'Failed to generate 2FA code.' };
    } finally {
      zeroize(loaded.vek);
    }
  });
}

export async function reconcileAutofillOverlayScript(): Promise<void> {
  try {
    const local = await chrome.storage.local.get(AUTOFILL_OVERLAY_ENABLED_KEY);
    if (local[AUTOFILL_OVERLAY_ENABLED_KEY] !== '1') {
      return;
    }
    const hasPerm = await chrome.permissions?.contains?.({ origins: [...WEB_HOST_ORIGINS] });
    if (!hasPerm) {
      return;
    }
    const existing = await chrome.scripting?.getRegisteredContentScripts?.({
      ids: [AUTOFILL_OVERLAY_SCRIPT_ID],
    });
    if (existing && existing.length > 0) {
      return;
    }
    await chrome.scripting?.registerContentScripts?.([
      {
        id: AUTOFILL_OVERLAY_SCRIPT_ID,
        js: ['autofill-overlay.js'],
        matches: [...WEB_HOST_ORIGINS],
        runAt: 'document_idle',
        allFrames: false,
      },
    ]);
  } catch {
    // Best-effort reconciliation on startup/install
  }
}

async function handleResetAutoLock(minutes: number): Promise<void> {
  if (VALID_AUTOLOCK_MINUTES.has(minutes)) {
    // In Chrome MV3, alarms.create with an existing name atomically replaces the alarm.
    await chrome.alarms.create(AUTOLOCK_ALARM_NAME, { delayInMinutes: minutes });
  } else {
    await chrome.alarms.clear(AUTOLOCK_ALARM_NAME);
  }
}

async function handleClearAutoLock(): Promise<void> {
  await chrome.alarms.clear(AUTOLOCK_ALARM_NAME);
}

async function handleClearSession(): Promise<void> {
  await chrome.alarms.clear(AUTOLOCK_ALARM_NAME);
  await chrome.storage.session.clear();
}

function getRuntimeDeps(): BackgroundAutofillDeps {
  return {
    extensionId: chrome.runtime.id,
    storage: chrome.storage,
  };
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    configureSidePanel();
    void reconcileAutofillOverlayScript();
  });

  chrome.runtime.onStartup?.addListener(() => {
    configureSidePanel();
    void reconcileAutofillOverlayScript();
  });

  chrome.permissions?.onAdded?.addListener(() => {
    void reconcileAutofillOverlayScript();
  });

  chrome.permissions?.onRemoved?.addListener(() => {
    void chrome.permissions
      ?.contains?.({ origins: [...WEB_HOST_ORIGINS] })
      .then((hasPerm) => {
        if (!hasPerm) {
          return chrome.scripting
            ?.unregisterContentScripts?.({ ids: [AUTOFILL_OVERLAY_SCRIPT_ID] })
            .catch(() => undefined);
        }
        return undefined;
      })
      .catch(() => undefined);
  });

  configureSidePanel();

  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (typeof message !== 'object' || message === null) {
      return undefined;
    }
    const msg = message as {
      type?: unknown;
      minutes?: unknown;
      hints?: unknown;
      accountId?: unknown;
    };

    if (msg.type === 'EWA_PROBE_2FA') {
      void handleProbe2fa(msg, sender, getRuntimeDeps())
        .then((res) => sendResponse(res))
        .catch(() => sendResponse({ locked: false, hostname: null, matches: [] }));
      return true;
    }

    if (msg.type === 'EWA_REQUEST_FILL_CODE') {
      void handleRequestFillCode(msg, sender, getRuntimeDeps())
        .then((res) => sendResponse(res))
        .catch(() => sendResponse({ ok: false, error: 'Failed to generate 2FA code.' }));
      return true;
    }

    if (msg.type === 'EWA_OPEN_SIDEPANEL') {
      const topFrame = isTopFramePageSender(sender, chrome.runtime.id);
      if (!topFrame) {
        sendResponse({
          ok: false,
          fallbackMessage: 'Click the Everywhere Auth toolbar icon to unlock.',
        });
        return undefined;
      }
      if (typeof topFrame.tab.windowId !== 'number' || !chrome.sidePanel?.open) {
        sendResponse({
          ok: false,
          fallbackMessage: 'Click the Everywhere Auth toolbar icon to unlock.',
        });
        return undefined;
      }
      void chrome.sidePanel
        .open({ windowId: topFrame.tab.windowId })
        .then(() => sendResponse({ ok: true }))
        .catch(() =>
          sendResponse({
            ok: false,
            fallbackMessage: 'Click the Everywhere Auth toolbar icon to unlock.',
          })
        );
      return true;
    }

    if (!isTrustedExtensionSender(sender)) {
      return undefined;
    }

    if (msg.type === 'EWA_RESET_AUTOLOCK') {
      const minutes = typeof msg.minutes === 'number' ? msg.minutes : 0;
      void handleResetAutoLock(minutes)
        .catch(() => undefined)
        .finally(() => sendResponse({ ok: true }));
      return true;
    }

    if (msg.type === 'EWA_CLEAR_AUTOLOCK') {
      void handleClearAutoLock()
        .catch(() => undefined)
        .finally(() => sendResponse({ ok: true }));
      return true;
    }

    if (msg.type === 'EWA_CLEAR_SESSION') {
      void handleClearSession()
        .catch(() => undefined)
        .finally(() => sendResponse({ ok: true }));
      return true;
    }

    if (msg.type === 'EWA_SYNC_AUTHORIZE_ORIGIN') {
      const serverUrl = (msg as { serverUrl?: unknown }).serverUrl;
      if (typeof serverUrl !== 'string') {
        sendResponse({ ok: false, error: 'Sync server URL is invalid.' });
        return undefined;
      }
      try {
        authorizedSyncOrigin = validateSyncOrigin(serverUrl).origin;
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : 'Sync server URL is invalid.',
        });
      }
      return undefined;
    }

    if (msg.type === 'EWA_SYNC_REVOKE_ORIGIN') {
      authorizedSyncOrigin = null;
      sendResponse({ ok: true });
      return undefined;
    }

    if (msg.type === 'EWA_SYNC_REQUEST') {
      const request = (msg as { request?: unknown }).request as SyncHttpRequest;
      void executeExtensionSyncRequest(request, {
        getPinnedOrigin: async () => {
          const local = await chrome.storage.local.get(SYNC_CONFIG_STORAGE_KEY);
          return (
            extractPinnedOriginFromConfigJson(local[SYNC_CONFIG_STORAGE_KEY]) ??
            authorizedSyncOrigin
          );
        },
      })
        .then((response) => sendResponse({ ok: true, response }))
        .catch((err) =>
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : 'Sync request failed.',
          })
        );
      return true;
    }

    return undefined;
  });

  chrome.alarms?.onAlarm?.addListener((alarm) => {
    if (alarm.name === AUTOLOCK_ALARM_NAME) {
      void chrome.storage.session.clear().catch(() => undefined);
    }
  });

  chrome.tabs?.onActivated?.addListener(({ tabId }) => {
    chrome.tabs
      .get(tabId)
      .then((tab) => {
        broadcastActiveTab(tab.url, tab.windowId);
      })
      .catch(() => undefined);
  });

  chrome.tabs?.onUpdated?.addListener((_tabId, changeInfo, tab) => {
    if (tab.active && (changeInfo.url || changeInfo.status === 'complete')) {
      broadcastActiveTab(tab.url, tab.windowId);
    }
  });
}
