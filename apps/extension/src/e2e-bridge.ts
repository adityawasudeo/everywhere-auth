import type { ActiveTabContext, PlatformAdapter } from '@everywhere-auth/platform';
import { ControllableTestClock } from '@everywhere-auth/platform';

export interface EwaExtensionTestBridge {
  setClockTime(ms: number): void;
  advanceClockBy(ms: number): void;
  setActiveTabHostname(hostname: string | null): void;
}

declare global {
  interface Window {
    __EWA_EXT_TEST__?: EwaExtensionTestBridge;
  }
}

export function attachExtensionE2eBridge(adapter: PlatformAdapter): {
  clock: ControllableTestClock;
  adapter: PlatformAdapter;
  subscribe: (listener: () => void) => () => void;
} {
  const clock = new ControllableTestClock(Date.now());
  const clockListeners = new Set<() => void>();
  const tabListeners = new Set<(ctx: ActiveTabContext) => void>();
  let overriddenHostname: string | null | undefined;

  const notifyClock = () => {
    for (const listener of clockListeners) {
      listener();
    }
  };

  const baseTab = adapter.browserTab;
  const wrappedAdapter: PlatformAdapter = {
    ...adapter,
    clock,
    browserTab: baseTab
      ? {
          ...baseTab,
          async getActiveTabContext(): Promise<ActiveTabContext> {
            if (overriddenHostname !== undefined) {
              return { hostname: overriddenHostname };
            }
            return baseTab.getActiveTabContext();
          },
          onActiveTabChanged(listener: (ctx: ActiveTabContext) => void): () => void {
            tabListeners.add(listener);
            const wrappedListener = (ctx: ActiveTabContext) => {
              if (overriddenHostname !== undefined) {
                return;
              }
              listener(ctx);
            };
            const unsub = baseTab.onActiveTabChanged?.(wrappedListener);
            return () => {
              tabListeners.delete(listener);
              unsub?.();
            };
          },
        }
      : undefined,
  };

  window.__EWA_EXT_TEST__ = {
    setClockTime(ms: number) {
      clock.setTime(ms);
      notifyClock();
    },
    advanceClockBy(ms: number) {
      clock.advanceBy(ms);
      notifyClock();
    },
    setActiveTabHostname(hostname: string | null) {
      overriddenHostname = hostname;
      for (const listener of tabListeners) {
        listener({ hostname });
      }
    },
  };

  return {
    clock,
    adapter: wrappedAdapter,
    subscribe(listener: () => void): () => void {
      clockListeners.add(listener);
      return () => {
        clockListeners.delete(listener);
      };
    },
  };
}
