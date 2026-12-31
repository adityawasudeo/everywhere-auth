import type { Session, WebContents } from 'electron';
import { APP_ORIGIN, isStrictAppOriginUrl } from './ipc-schema.js';

const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,/i;

export function isAllowedNavigationUrl(rawUrl: string): boolean {
  return isStrictAppOriginUrl(rawUrl);
}

export function isAllowedDesktopUrl(rawUrl: string): boolean {
  if (isStrictAppOriginUrl(rawUrl)) {
    return true;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol === 'data:') {
    return SAFE_DATA_IMAGE_RE.test(rawUrl);
  }

  if (parsed.protocol === 'blob:' && rawUrl.startsWith(`blob:${APP_ORIGIN}/`)) {
    return true;
  }

  return false;
}

export function installNetworkGuard(ses: Session): { getBlockedCount(): number } {
  let blockedCount = 0;

  if (typeof ses.setSpellCheckerEnabled === 'function') {
    ses.setSpellCheckerEnabled(false);
  }

  ses.webRequest.onBeforeRequest((details, callback) => {
    const allowed = isAllowedDesktopUrl(details.url);
    if (!allowed) {
      blockedCount += 1;
    }
    callback({ cancel: !allowed });
  });

  ses.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });

  ses.setPermissionCheckHandler(() => false);

  if (typeof ses.setDevicePermissionHandler === 'function') {
    ses.setDevicePermissionHandler(() => false);
  }

  return {
    getBlockedCount: () => blockedCount,
  };
}

export function hardenWebContents(webContents: WebContents): void {
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigationUrl(url)) {
      event.preventDefault();
    }
  });

  webContents.on('will-redirect', (event, url) => {
    if (!isAllowedNavigationUrl(url)) {
      event.preventDefault();
    }
  });

  webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
}
