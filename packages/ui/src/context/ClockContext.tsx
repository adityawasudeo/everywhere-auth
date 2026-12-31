import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { ClockProvider } from '@everywhere-auth/platform';
import { usePlatform } from './PlatformContext.js';

export interface ClockSubscription {
  subscribe(listener: () => void): () => void;
}

export interface ClockContextValue {
  clock: ClockProvider;
  /** Monotonic counter incremented when a test harness manually shifts the clock */
  clockVersion: number;
  now(): number;
}

const ClockContext = createContext<ClockContextValue | null>(null);

export interface ClockProviderWrapperProps {
  clock?: ClockProvider;
  subscription?: ClockSubscription;
  children: ReactNode;
}

export function ClockProviderWrapper({
  clock: clockProp,
  subscription,
  children,
}: ClockProviderWrapperProps) {
  const platform = usePlatform();
  const clock = clockProp ?? platform.clock;
  const [clockVersion, setClockVersion] = useState(0);

  useEffect(() => {
    if (!subscription) {
      return;
    }
    return subscription.subscribe(() => {
      setClockVersion((v) => v + 1);
    });
  }, [subscription]);

  const now = useCallback(() => clock.now(), [clock]);

  const value = useMemo<ClockContextValue>(
    () => ({ clock, clockVersion, now }),
    [clock, clockVersion, now]
  );

  return <ClockContext.Provider value={value}>{children}</ClockContext.Provider>;
}

export function useClock(): ClockContextValue {
  const ctx = useContext(ClockContext);
  if (!ctx) {
    throw new Error('useClock must be used within a ClockProviderWrapper');
  }
  return ctx;
}
