import { normalizeHostname } from '@everywhere-auth/core/hostname';

export const AUTOLOCK_ALARM_NAME = 'ewa-autolock';
export const SESSION_VEK_STORAGE_KEY = 'ewa_session_vek_v1';
const VALID_AUTOLOCK_MINUTES = new Set([1, 2, 5, 15]);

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

chrome.runtime.onInstalled.addListener(() => {
  configureSidePanel();
});

configureSidePanel();

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (!isTrustedExtensionSender(sender) || typeof message !== 'object' || message === null) {
    return undefined;
  }
  const msg = message as { type?: unknown; minutes?: unknown };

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

  return undefined;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === AUTOLOCK_ALARM_NAME) {
    void chrome.storage.session.clear().catch(() => undefined);
  }
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs
    .get(tabId)
    .then((tab) => {
      broadcastActiveTab(tab.url, tab.windowId);
    })
    .catch(() => undefined);
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.url || changeInfo.status === 'complete')) {
    broadcastActiveTab(tab.url, tab.windowId);
  }
});
