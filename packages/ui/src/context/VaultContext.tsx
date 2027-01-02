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
  InvalidPassphraseOrCorruptFileError,
  MIN_VAULT_PASSPHRASE_LENGTH,
  SYNC_CONFIG_STORAGE_KEY,
  VEK_STORAGE_KEY,
  VaultLockedError,
  VaultService,
  WRAPPED_VEK_STORAGE_KEY,
  analyzeImport,
  base64ToBytes,
  bytesToBase64,
  exportVaultToEwa,
  hashPin,
  importVaultFromEwa,
  parseWrappedVekEnvelope,
  unwrapVekWithPassphrase,
  verifyPin,
  wrapVekWithPassphrase,
  zeroize,
  type AccountRecord,
  type ConflictResolutionAction,
  type CreateAccountInput,
  type ExportedAccountRecord,
  type ImportAnalysis,
  type ImportSummary,
  type PinHashRecord,
  type UpdateAccountInput,
  type VaultExportPayloadV1,
  type WrappedVekEnvelopeV1,
} from '@everywhere-auth/core';
import { useClock } from './ClockContext.js';
import { usePlatform } from './PlatformContext.js';

export const PIN_HASH_STORAGE_KEY = 'ewa_pin_hash_v1';
export const PIN_LOCKOUT_STORAGE_KEY = 'ewa_pin_lockout_v1';
export const AUTOLOCK_MINUTES_STORAGE_KEY = 'ewa_autolock_minutes_v1';
export const SESSION_VEK_STORAGE_KEY = 'ewa_session_vek_v1';
export const SECURITY_BANNER_DISMISSED_KEY = 'ewa_security_banner_dismissed_v1';
export const AUTOFILL_BANNER_DISMISSED_KEY = 'ewa_autofill_banner_dismissed_v1';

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
  wrapVek?(vek: Uint8Array, passphrase: string): Promise<WrappedVekEnvelopeV1>;
  unwrapVek?(envelope: WrappedVekEnvelopeV1, passphrase: string): Promise<Uint8Array>;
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
  wrapVek(vek, passphrase) {
    return wrapVekWithPassphrase(vek, passphrase);
  },
  unwrapVek(envelope, passphrase) {
    return unwrapVekWithPassphrase(envelope, passphrase);
  },
};

export interface VaultContextValue {
  status: VaultStatus;
  errorMessage: string | null;
  accounts: readonly AccountRecord[];
  vaultService: VaultService;
  hasPinLock: boolean;
  isPassphraseProtected: boolean;
  autoLockMinutes: number;
  biometricsAvailable: boolean;
  failedAttempts: number;
  lockoutUntilMs: number | null;
  wipeGeneration: number;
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
  onVaultMutated(listener: (recordIds: string[]) => void): () => void;
  applySyncedRecords(records: readonly AccountRecord[]): Promise<void>;
  refreshAccounts(): void;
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
  if (parsed === 0 || parsed === 1 || parsed === 2 || parsed === 5 || parsed === 15) {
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
  const [isPassphraseProtected, setIsPassphraseProtected] = useState(false);
  const [autoLockMinutes, setAutoLockMinutesState] = useState(2);
  const [biometricsAvailable, setBiometricsAvailable] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockoutUntilMs, setLockoutUntilMs] = useState<number | null>(null);
  const [wipeGeneration, setWipeGeneration] = useState(0);

  const supportsPassphraseVekWrap = platform.capabilities.supportsPassphraseVekWrap === true;

  const statusRef = useRef<VaultStatus>('loading');
  const sessionEpochRef = useRef(0);
  const hasPinLockRef = useRef(false);
  const failedAttemptsRef = useRef(0);
  const lockoutUntilMsRef = useRef<number | null>(null);
  const unlockInFlightRef = useRef(false);
  const pinMutationInFlightRef = useRef(false);
  const mutationListenersRef = useRef(new Set<(recordIds: string[]) => void>());

  const notifyVaultMutated = useCallback((recordIds: string[]) => {
    if (recordIds.length === 0) return;
    for (const listener of mutationListenersRef.current) {
      listener(recordIds);
    }
  }, []);

  const onVaultMutated = useCallback((listener: (recordIds: string[]) => void) => {
    mutationListenersRef.current.add(listener);
    return () => {
      mutationListenersRef.current.delete(listener);
    };
  }, []);

