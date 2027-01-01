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
  VaultLockedError,
  VaultService,
  analyzeImport,
  exportVaultToEwa,
  hashPin,
  importVaultFromEwa,
  verifyPin,
  type AccountRecord,
  type ConflictResolutionAction,
  type CreateAccountInput,
  type ExportedAccountRecord,
  type ImportAnalysis,
  type ImportSummary,
  type PinHashRecord,
  type UpdateAccountInput,
  type VaultExportPayloadV1,
} from '@everywhere-auth/core';
import { useClock } from './ClockContext.js';
import { usePlatform } from './PlatformContext.js';

export const PIN_HASH_STORAGE_KEY = 'ewa_pin_hash_v1';
export const PIN_LOCKOUT_STORAGE_KEY = 'ewa_pin_lockout_v1';
export const AUTOLOCK_MINUTES_STORAGE_KEY = 'ewa_autolock_minutes_v1';

export type VaultStatus = 'loading' | 'locked' | 'unlocked' | 'error';

export interface CryptoWorkerClient {
  exportVaultToEwa(
    accounts: readonly AccountRecord[],
    passphrase: string,
    nowMs: number
  ): Promise<Uint8Array>;
  importVaultFromEwa(bytes: Uint8Array, passphrase: string): Promise<VaultExportPayloadV1>;
  hashPin(pin: string): Promise<PinHashRecord>;
  verifyPin(pin: string, record: PinHashRecord): Promise<boolean>;
  terminate?(): void;
}

const DEFAULT_CRYPTO_WORKER: CryptoWorkerClient = {
  exportVaultToEwa(accounts, passphrase, nowMs) {
    return exportVaultToEwa(accounts, passphrase, { now: () => nowMs });
  },
  importVaultFromEwa(bytes, passphrase) {
    return importVaultFromEwa(bytes, passphrase);
  },
  hashPin(pin) {
    return hashPin(pin);
  },
  verifyPin(pin, record) {
    return verifyPin(pin, record);
  },
};

export interface VaultContextValue {
  status: VaultStatus;
  errorMessage: string | null;
  accounts: readonly AccountRecord[];
  hasPinLock: boolean;
  autoLockMinutes: number;
  biometricsAvailable: boolean;
  failedAttempts: number;
  lockoutUntilMs: number | null;
  addAccount(input: CreateAccountInput): Promise<AccountRecord>;
  updateAccount(id: string, patch: UpdateAccountInput): Promise<AccountRecord>;
  deleteAccount(id: string): Promise<void>;
  incrementHotpCounter(id: string): Promise<AccountRecord>;
  exportEncrypted(passphrase: string): Promise<Uint8Array>;
  previewImport(ewaBytes: Uint8Array, passphrase: string): Promise<ImportAnalysis>;
  previewDirectImport(importedAccounts: readonly ExportedAccountRecord[]): ImportAnalysis;
  commitImport(
    analysis: ImportAnalysis,
    resolutions: ReadonlyMap<number, ConflictResolutionAction>
  ): Promise<ImportSummary>;
  setPinLock(pin: string): Promise<void>;
  removePinLock(currentPin: string): Promise<boolean>;
  setAutoLockMinutes(minutes: number): Promise<void>;
  unlockWithPin(pin: string): Promise<boolean>;
  unlockWithBiometrics(): Promise<boolean>;
  lockNow(): void;
  wipeAllData(): Promise<void>;
}

const VaultContext = createContext<VaultContextValue | null>(null);

const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+=*$/;

function parsePinRecord(raw: string | null): PinHashRecord | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      'algorithm' in parsed &&
      parsed.algorithm === 'argon2id' &&
      'salt' in parsed &&
      typeof parsed.salt === 'string' &&
      parsed.salt.length > 0 &&
      STRICT_BASE64_RE.test(parsed.salt) &&
      'hash' in parsed &&
      typeof parsed.hash === 'string' &&
      parsed.hash.length > 0 &&
      STRICT_BASE64_RE.test(parsed.hash)
    ) {
      return parsed as PinHashRecord;
    }
    return null;
  } catch {
    return null;
  }
}

