import { useEffect, useRef } from 'react';
import { useClock } from '../context/ClockContext.js';
import { usePlatform } from '../context/PlatformContext.js';
import { useVault } from '../context/VaultContext.js';

export function useAutoLock(): void {
  const platform = usePlatform();
  const { status, hasPinLock, autoLockMinutes, lockNow } = useVault();
  const { clock, clockVersion } = useClock();
  const lastActivityRef = useRef<number>(clock.now());
  const lastNotifiedRef = useRef<number>(0);

  useEffect(() => {
    lastActivityRef.current = clock.now();
  }, [status, hasPinLock, autoLockMinutes, clock]);

  useEffect(() => {
    if (status !== 'unlocked' || !hasPinLock || autoLockMinutes <= 0) {
      return;
    }

    const timeoutMs = autoLockMinutes * 60_000;
    let exactTimer: ReturnType<typeof setTimeout> | undefined;

    const notifyBackground = (force = false) => {
      const now = clock.now();
      if (now < lastNotifiedRef.current) {
        lastNotifiedRef.current = 0;
      }
      if (force || now - lastNotifiedRef.current >= 5_000) {
        lastNotifiedRef.current = now;
        platform.sessionStorage?.notifyActivity?.(autoLockMinutes);
      }
    };

    const scheduleCheck = () => {
      clearTimeout(exactTimer);
      const now = clock.now();
      if (now < lastActivityRef.current) {
        lastActivityRef.current = now;
      }
      const elapsed = now - lastActivityRef.current;
      if (elapsed >= timeoutMs) {
        lockNow();
        return;
      }
      const remaining = Math.max(50, timeoutMs - elapsed);
      exactTimer = setTimeout(() => {
        checkTimeout();
      }, remaining);
    };

    const checkTimeout = () => {
      const now = clock.now();
      if (now < lastActivityRef.current) {
        lastActivityRef.current = now;
        scheduleCheck();
        return;
      }
      if (now - lastActivityRef.current >= timeoutMs) {
        lockNow();
      } else {
        scheduleCheck();
      }
    };

    notifyBackground(true);
    checkTimeout();

    const recordActivity = () => {
      lastActivityRef.current = clock.now();
      notifyBackground(false);
      scheduleCheck();
    };

    const handleVisibility = () => {
      checkTimeout();
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', recordActivity, { passive: true });
      window.addEventListener('keydown', recordActivity, { passive: true });
      window.addEventListener('touchstart', recordActivity, { passive: true });
      window.addEventListener('focus', handleVisibility);
      window.addEventListener('pagehide', handleVisibility);
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    const intervalId = setInterval(checkTimeout, 5_000);

    return () => {
      clearTimeout(exactTimer);
      clearInterval(intervalId);
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointerdown', recordActivity);
        window.removeEventListener('keydown', recordActivity);
        window.removeEventListener('touchstart', recordActivity);
        window.removeEventListener('focus', handleVisibility);
        window.removeEventListener('pagehide', handleVisibility);
      }
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
    };
  }, [status, hasPinLock, autoLockMinutes, clock, clockVersion, lockNow, platform]);
}
