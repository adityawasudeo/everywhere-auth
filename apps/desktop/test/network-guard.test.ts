import type { Session, WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import {
  hardenWebContents,
  installNetworkGuard,
  isAllowedDesktopUrl,
  isAllowedNavigationUrl,
} from '../src/network-guard.js';

describe('network-guard URL rules', () => {
  it('allows app://everywhere-auth, safe image data:, and app-scoped blob: URLs for subresources', () => {
    expect(isAllowedDesktopUrl('app://everywhere-auth/index.html')).toBe(true);
    expect(isAllowedDesktopUrl('app://everywhere-auth/assets/crypto.worker-abc.js')).toBe(true);
    expect(isAllowedDesktopUrl('data:image/png;base64,AAAA')).toBe(true);
    expect(isAllowedDesktopUrl('data:image/svg+xml;base64,AAAA')).toBe(true);
    expect(isAllowedDesktopUrl('blob:app://everywhere-auth/1234-5678')).toBe(true);
  });

  it('blocks external schemes, non-image data: URLs, and port/userinfo tricks', () => {
    expect(isAllowedDesktopUrl('https://example.com')).toBe(false);
    expect(isAllowedDesktopUrl('http://127.0.0.1:8080')).toBe(false);
    expect(isAllowedDesktopUrl('ws://localhost:1234')).toBe(false);
    expect(isAllowedDesktopUrl('wss://example.com/ws')).toBe(false);
    expect(isAllowedDesktopUrl('file:///etc/passwd')).toBe(false);
    expect(isAllowedDesktopUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isAllowedDesktopUrl('app://other-host/index.html')).toBe(false);
    expect(isAllowedDesktopUrl('app://everywhere-auth:8080/index.html')).toBe(false);
    expect(isAllowedDesktopUrl('app://user@everywhere-auth/index.html')).toBe(false);
    expect(isAllowedDesktopUrl('not-a-valid-url')).toBe(false);
  });

  it('isAllowedNavigationUrl permits only strict app://everywhere-auth origin (never data: or blob:)', () => {
    expect(isAllowedNavigationUrl('app://everywhere-auth/index.html')).toBe(true);
    expect(isAllowedNavigationUrl('data:image/png;base64,AAAA')).toBe(false);
    expect(isAllowedNavigationUrl('data:text/html,<h1>x</h1>')).toBe(false);
    expect(isAllowedNavigationUrl('blob:app://everywhere-auth/1234')).toBe(false);
    expect(isAllowedNavigationUrl('https://example.com')).toBe(false);
  });
});

describe('installNetworkGuard & hardenWebContents', () => {
  it('cancels outbound requests, counts blocks, disables spellchecker, and denies permissions', () => {
    let requestListener:
      ((details: { url: string }, cb: (resp: { cancel: boolean }) => void) => void) | null = null;
    let permReqHandler: ((wc: unknown, perm: string, cb: (ok: boolean) => void) => void) | null =
      null;
    let permCheckHandler: (() => boolean) | null = null;
    let devicePermHandler: (() => boolean) | null = null;
    const setSpellCheckerEnabled = vi.fn();

    const mockSession = {
      setSpellCheckerEnabled,
      webRequest: {
        onBeforeRequest: (
          fn: (details: { url: string }, cb: (resp: { cancel: boolean }) => void) => void
        ) => {
          requestListener = fn;
        },
      },
      setPermissionRequestHandler: (
        fn: (wc: unknown, perm: string, cb: (ok: boolean) => void) => void
      ) => {
        permReqHandler = fn;
      },
      setPermissionCheckHandler: (fn: () => boolean) => {
        permCheckHandler = fn;
      },
      setDevicePermissionHandler: (fn: () => boolean) => {
        devicePermHandler = fn;
      },
    } as unknown as Session;

    const guard = installNetworkGuard(mockSession);
    expect(setSpellCheckerEnabled).toHaveBeenCalledWith(false);
    expect(guard.getBlockedCount()).toBe(0);

    const allowCb = vi.fn();
    requestListener!({ url: 'app://everywhere-auth/index.html' }, allowCb);
    expect(allowCb).toHaveBeenCalledWith({ cancel: false });
    expect(guard.getBlockedCount()).toBe(0);

    const blockCb = vi.fn();
    requestListener!({ url: 'https://example.com/telemetry' }, blockCb);
    expect(blockCb).toHaveBeenCalledWith({ cancel: true });
    expect(guard.getBlockedCount()).toBe(1);

    const permCb = vi.fn();
    permReqHandler!(null, 'notifications', permCb);
    expect(permCb).toHaveBeenCalledWith(false);
    expect(permCheckHandler!()).toBe(false);
    expect(devicePermHandler!()).toBe(false);
  });

  it('hardens WebContents against popups, external/data navigation, redirects, and webviews', () => {
    let windowOpenHandler: (() => { action: string }) | null = null;
    const listeners = new Map<string, (event: { preventDefault(): void }, url?: string) => void>();

    const mockWebContents = {
      setWindowOpenHandler: (fn: () => { action: string }) => {
        windowOpenHandler = fn;
      },
      on: (event: string, fn: (e: { preventDefault(): void }, url?: string) => void) => {
        listeners.set(event, fn);
      },
    } as unknown as WebContents;

    hardenWebContents(mockWebContents);
    expect(windowOpenHandler!()).toEqual({ action: 'deny' });

    const navExternal = { preventDefault: vi.fn() };
    listeners.get('will-navigate')!(navExternal, 'https://evil.example');
    expect(navExternal.preventDefault).toHaveBeenCalledTimes(1);

    const navData = { preventDefault: vi.fn() };
    listeners.get('will-navigate')!(navData, 'data:text/html,<script>alert(1)</script>');
    expect(navData.preventDefault).toHaveBeenCalledTimes(1);

    const navApp = { preventDefault: vi.fn() };
    listeners.get('will-navigate')!(navApp, 'app://everywhere-auth/index.html');
    expect(navApp.preventDefault).not.toHaveBeenCalled();

    const redirectEvt = { preventDefault: vi.fn() };
    listeners.get('will-redirect')!(redirectEvt, 'https://evil.example');
    expect(redirectEvt.preventDefault).toHaveBeenCalledTimes(1);

    const webviewEvt = { preventDefault: vi.fn() };
    listeners.get('will-attach-webview')!(webviewEvt);
    expect(webviewEvt.preventDefault).toHaveBeenCalledTimes(1);
  });
});