interface PersistedLockoutState {
  failedAttempts: number;
  lockoutUntilMs: number | null;
}

function parseLockoutState(raw: string | null): PersistedLockoutState {
  if (!raw) {
    return { failedAttempts: 0, lockoutUntilMs: null };
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      'failedAttempts' in parsed &&
      typeof parsed.failedAttempts === 'number' &&
      Number.isInteger(parsed.failedAttempts) &&
      parsed.failedAttempts >= 0 &&
      'lockoutUntilMs' in parsed &&
      (parsed.lockoutUntilMs === null ||
        (typeof parsed.lockoutUntilMs === 'number' && Number.isFinite(parsed.lockoutUntilMs)))
    ) {
      return {
        failedAttempts: parsed.failedAttempts,
        lockoutUntilMs: parsed.lockoutUntilMs,
      };
    }
  } catch {
    // Ignore malformed lockout metadata
  }
  return { failedAttempts: 0, lockoutUntilMs: null };
}

function parseAutoLockMinutes(raw: string | null): number {
  if (!raw) {
    return 2;
  }
  const parsed = Number.parseInt(raw, 10);
  if (parsed === 0 || parsed === 1 || parsed === 2 || parsed === 5) {
    return parsed;
  }
  return 2;
}

function computeBackoffMs(failedCount: number): number {
  if (failedCount < 3) {
    return 0;
  }
  if (failedCount === 3) {
    return 2_000;
  }
  if (failedCount === 4) {
    return 5_000;
  }
  return 15_000;
}

export interface VaultProviderProps {
  cryptoWorker?: CryptoWorkerClient;
  children: ReactNode;
}

