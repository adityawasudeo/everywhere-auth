import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  SyncAuthError,
  SyncNetworkError,
  SyncService,
  type HostingPairingSession,
  type JoinedPairingInfo,
  type JoinerPairingSession,
  type SyncNowResult,
} from '@everywhere-auth/core';
import { useClock } from './ClockContext.js';
import { usePlatform } from './PlatformContext.js';
import { useVault } from './VaultContext.js';

export type SyncStatus =
  'disabled' | 'idle' | 'syncing' | 'synced' | 'offline' | 'auth_error' | 'error';

export const SYNC_MUTATION_DEBOUNCE_MS = 1_500;
export const SYNC_FOREGROUND_THROTTLE_MS = 15_000;

export interface SyncContextValue {
  isSupported: boolean;
  isEnabled: boolean;
  status: SyncStatus;
  serverUrl: string | null;
  defaultSyncServerUrl: string | null;
  lastSyncedAt: string | null;
  pendingCount: number;
  lastError: string | null;
  enableSync(rawServerUrl: string): Promise<{ recoveryKey: string; syncResult: SyncNowResult }>;
  restoreFromRecoveryKey(recoveryKey: string): Promise<SyncNowResult>;
  syncNow(): Promise<SyncNowResult | null>;
  exportRecoveryKey(): Promise<string>;
  rotateSyncKey(): Promise<{ recoveryKey: string; currentSeq: number }>;
  disableSync(options?: { deleteRemote?: boolean }): Promise<void>;
  startHostingPairing(): Promise<HostingPairingSession>;
  pollPairingJoin(session: HostingPairingSession): Promise<JoinedPairingInfo>;
  approvePairing(session: HostingPairingSession, pk2Raw: Uint8Array): Promise<void>;
  rejectPairing(session: HostingPairingSession): Promise<void>;
  cancelPairing(session: HostingPairingSession): Promise<void>;
  joinPairing(pairingUri: string, deviceLabel: string): Promise<JoinerPairingSession>;
  pollPairingBlob(
    session: JoinerPairingSession
  ): Promise<{ status: 'waiting_approval' } | { status: 'completed'; syncResult: SyncNowResult }>;
}

const SyncContext = createContext<SyncContextValue | null>(null);

function classifySyncError(err: unknown): { status: SyncStatus; message: string } {
  const message = err instanceof Error ? err.message : 'Sync failed';
  if (err instanceof SyncAuthError) {
    return { status: 'auth_error', message };
  }
  if (err instanceof SyncNetworkError) {
    return { status: 'offline', message };
  }
  return { status: 'error', message };
}

export const DEFAULT_SYNC_SERVER_URL = 'https://ea.wasudeo.com';

export interface SyncProviderProps {
  defaultSyncServerUrl?: string;
  children: ReactNode;
}

