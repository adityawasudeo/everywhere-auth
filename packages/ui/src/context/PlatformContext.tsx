import { createContext, useContext, type ReactNode } from 'react';
import type { PlatformAdapter } from '@everywhere-auth/platform';

const PlatformContext = createContext<PlatformAdapter | null>(null);

export interface PlatformProviderProps {
  adapter: PlatformAdapter;
  children: ReactNode;
}

export function PlatformProvider({ adapter, children }: PlatformProviderProps) {
  return <PlatformContext.Provider value={adapter}>{children}</PlatformContext.Provider>;
}

export function usePlatform(): PlatformAdapter {
  const adapter = useContext(PlatformContext);
  if (!adapter) {
    throw new Error('usePlatform must be used within a PlatformProvider');
  }
  return adapter;
}