export function VaultProvider({
  cryptoWorker = DEFAULT_CRYPTO_WORKER,
  children,
}: VaultProviderProps) {
  const platform = usePlatform();
  const { clock } = useClock();

  const vaultService = useMemo(
    () =>
      new VaultService({
        ...platform,
        clock,
      }),
    [platform, clock]
  );

  const [status, setStatus] = useState<VaultStatus>('loading');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [accounts, setAccounts] = useState<readonly AccountRecord[]>([]);
  const [hasPinLock, setHasPinLock] = useState(false);
  const [autoLockMinutes, setAutoLockMinutesState] = useState(2);
  const [biometricsAvailable, setBiometricsAvailable] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockoutUntilMs, setLockoutUntilMs] = useState<number | null>(null);

  const sessionEpochRef = useRef(0);
  const hasPinLockRef = useRef(false);
  const failedAttemptsRef = useRef(0);
  const lockoutUntilMsRef = useRef<number | null>(null);
  const unlockInFlightRef = useRef(false);

  const updateLockoutState = useCallback(
    async (nextFailed: number, nextLockoutUntil: number | null, persist = true) => {
      failedAttemptsRef.current = nextFailed;
      lockoutUntilMsRef.current = nextLockoutUntil;
      setFailedAttempts(nextFailed);
      setLockoutUntilMs(nextLockoutUntil);
      if (!persist) {
        return;
      }
      if (nextFailed === 0 && nextLockoutUntil === null) {
        await platform.secureStorage.deleteSecret(PIN_LOCKOUT_STORAGE_KEY).catch(() => undefined);
      } else {
        await platform.secureStorage
          .setSecret(
            PIN_LOCKOUT_STORAGE_KEY,
            JSON.stringify({ failedAttempts: nextFailed, lockoutUntilMs: nextLockoutUntil })
          )
          .catch(() => undefined);
      }
    },
    [platform]
  );

  const syncAccounts = useCallback(() => {
    setAccounts(vaultService.listAccounts({ sortBy: 'displayName' }));
  }, [vaultService]);

  useEffect(() => {
    return () => {
      vaultService.lock();
    };
  }, [vaultService]);

  useEffect(() => {
    let active = true;
    const epoch = ++sessionEpochRef.current;

    async function bootstrap() {
      try {
        const [pinRaw, autoLockRaw, lockoutRaw, bioAvail] = await Promise.all([
          platform.secureStorage.getSecret(PIN_HASH_STORAGE_KEY),
          platform.secureStorage.getSecret(AUTOLOCK_MINUTES_STORAGE_KEY),
          platform.secureStorage.getSecret(PIN_LOCKOUT_STORAGE_KEY),
          platform.capabilities.hasBiometrics
            ? platform.biometrics.isAvailable().catch(() => false)
            : Promise.resolve(false),
        ]);

        if (!active || epoch !== sessionEpochRef.current) return;

        const pinRecord = parsePinRecord(pinRaw);
        setAutoLockMinutesState(parseAutoLockMinutes(autoLockRaw));
        setBiometricsAvailable(bioAvail);

        // Fail closed if a PIN record exists in storage but is corrupted/tampered.
        if (pinRaw !== null && pinRecord === null) {
          vaultService.lock();
          hasPinLockRef.current = true;
          setHasPinLock(true);
          setAccounts([]);
          setErrorMessage('App Lock security metadata is corrupted. Cannot unlock vault safely.');
          setStatus('error');
          return;
        }

        const pinEnabled = pinRecord !== null;
        hasPinLockRef.current = pinEnabled;
        setHasPinLock(pinEnabled);

        if (pinEnabled) {
          const persistedLockout = parseLockoutState(lockoutRaw);
          failedAttemptsRef.current = persistedLockout.failedAttempts;
          lockoutUntilMsRef.current = persistedLockout.lockoutUntilMs;
          setFailedAttempts(persistedLockout.failedAttempts);
          setLockoutUntilMs(persistedLockout.lockoutUntilMs);

          vaultService.lock();
          setAccounts([]);
          setErrorMessage(null);
          setStatus('locked');
          return;
        }

        await vaultService.initialize();
        if (!active || epoch !== sessionEpochRef.current) {
          vaultService.lock();
          return;
        }
        syncAccounts();
        setErrorMessage(null);
        setStatus('unlocked');
      } catch (err) {
        if (!active || epoch !== sessionEpochRef.current) return;
        vaultService.lock();
        setAccounts([]);
        setErrorMessage(err instanceof Error ? err.message : 'Failed to initialize vault');
        setStatus('error');
      }
    }

    void bootstrap();
    return () => {
      active = false;
    };
  }, [platform, vaultService, syncAccounts]);

  const addAccount = useCallback(
    async (input: CreateAccountInput) => {
      const created = await vaultService.addAccount(input);
      syncAccounts();
      return created;
    },
    [vaultService, syncAccounts]
  );

  const updateAccount = useCallback(
    async (id: string, patch: UpdateAccountInput) => {
      const updated = await vaultService.updateAccount(id, patch);
      syncAccounts();
      return updated;
    },
    [vaultService, syncAccounts]
  );

  const deleteAccount = useCallback(
    async (id: string) => {
      await vaultService.deleteAccount(id);
      syncAccounts();
    },
    [vaultService, syncAccounts]
  );

  const incrementHotpCounter = useCallback(
    async (id: string) => {
      const updated = await vaultService.incrementHotpCounter(id);
      syncAccounts();
      return updated;
    },
    [vaultService, syncAccounts]
  );

  const exportEncrypted = useCallback(
    async (passphrase: string) => {
      if (!vaultService.isUnlocked()) {
        throw new VaultLockedError();
      }
      const activeAccounts = vaultService.listAccounts({ sortBy: 'displayName' });
      return cryptoWorker.exportVaultToEwa(activeAccounts, passphrase, clock.now());
    },
    [vaultService, cryptoWorker, clock]
  );

  const previewImport = useCallback(
    async (ewaBytes: Uint8Array, passphrase: string) => {
      if (!vaultService.isUnlocked()) {
        throw new VaultLockedError();
      }
      const payload = await cryptoWorker.importVaultFromEwa(ewaBytes, passphrase);
      const activeAccounts = vaultService.listAccounts({ sortBy: 'displayName' });
      return analyzeImport(activeAccounts, payload.accounts);
    },
    [vaultService, cryptoWorker]
  );

  const previewDirectImport = useCallback(
    (importedAccounts: readonly ExportedAccountRecord[]) => {
      if (!vaultService.isUnlocked()) {
        throw new VaultLockedError();
      }
      const activeAccounts = vaultService.listAccounts({ sortBy: 'displayName' });
      return analyzeImport(activeAccounts, importedAccounts);
    },
    [vaultService]
  );

  const commitImport = useCallback(
    async (
      analysis: ImportAnalysis,
      resolutions: ReadonlyMap<number, ConflictResolutionAction>
    ) => {
      const summary = await vaultService.commitImport(analysis, resolutions);
      syncAccounts();
      return summary;
    },
    [vaultService, syncAccounts]
  );

  const setPinLock = useCallback(
    async (pin: string) => {
      if (pin.trim().length < 4) {
        throw new Error('PIN must be at least 4 non-whitespace characters.');
      }
      const record = await cryptoWorker.hashPin(pin);
      await platform.secureStorage.setSecret(PIN_HASH_STORAGE_KEY, JSON.stringify(record));
      hasPinLockRef.current = true;
      setHasPinLock(true);
      await updateLockoutState(0, null, true);
    },
    [cryptoWorker, platform, updateLockoutState]
  );

  const removePinLock = useCallback(
    async (currentPin: string) => {
      const raw = await platform.secureStorage.getSecret(PIN_HASH_STORAGE_KEY);
      if (raw === null) {
        hasPinLockRef.current = false;
        setHasPinLock(false);
        return true;
      }
      const record = parsePinRecord(raw);
      if (!record) {
        return false;
      }
      const valid = await cryptoWorker.verifyPin(currentPin, record);
      if (!valid) {
        return false;
      }
      await platform.secureStorage.deleteSecret(PIN_HASH_STORAGE_KEY);
      hasPinLockRef.current = false;
      setHasPinLock(false);
      await updateLockoutState(0, null, true);
      return true;
    },
    [cryptoWorker, platform, updateLockoutState]
  );

  const setAutoLockMinutes = useCallback(
    async (minutes: number) => {
      setAutoLockMinutesState(minutes);
      await platform.secureStorage.setSecret(AUTOLOCK_MINUTES_STORAGE_KEY, String(minutes));
    },
    [platform]
  );

  const lockNow = useCallback(() => {
    if (!hasPinLockRef.current) {
      return;
    }
    sessionEpochRef.current += 1;
    vaultService.lock();
    setAccounts([]);
    setStatus('locked');
    if (platform.capabilities.hasBiometrics) {
      void platform.biometrics
        .isAvailable()
        .then((avail) => setBiometricsAvailable(avail))
        .catch(() => setBiometricsAvailable(false));
    } else {
      setBiometricsAvailable(false);
    }
  }, [vaultService, platform]);

  const unlockWithPin = useCallback(
    async (pin: string) => {
      if (unlockInFlightRef.current) {
        return false;
      }
      const nowMs = clock.now();
      if (lockoutUntilMsRef.current !== null && nowMs < lockoutUntilMsRef.current) {
        return false;
      }

      unlockInFlightRef.current = true;
      const epoch = sessionEpochRef.current;

      try {
        const raw = await platform.secureStorage.getSecret(PIN_HASH_STORAGE_KEY);
        if (epoch !== sessionEpochRef.current) {
          return false;
        }
        const record = parsePinRecord(raw);
        if (!record) {
          if (raw !== null || hasPinLockRef.current) {
            vaultService.lock();
            setAccounts([]);
            setErrorMessage(
              'App Lock security metadata is missing or corrupted. Cannot unlock safely.'
            );
            setStatus('error');
            return false;
          }
          await vaultService.initialize();
          if (epoch !== sessionEpochRef.current) {
            vaultService.lock();
            return false;
          }
          syncAccounts();
          setStatus('unlocked');
          return true;
        }

        const valid = await cryptoWorker.verifyPin(pin, record);
        if (epoch !== sessionEpochRef.current) {
          return false;
        }

        if (!valid) {
          const nextFailed = failedAttemptsRef.current + 1;
          const backoff = computeBackoffMs(nextFailed);
          const nextLockout = backoff > 0 ? clock.now() + backoff : null;
          await updateLockoutState(nextFailed, nextLockout, true);
          return false;
        }

        await updateLockoutState(0, null, true);
        await vaultService.initialize();
        if (epoch !== sessionEpochRef.current) {
          vaultService.lock();
          return false;
        }
        syncAccounts();
        setErrorMessage(null);
        setStatus('unlocked');
        return true;
      } finally {
        unlockInFlightRef.current = false;
      }
    },
    [clock, platform, cryptoWorker, vaultService, syncAccounts, updateLockoutState]
  );

  const unlockWithBiometrics = useCallback(async () => {
    if (unlockInFlightRef.current || !platform.capabilities.hasBiometrics) {
      return false;
    }

    unlockInFlightRef.current = true;
    const epoch = sessionEpochRef.current;

    try {
      const available = await platform.biometrics.isAvailable().catch(() => false);
      setBiometricsAvailable(available);
      if (!available || epoch !== sessionEpochRef.current) {
        return false;
      }

      const ok = await platform.biometrics.authenticate('Unlock Everywhere Auth');
      if (!ok || epoch !== sessionEpochRef.current) {
        return false;
      }

      await updateLockoutState(0, null, true);
      await vaultService.initialize();
      if (epoch !== sessionEpochRef.current) {
        vaultService.lock();
        return false;
      }
      syncAccounts();
      setErrorMessage(null);
      setStatus('unlocked');
      return true;
    } finally {
      unlockInFlightRef.current = false;
    }
  }, [platform, vaultService, syncAccounts, updateLockoutState]);

  const wipeAllData = useCallback(async () => {
    sessionEpochRef.current += 1;
    await vaultService.wipeAllData();
    hasPinLockRef.current = false;
    setHasPinLock(false);
    setAutoLockMinutesState(2);
    await updateLockoutState(0, null, false);
    await vaultService.initialize();
    syncAccounts();
    setErrorMessage(null);
    setStatus('unlocked');
  }, [vaultService, syncAccounts, updateLockoutState]);

  const value = useMemo<VaultContextValue>(
    () => ({
      status,
      errorMessage,
      accounts,
      hasPinLock,
      autoLockMinutes,
      biometricsAvailable,
      failedAttempts,
      lockoutUntilMs,
      addAccount,
      updateAccount,
      deleteAccount,
      incrementHotpCounter,
      exportEncrypted,
      previewImport,
      previewDirectImport,
      commitImport,
      setPinLock,
      removePinLock,
      setAutoLockMinutes,
      unlockWithPin,
      unlockWithBiometrics,
      lockNow,
      wipeAllData,
    }),
    [
      status,
      errorMessage,
      accounts,
      hasPinLock,
      autoLockMinutes,
      biometricsAvailable,
      failedAttempts,
      lockoutUntilMs,
      addAccount,
      updateAccount,
      deleteAccount,
      incrementHotpCounter,
      exportEncrypted,
      previewImport,
      previewDirectImport,
      commitImport,
      setPinLock,
      removePinLock,
      setAutoLockMinutes,
      unlockWithPin,
      unlockWithBiometrics,
      lockNow,
      wipeAllData,
    ]
  );

  return <VaultContext.Provider value={value}>{children}</VaultContext.Provider>;
}

export function useVault(): VaultContextValue {
  const ctx = useContext(VaultContext);
  if (!ctx) {
    throw new Error('useVault must be used within a VaultProvider');
  }
  return ctx;
}