export function SyncProvider({ defaultSyncServerUrl, children }: SyncProviderProps) {
  const platform = usePlatform();
  const { clock } = useClock();
  const {
    status: vaultStatus,
    vaultService,
    wipeGeneration,
    onVaultMutated,
    refreshAccounts,
  } = useVault();

  const isSupported =
    platform.capabilities.supportsSync === true && platform.syncTransport !== undefined;

  const syncService = useMemo(() => {
    if (!isSupported) {
      return null;
    }
    return new SyncService(
      {
        ...platform,
        clock,
      },
      vaultService
    );
  }, [isSupported, platform, clock, vaultService]);

  const [isEnabled, setIsEnabled] = useState(false);
  const [status, setStatus] = useState<SyncStatus>('disabled');
  const [serverUrl, setServerUrl] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [lastError, setLastError] = useState<string | null>(null);

  const epochRef = useRef(0);
  const enabledRef = useRef(false);
  const vaultStatusRef = useRef(vaultStatus);
  vaultStatusRef.current = vaultStatus;
  const mountedRef = useRef(true);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastForegroundAttemptMsRef = useRef<number | null>(null);

  const setEnabledState = useCallback((next: boolean) => {
    enabledRef.current = next;
    setIsEnabled(next);
  }, []);

  const clearDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const resetInMemoryState = useCallback(() => {
    epochRef.current += 1;
    setEnabledState(false);
    clearDebounce();
    lastForegroundAttemptMsRef.current = null;
    setStatus('disabled');
    setServerUrl(null);
    setLastSyncedAt(null);
    setPendingCount(0);
    setLastError(null);
  }, [clearDebounce, setEnabledState]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearDebounce();
    };
  }, [clearDebounce]);

  const refreshMetadata = useCallback(
    async (epoch: number) => {
      if (!syncService) return;
      const [config, state] = await Promise.all([syncService.getConfig(), syncService.getState()]);
      if (!mountedRef.current || epoch !== epochRef.current) return;
      if (!config) {
        setEnabledState(false);
        setStatus('disabled');
        setServerUrl(null);
        setLastSyncedAt(null);
        setPendingCount(0);
        return;
      }
      setEnabledState(true);
      setServerUrl(config.serverUrl);
      setLastSyncedAt(state.lastSyncedAt);
      setPendingCount(state.dirtyRecordIds.length);
    },
    [syncService, setEnabledState]
  );

  const syncNow = useCallback(async (): Promise<SyncNowResult | null> => {
    if (!syncService || !enabledRef.current || vaultStatusRef.current !== 'unlocked') {
      return null;
    }
    const epoch = epochRef.current;
    setStatus('syncing');
    setLastError(null);
    try {
      const result = await syncService.syncNow();
      if (!mountedRef.current || epoch !== epochRef.current) {
        return result;
      }
      refreshAccounts();
      const state = await syncService.getState();
      if (!mountedRef.current || epoch !== epochRef.current) {
        return result;
      }
      setLastSyncedAt(result.lastSyncedAt);
      setPendingCount(state.dirtyRecordIds.length);
      setStatus('synced');
      setLastError(null);
      return result;
    } catch (err) {
      if (!mountedRef.current || epoch !== epochRef.current) {
        return null;
      }
      const classified = classifySyncError(err);
      setStatus(classified.status);
      setLastError(classified.message);
      await refreshMetadata(epoch).catch(() => undefined);
      return null;
    }
  }, [syncService, refreshAccounts, refreshMetadata]);

  const requireService = useCallback((): SyncService => {
    if (!syncService) {
      throw new Error('Zero-knowledge sync is not supported on this platform.');
    }
    return syncService;
  }, [syncService]);

  const requireUnlockedService = useCallback((): SyncService => {
    const service = requireService();
    if (vaultStatusRef.current !== 'unlocked') {
      throw new Error('Vault is locked');
    }
    return service;
  }, [requireService]);

  const enableSync = useCallback(
    async (rawServerUrl: string) => {
      const service = requireUnlockedService();
      const epoch = epochRef.current;
      setLastError(null);
      try {
        const res = await service.enableSync(rawServerUrl);
        if (!mountedRef.current || epoch !== epochRef.current) {
          return res;
        }
        refreshAccounts();
        await refreshMetadata(epoch);
        setStatus('synced');
        setLastSyncedAt(res.syncResult.lastSyncedAt);
        setLastError(null);
        return res;
      } catch (err) {
        if (mountedRef.current && epoch === epochRef.current) {
          await refreshMetadata(epoch).catch(() => undefined);
          if (enabledRef.current) {
            const classified = classifySyncError(err);
            setStatus(classified.status);
            setLastError(classified.message);
          } else {
            setStatus('disabled');
            setLastError(null);
          }
        }
        throw err;
      }
    },
    [requireUnlockedService, refreshAccounts, refreshMetadata]
  );

  const restoreFromRecoveryKey = useCallback(
    async (recoveryKey: string) => {
      const service = requireUnlockedService();
      const epoch = epochRef.current;
      setLastError(null);
      try {
        const res = await service.restoreFromRecoveryKey(recoveryKey);
        if (!mountedRef.current || epoch !== epochRef.current) {
          return res;
        }
        refreshAccounts();
        await refreshMetadata(epoch);
        setStatus('synced');
        setLastSyncedAt(res.lastSyncedAt);
        setLastError(null);
        return res;
      } catch (err) {
        if (mountedRef.current && epoch === epochRef.current) {
          await refreshMetadata(epoch).catch(() => undefined);
          if (enabledRef.current) {
            const classified = classifySyncError(err);
            setStatus(classified.status);
            setLastError(classified.message);
          } else {
            setStatus('disabled');
            setLastError(null);
          }
        }
        throw err;
      }
    },
    [requireUnlockedService, refreshAccounts, refreshMetadata]
  );

  const exportRecoveryKey = useCallback(async () => {
    const service = requireUnlockedService();
    return service.exportRecoveryKey();
  }, [requireUnlockedService]);

  const rotateSyncKey = useCallback(async () => {
    const service = requireUnlockedService();
    const epoch = epochRef.current;
    clearDebounce();
    setStatus('syncing');
    setLastError(null);
    try {
      const result = await service.rotateSyncKey();
      if (!mountedRef.current || epoch !== epochRef.current) {
        return result;
      }
      await refreshMetadata(epoch);
      setStatus('synced');
      setLastError(null);
      return result;
    } catch (err) {
      if (mountedRef.current && epoch === epochRef.current) {
        const classified = classifySyncError(err);
        setStatus(classified.status);
        setLastError(classified.message);
      }
      throw err;
    }
  }, [requireUnlockedService, clearDebounce, refreshMetadata]);

  const disableSync = useCallback(
    async (options?: { deleteRemote?: boolean }) => {
      const service = requireUnlockedService();
      clearDebounce();
      await service.disableSync(options);
      if (!mountedRef.current) return;
      resetInMemoryState();
    },
    [requireUnlockedService, clearDebounce, resetInMemoryState]
  );

  const startHostingPairing = useCallback(async () => {
    const service = requireUnlockedService();
    return service.startHostingPairing();
  }, [requireUnlockedService]);

  const pollPairingJoin = useCallback(
    async (session: HostingPairingSession) => {
      const service = requireUnlockedService();
      return service.pollPairingJoin(session);
    },
    [requireUnlockedService]
  );

  const approvePairing = useCallback(
    async (session: HostingPairingSession, pk2Raw: Uint8Array) => {
      const service = requireUnlockedService();
      await service.approvePairing(session, pk2Raw);
    },
    [requireUnlockedService]
  );

  const rejectPairing = useCallback(
    async (session: HostingPairingSession) => {
      const service = requireUnlockedService();
      await service.rejectPairing(session);
    },
    [requireUnlockedService]
  );

  const cancelPairing = useCallback(
    async (session: HostingPairingSession) => {
      const service = requireService();
      await service.cancelPairing(session);
    },
    [requireService]
  );

  const joinPairing = useCallback(
    async (pairingUri: string, deviceLabel: string) => {
      const service = requireUnlockedService();
      return service.joinPairing(pairingUri, deviceLabel);
    },
    [requireUnlockedService]
  );

  const pollPairingBlob = useCallback(
    async (session: JoinerPairingSession) => {
      const service = requireUnlockedService();
      const epoch = epochRef.current;
      const res = await service.pollPairingBlob(session);
      if (res.status === 'completed' && mountedRef.current && epoch === epochRef.current) {
        setEnabledState(true);
        refreshAccounts();
        await refreshMetadata(epoch);
        setStatus('synced');
        setLastSyncedAt(res.syncResult.lastSyncedAt);
        setLastError(null);
      }
      return res;
    },
    [requireUnlockedService, setEnabledState, refreshAccounts, refreshMetadata]
  );

  // Reset sync state on lock / error / wipe; bootstrap & auto-sync on unlock
  useEffect(() => {
    if (!syncService || vaultStatus !== 'unlocked') {
      resetInMemoryState();
      return;
    }

    const epoch = ++epochRef.current;
    let active = true;

    async function bootstrapSync() {
      if (!syncService) return;
      try {
        const config = await syncService.getConfig();
        if (!active || !mountedRef.current || epoch !== epochRef.current) return;
        if (!config) {
          setEnabledState(false);
          setStatus('disabled');
          setServerUrl(null);
          setLastSyncedAt(null);
          setPendingCount(0);
          setLastError(null);
          return;
        }
        const state = await syncService.getState();
        if (!active || !mountedRef.current || epoch !== epochRef.current) return;
        setEnabledState(true);
        setServerUrl(config.serverUrl);
        setLastSyncedAt(state.lastSyncedAt);
        setPendingCount(state.dirtyRecordIds.length);
        setStatus('idle');
        setLastError(null);

        // Auto-sync on vault unlock / app mount
        lastForegroundAttemptMsRef.current = clock.now();
        setStatus('syncing');
        try {
          const result = await syncService.syncNow();
          if (!active || !mountedRef.current || epoch !== epochRef.current) return;
          refreshAccounts();
          const nextState = await syncService.getState();
          if (!active || !mountedRef.current || epoch !== epochRef.current) return;
          setLastSyncedAt(result.lastSyncedAt);
          setPendingCount(nextState.dirtyRecordIds.length);
          setStatus('synced');
          setLastError(null);
        } catch (err) {
          if (!active || !mountedRef.current || epoch !== epochRef.current) return;
          const classified = classifySyncError(err);
          setStatus(classified.status);
          setLastError(classified.message);
        }
      } catch (err) {
        if (!active || !mountedRef.current || epoch !== epochRef.current) return;
        if (enabledRef.current) {
          setStatus('error');
          setLastError(err instanceof Error ? err.message : 'Failed to read sync configuration');
        } else {
          setEnabledState(false);
          setStatus('disabled');
          setLastError(null);
        }
      }
    }

    void bootstrapSync();
    return () => {
      active = false;
      clearDebounce();
    };
  }, [
    syncService,
    vaultStatus,
    wipeGeneration,
    clock,
    refreshAccounts,
    resetInMemoryState,
    clearDebounce,
    setEnabledState,
  ]);

  // Event-driven sync after local mutations (1500ms debounce)
  useEffect(() => {
    if (!syncService || vaultStatus !== 'unlocked') {
      return;
    }
    return onVaultMutated((recordIds) => {
      if (!enabledRef.current || recordIds.length === 0) {
        return;
      }
      const epoch = epochRef.current;
      void syncService
        .markRecordsDirty(recordIds)
        .then(async () => {
          if (!mountedRef.current || epoch !== epochRef.current) return;
          const state = await syncService.getState();
          if (!mountedRef.current || epoch !== epochRef.current) return;
          setPendingCount(state.dirtyRecordIds.length);
        })
        .catch(() => undefined);

      clearDebounce();
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        if (mountedRef.current && enabledRef.current && epoch === epochRef.current) {
          void syncNow();
        }
      }, SYNC_MUTATION_DEBOUNCE_MS);
    });
  }, [syncService, vaultStatus, onVaultMutated, clearDebounce, syncNow]);

  // Foreground sync (visibilitychange -> visible & window focus, throttled 15s)
  useEffect(() => {
    if (!syncService || vaultStatus !== 'unlocked' || typeof window === 'undefined') {
      return;
    }
    const maybeForegroundSync = () => {
      if (!enabledRef.current || !mountedRef.current) return;
      const now = clock.now();
      const last = lastForegroundAttemptMsRef.current;
      if (last !== null && now - last < SYNC_FOREGROUND_THROTTLE_MS) {
        return;
      }
      lastForegroundAttemptMsRef.current = now;
      void syncNow();
    };

    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        maybeForegroundSync();
      }
    };

    window.addEventListener('focus', maybeForegroundSync);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      window.removeEventListener('focus', maybeForegroundSync);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [syncService, vaultStatus, clock, syncNow]);

  const value = useMemo<SyncContextValue>(
    () => ({
      isSupported,
      isEnabled,
      status,
      serverUrl,
      defaultSyncServerUrl: defaultSyncServerUrl?.trim()
        ? defaultSyncServerUrl.trim()
        : DEFAULT_SYNC_SERVER_URL,
      lastSyncedAt,
      pendingCount,
      lastError,
      enableSync,
      restoreFromRecoveryKey,
      syncNow,
      exportRecoveryKey,
      rotateSyncKey,
      disableSync,
      startHostingPairing,
      pollPairingJoin,
      approvePairing,
      rejectPairing,
      cancelPairing,
      joinPairing,
      pollPairingBlob,
    }),
    [
      isSupported,
      isEnabled,
      status,
      serverUrl,
      defaultSyncServerUrl,
      lastSyncedAt,
      pendingCount,
      lastError,
      enableSync,
      restoreFromRecoveryKey,
      syncNow,
      exportRecoveryKey,
      rotateSyncKey,
      disableSync,
      startHostingPairing,
      pollPairingJoin,
      approvePairing,
      rejectPairing,
      cancelPairing,
      joinPairing,
      pollPairingBlob,
    ]
  );

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSync(): SyncContextValue {
  const ctx = useContext(SyncContext);
  if (!ctx) {
    throw new Error('useSync must be used within a SyncProvider');
  }
  return ctx;
}