  const updateStatus = useCallback((next: VaultStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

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

  const refreshAccounts = useCallback(() => {
    if (vaultService.isUnlocked()) {
      syncAccounts();
    }
  }, [vaultService, syncAccounts]);

  const applySyncedRecords = useCallback(
    async (records: readonly AccountRecord[]) => {
      await vaultService.applySyncedRecords(records.slice());
      syncAccounts();
    },
    [vaultService, syncAccounts]
  );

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
        const [autoLockRaw, lockoutRaw, bioAvail] = await Promise.all([
          platform.secureStorage.getSecret(AUTOLOCK_MINUTES_STORAGE_KEY),
          platform.secureStorage.getSecret(PIN_LOCKOUT_STORAGE_KEY),
          platform.capabilities.hasBiometrics
            ? platform.biometrics.isAvailable().catch(() => false)
            : Promise.resolve(false),
        ]);

        if (!active || epoch !== sessionEpochRef.current) return;

        const parsedAutoLock = parseAutoLockMinutes(autoLockRaw);
        setAutoLockMinutesState(parsedAutoLock);
        setBiometricsAvailable(bioAvail);

        if (supportsPassphraseVekWrap) {
          const wrappedRaw = await platform.secureStorage.getSecret(WRAPPED_VEK_STORAGE_KEY);
          if (!active || epoch !== sessionEpochRef.current) return;

          if (wrappedRaw !== null) {
            const envelope = parseWrappedVekEnvelope(wrappedRaw);
            if (!envelope) {
              await platform.sessionStorage?.clearSession().catch(() => undefined);
              if (!active || epoch !== sessionEpochRef.current) return;
              vaultService.lock();
              hasPinLockRef.current = true;
              setHasPinLock(true);
              setIsPassphraseProtected(true);
              setAccounts([]);
              setErrorMessage(
                'Vault passphrase metadata is corrupted. Cannot unlock vault safely.'
              );
              updateStatus('error');
              return;
            }

            // Crash-recovery cleanup: delete any lingering raw VEK key
            await platform.secureStorage.deleteSecret(VEK_STORAGE_KEY).catch(() => undefined);
            if (!active || epoch !== sessionEpochRef.current) return;

            hasPinLockRef.current = true;
            setHasPinLock(true);
            setIsPassphraseProtected(true);

            const sessionVekB64 = await platform.sessionStorage
              ?.getSessionSecret(SESSION_VEK_STORAGE_KEY)
              .catch(() => null);
            if (!active || epoch !== sessionEpochRef.current) return;

            if (typeof sessionVekB64 === 'string') {
              let vek: Uint8Array | null = null;
              try {
                vek = base64ToBytes(sessionVekB64);
                await vaultService.initializeWithVek(vek);
                if (!active || epoch !== sessionEpochRef.current) {
                  vaultService.lock();
                  return;
                }
                platform.sessionStorage?.notifyActivity?.(parsedAutoLock);
                syncAccounts();
                setErrorMessage(null);
                updateStatus('unlocked');
                return;
              } catch {
                await platform.sessionStorage?.clearSession().catch(() => undefined);
                if (!active || epoch !== sessionEpochRef.current) return;
              } finally {
                if (vek) {
                  zeroize(vek);
                }
              }
            }

            const persistedLockout = parseLockoutState(lockoutRaw);
            const clampedLockout =
              persistedLockout.lockoutUntilMs !== null
                ? Math.min(persistedLockout.lockoutUntilMs, clock.now() + 15_000)
                : null;
            failedAttemptsRef.current = persistedLockout.failedAttempts;
            lockoutUntilMsRef.current = clampedLockout;
            setFailedAttempts(persistedLockout.failedAttempts);
            setLockoutUntilMs(clampedLockout);

            vaultService.lock();
            setAccounts([]);
            setErrorMessage(null);
            updateStatus('locked');
            return;
          }

          hasPinLockRef.current = false;
          setHasPinLock(false);
          setIsPassphraseProtected(false);
          await vaultService.initialize();
          if (!active || epoch !== sessionEpochRef.current) {
            vaultService.lock();
            return;
          }
          syncAccounts();
          setErrorMessage(null);
          updateStatus('unlocked');
          return;
        }

        const pinRaw = await platform.secureStorage.getSecret(PIN_HASH_STORAGE_KEY);
        if (!active || epoch !== sessionEpochRef.current) return;

        const pinRecord = parsePinRecord(pinRaw);

        // Fail closed if a PIN record exists in storage but is corrupted/tampered.
        if (pinRaw !== null && pinRecord === null) {
          vaultService.lock();
          hasPinLockRef.current = true;
          setHasPinLock(true);
          setAccounts([]);
          setErrorMessage('App Lock security metadata is corrupted. Cannot unlock vault safely.');
          updateStatus('error');
          return;
        }

        const pinEnabled = pinRecord !== null;
        hasPinLockRef.current = pinEnabled;
        setHasPinLock(pinEnabled);
        setIsPassphraseProtected(false);

        if (pinEnabled) {
          const persistedLockout = parseLockoutState(lockoutRaw);
          const clampedLockout =
            persistedLockout.lockoutUntilMs !== null
              ? Math.min(persistedLockout.lockoutUntilMs, clock.now() + 15_000)
              : null;
          failedAttemptsRef.current = persistedLockout.failedAttempts;
          lockoutUntilMsRef.current = clampedLockout;
          setFailedAttempts(persistedLockout.failedAttempts);
          setLockoutUntilMs(clampedLockout);

          vaultService.lock();
          setAccounts([]);
          setErrorMessage(null);
          updateStatus('locked');
          return;
        }

        await vaultService.initialize();
        if (!active || epoch !== sessionEpochRef.current) {
          vaultService.lock();
          return;
        }
        syncAccounts();
        setErrorMessage(null);
        updateStatus('unlocked');
      } catch (err) {
        if (!active || epoch !== sessionEpochRef.current) return;
        vaultService.lock();
        setAccounts([]);
        setErrorMessage(err instanceof Error ? err.message : 'Failed to initialize vault');
        updateStatus('error');
      }
    }

    void bootstrap();
    return () => {
      active = false;
    };
  }, [platform, vaultService, syncAccounts, supportsPassphraseVekWrap, clock, updateStatus]);

  const addAccount = useCallback(
    async (input: CreateAccountInput) => {
      const created = await vaultService.addAccount(input);
      syncAccounts();
      notifyVaultMutated([created.id]);
      return created;
    },
    [vaultService, syncAccounts, notifyVaultMutated]
  );

  const updateAccount = useCallback(
    async (id: string, patch: UpdateAccountInput) => {
      const updated = await vaultService.updateAccount(id, patch);
      syncAccounts();
      notifyVaultMutated([updated.id]);
      return updated;
    },
    [vaultService, syncAccounts, notifyVaultMutated]
  );

  const deleteAccount = useCallback(
    async (id: string) => {
      await vaultService.deleteAccount(id);
      syncAccounts();
      notifyVaultMutated([id]);
    },
    [vaultService, syncAccounts, notifyVaultMutated]
  );

  const incrementHotpCounter = useCallback(
    async (id: string) => {
      const updated = await vaultService.incrementHotpCounter(id);
      syncAccounts();
      notifyVaultMutated([updated.id]);
      return updated;
    },
    [vaultService, syncAccounts, notifyVaultMutated]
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
      const before = new Map(
        vaultService.getAllRecordsIncludingTombstones().map((r) => [r.id, r.revision])
      );
      const summary = await vaultService.commitImport(analysis, resolutions);
      const after = vaultService.getAllRecordsIncludingTombstones();
      const changedIds: string[] = [];
      for (const rec of after) {
        if (before.get(rec.id) !== rec.revision) {
          changedIds.push(rec.id);
        }
      }
      syncAccounts();
      notifyVaultMutated(changedIds);
      return summary;
    },
    [vaultService, syncAccounts, notifyVaultMutated]
  );

  const setPinLock = useCallback(
    async (pin: string) => {
      if (pinMutationInFlightRef.current) {
        throw new Error('Another security update is already in progress.');
      }
      if (!vaultService.isUnlocked()) {
        throw new VaultLockedError();
      }
      const epoch = sessionEpochRef.current;
      pinMutationInFlightRef.current = true;
      try {
        if (supportsPassphraseVekWrap) {
          if (pin.trim().length < MIN_VAULT_PASSPHRASE_LENGTH) {
            throw new Error(
              `Passphrase must be at least ${MIN_VAULT_PASSPHRASE_LENGTH} non-whitespace characters.`
            );
          }
          const wrapFn = cryptoWorker.wrapVek ?? wrapVekWithPassphrase;
          const vekCopy = vaultService.exportVekCopy();
          try {
            const envelope = await wrapFn(vekCopy, pin);
            if (epoch !== sessionEpochRef.current || !vaultService.isUnlocked()) {
              throw new VaultLockedError();
            }
            // Crash-safe order: write wrapped VEK & session VEK BEFORE deleting raw VEK
            await platform.secureStorage.setSecret(
              WRAPPED_VEK_STORAGE_KEY,
              JSON.stringify(envelope)
            );
            try {
              if (epoch !== sessionEpochRef.current || !vaultService.isUnlocked()) {
                throw new VaultLockedError();
              }
              await platform.sessionStorage?.setSessionSecret(
                SESSION_VEK_STORAGE_KEY,
                bytesToBase64(vekCopy)
              );
              if (epoch !== sessionEpochRef.current || !vaultService.isUnlocked()) {
                await platform.sessionStorage?.clearSession().catch(() => undefined);
                throw new VaultLockedError();
              }
            } catch (err) {
              // Raw VEK is still intact; roll back partial wrapped VEK so disk & UI stay consistent
              await platform.secureStorage
                .deleteSecret(WRAPPED_VEK_STORAGE_KEY)
                .catch(() => undefined);
              throw err;
            }
            await platform.secureStorage.deleteSecret(VEK_STORAGE_KEY);
            await platform.secureStorage.deleteSecret(PIN_HASH_STORAGE_KEY).catch(() => undefined);
            hasPinLockRef.current = true;
            setHasPinLock(true);
            setIsPassphraseProtected(true);
            await updateLockoutState(0, null, true);
            platform.sessionStorage?.notifyActivity?.(autoLockMinutes);
          } finally {
            zeroize(vekCopy);
          }
          return;
        }

        if (pin.trim().length < 4) {
          throw new Error('PIN must be at least 4 non-whitespace characters.');
        }
        const record = await cryptoWorker.hashPin(pin);
        if (epoch !== sessionEpochRef.current || !vaultService.isUnlocked()) {
          throw new VaultLockedError();
        }
        await platform.secureStorage.setSecret(PIN_HASH_STORAGE_KEY, JSON.stringify(record));
        hasPinLockRef.current = true;
        setHasPinLock(true);
        await updateLockoutState(0, null, true);
      } finally {
        pinMutationInFlightRef.current = false;
      }
    },
    [
      supportsPassphraseVekWrap,
      cryptoWorker,
      vaultService,
      platform,
      updateLockoutState,
      autoLockMinutes,
    ]
  );

  const removePinLock = useCallback(
    async (currentPin: string) => {
      if (pinMutationInFlightRef.current || !vaultService.isUnlocked()) {
        return false;
      }
      const nowMs = clock.now();
      if (lockoutUntilMsRef.current !== null && nowMs < lockoutUntilMsRef.current) {
        return false;
      }
      const epoch = sessionEpochRef.current;
      pinMutationInFlightRef.current = true;
      try {
        if (supportsPassphraseVekWrap) {
          const raw = await platform.secureStorage.getSecret(WRAPPED_VEK_STORAGE_KEY);
          if (epoch !== sessionEpochRef.current || !vaultService.isUnlocked()) {
            return false;
          }
          if (raw === null) {
            hasPinLockRef.current = false;
            setHasPinLock(false);
            setIsPassphraseProtected(false);
            return true;
          }
          const envelope = parseWrappedVekEnvelope(raw);
          if (!envelope) {
            return false;
          }
          const unwrapFn = cryptoWorker.unwrapVek ?? unwrapVekWithPassphrase;
          let vek: Uint8Array;
          try {
            vek = await unwrapFn(envelope, currentPin);
          } catch (err) {
            if (epoch !== sessionEpochRef.current) {
              return false;
            }
            if (err instanceof InvalidPassphraseOrCorruptFileError) {
              const nextFailed = failedAttemptsRef.current + 1;
              const backoff = computeBackoffMs(nextFailed);
              const nextLockout = backoff > 0 ? clock.now() + backoff : null;
              await updateLockoutState(nextFailed, nextLockout, true);
              return false;
            }
            throw err;
          }
          try {
            if (epoch !== sessionEpochRef.current || !vaultService.isUnlocked()) {
              return false;
            }
            // Crash-safe order: write raw VEK BEFORE deleting wrapped VEK
            await platform.secureStorage.setSecret(VEK_STORAGE_KEY, bytesToBase64(vek));
            await platform.secureStorage.deleteSecret(WRAPPED_VEK_STORAGE_KEY);
            hasPinLockRef.current = false;
            setHasPinLock(false);
            setIsPassphraseProtected(false);
            await platform.sessionStorage?.clearSession();
            await updateLockoutState(0, null, true);
            return true;
          } finally {
            zeroize(vek);
          }
        }

        const raw = await platform.secureStorage.getSecret(PIN_HASH_STORAGE_KEY);
        if (epoch !== sessionEpochRef.current || !vaultService.isUnlocked()) {
          return false;
        }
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
        if (epoch !== sessionEpochRef.current || !vaultService.isUnlocked()) {
          return false;
        }
        if (!valid) {
          const nextFailed = failedAttemptsRef.current + 1;
          const backoff = computeBackoffMs(nextFailed);
          const nextLockout = backoff > 0 ? clock.now() + backoff : null;
          await updateLockoutState(nextFailed, nextLockout, true);
          return false;
        }
        await platform.secureStorage.deleteSecret(PIN_HASH_STORAGE_KEY);
        hasPinLockRef.current = false;
        setHasPinLock(false);
        await updateLockoutState(0, null, true);
        return true;
      } finally {
        pinMutationInFlightRef.current = false;
      }
    },
    [supportsPassphraseVekWrap, cryptoWorker, platform, updateLockoutState, vaultService, clock]
  );

  const setAutoLockMinutes = useCallback(
    async (minutes: number) => {
      setAutoLockMinutesState(minutes);
      await platform.secureStorage.setSecret(AUTOLOCK_MINUTES_STORAGE_KEY, String(minutes));
      platform.sessionStorage?.notifyActivity?.(minutes);
    },
    [platform]
  );

  const lockNow = useCallback(() => {
    if (!hasPinLockRef.current || statusRef.current === 'locked') {
      return;
    }
    sessionEpochRef.current += 1;
    vaultService.lock();
    setAccounts([]);
    updateStatus('locked');
    void platform.sessionStorage?.clearSession().catch(() => undefined);
    if (platform.capabilities.hasBiometrics) {
      void platform.biometrics
        .isAvailable()
        .then((avail) => setBiometricsAvailable(avail))
        .catch(() => setBiometricsAvailable(false));
    } else {
      setBiometricsAvailable(false);
    }
  }, [vaultService, platform, updateStatus]);

  useEffect(() => {
    const onSessionCleared = platform.sessionStorage?.onSessionCleared;
    if (!onSessionCleared) {
      return;
    }
    return onSessionCleared(() => {
      if (hasPinLockRef.current && statusRef.current === 'unlocked') {
        lockNow();
      }
    });
  }, [platform, lockNow]);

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
        if (supportsPassphraseVekWrap) {
          const raw = await platform.secureStorage.getSecret(WRAPPED_VEK_STORAGE_KEY);
          if (epoch !== sessionEpochRef.current) {
            return false;
          }
          const envelope = raw !== null ? parseWrappedVekEnvelope(raw) : null;
          if (!envelope) {
            vaultService.lock();
            setAccounts([]);
            setErrorMessage(
              'Vault passphrase metadata is missing or corrupted. Cannot unlock safely.'
            );
            updateStatus('error');
            return false;
          }

          const unwrapFn = cryptoWorker.unwrapVek ?? unwrapVekWithPassphrase;
          let vek: Uint8Array;
          try {
            vek = await unwrapFn(envelope, pin);
          } catch (err) {
            if (epoch !== sessionEpochRef.current) {
              return false;
            }
            if (err instanceof InvalidPassphraseOrCorruptFileError) {
              const nextFailed = failedAttemptsRef.current + 1;
              const backoff = computeBackoffMs(nextFailed);
              const nextLockout = backoff > 0 ? clock.now() + backoff : null;
              await updateLockoutState(nextFailed, nextLockout, true);
              return false;
            }
            throw err;
          }

          try {
            if (epoch !== sessionEpochRef.current) {
              return false;
            }
            await vaultService.initializeWithVek(vek);
            if (epoch !== sessionEpochRef.current) {
              vaultService.lock();
              return false;
            }
            await platform.sessionStorage?.setSessionSecret(
              SESSION_VEK_STORAGE_KEY,
              bytesToBase64(vek)
            );
            if (epoch !== sessionEpochRef.current) {
              vaultService.lock();
              await platform.sessionStorage?.clearSession().catch(() => undefined);
              return false;
            }
            await updateLockoutState(0, null, true);
            platform.sessionStorage?.notifyActivity?.(autoLockMinutes);
            syncAccounts();
            setErrorMessage(null);
            updateStatus('unlocked');
            return true;
          } finally {
            zeroize(vek);
          }
        }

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
            updateStatus('error');
            return false;
          }
          await vaultService.initialize();
          if (epoch !== sessionEpochRef.current) {
            vaultService.lock();
            return false;
          }
          syncAccounts();
          updateStatus('unlocked');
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
        updateStatus('unlocked');
        return true;
      } finally {
        unlockInFlightRef.current = false;
      }
    },
    [
      clock,
      platform,
      cryptoWorker,
      vaultService,
      syncAccounts,
      updateLockoutState,
      supportsPassphraseVekWrap,
      autoLockMinutes,
      updateStatus,
    ]
  );

  const unlockWithBiometrics = useCallback(async () => {
    if (
      unlockInFlightRef.current ||
      !platform.capabilities.hasBiometrics ||
      supportsPassphraseVekWrap
    ) {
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
      updateStatus('unlocked');
      return true;
    } finally {
      unlockInFlightRef.current = false;
    }
  }, [
    platform,
    vaultService,
    syncAccounts,
    updateLockoutState,
    supportsPassphraseVekWrap,
    updateStatus,
  ]);

  const wipeAllData = useCallback(async () => {
    sessionEpochRef.current += 1;
    setAccounts([]);
    let syncServerUrlToRevoke: string | null = null;
    try {
      const rawSyncConfig = await platform.secureStorage.getSecret(SYNC_CONFIG_STORAGE_KEY);
      if (rawSyncConfig) {
        const parsed = JSON.parse(rawSyncConfig) as { serverUrl?: unknown };
        if (typeof parsed.serverUrl === 'string' && parsed.serverUrl.length > 0) {
          syncServerUrlToRevoke = parsed.serverUrl;
        }
      }
    } catch {
      // Ignore malformed sync config during wipe
    }
    await platform.sessionStorage?.clearSession().catch(() => undefined);
    await vaultService.wipeAllData();
    if (syncServerUrlToRevoke) {
      await platform.syncTransport
        ?.revokePermission?.(syncServerUrlToRevoke)
        .catch(() => undefined);
    }
    hasPinLockRef.current = false;
    setHasPinLock(false);
    setIsPassphraseProtected(false);
    setAutoLockMinutesState(2);
    await updateLockoutState(0, null, false);
    await vaultService.initialize();
    syncAccounts();
    setErrorMessage(null);
    setWipeGeneration((v) => v + 1);
    updateStatus('unlocked');
  }, [platform, vaultService, syncAccounts, updateLockoutState, updateStatus]);

  const value = useMemo<VaultContextValue>(
    () => ({
      status,
      errorMessage,
      accounts,
      vaultService,
      hasPinLock,
      isPassphraseProtected,
      autoLockMinutes,
      biometricsAvailable,
      failedAttempts,
      lockoutUntilMs,
      wipeGeneration,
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
      onVaultMutated,
      applySyncedRecords,
      refreshAccounts,
    }),
    [
      status,
      errorMessage,
      accounts,
      vaultService,
      hasPinLock,
      isPassphraseProtected,
      autoLockMinutes,
      biometricsAvailable,
      failedAttempts,
      lockoutUntilMs,
      wipeGeneration,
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
      onVaultMutated,
      applySyncedRecords,
      refreshAccounts,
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
