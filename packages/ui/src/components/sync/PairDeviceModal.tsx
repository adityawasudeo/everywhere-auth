import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  SYNC_PAIRING_TTL_MS,
  SyncAuthError,
  SyncPairingError,
  decodePairingUri,
  type HostingPairingSession,
  type JoinerPairingSession,
} from '@everywhere-auth/core';
import { useClock } from '../../context/ClockContext.js';
import { usePlatform } from '../../context/PlatformContext.js';
import { useSync } from '../../context/SyncContext.js';
import { CheckIcon, CloseIcon, CopyIcon, ImageIcon, QrCodeIcon, RefreshIcon } from '../Icons.js';
import { Modal } from '../Modal.js';
import { QrCodeSvg } from '../QrCodeSvg.js';

export interface PairDeviceModalProps {
  isOpen: boolean;
  initialMode: 'host' | 'join';
  onClose: () => void;
  onPaired?: (message: string) => void;
}

const PAIRING_POLL_INTERVAL_MS = 1_500;

function formatSasCode(code: string): string {
  const digits = code.trim();
  if (digits.length === 6) {
    return `${digits.slice(0, 3)} ${digits.slice(3)}`;
  }
  return digits;
}

function defaultDeviceLabelForPlatform(platformKind: string): string {
  switch (platformKind) {
    case 'ios':
      return 'iPhone';
    case 'android':
      return 'Android Device';
    case 'macos':
      return 'Mac';
    case 'windows':
      return 'Windows PC';
    case 'linux':
      return 'Linux Desktop';
    case 'chrome-extension':
      return 'Chrome Extension';
    default:
      return 'Web Browser';
  }
}

export function PairDeviceModal({ isOpen, initialMode, onClose, onPaired }: PairDeviceModalProps) {
  const platform = usePlatform();
  const { clock, clockVersion } = useClock();
  const {
    startHostingPairing,
    pollPairingJoin,
    approvePairing,
    rejectPairing,
    cancelPairing,
    joinPairing,
    pollPairingBlob,
    restoreFromRecoveryKey,
  } = useSync();

  const [joinTab, setJoinTab] = useState<'pair' | 'recovery'>('pair');

  // Host state
  const [hostSession, setHostSession] = useState<HostingPairingSession | null>(null);
  const [hostExpiresAtMs, setHostExpiresAtMs] = useState<number | null>(null);
  const [hostRemainingSec, setHostRemainingSec] = useState<number>(60);
  const [hostLoading, setHostLoading] = useState(false);
  const [hostApproving, setHostApproving] = useState(false);
  const [hostRejecting, setHostRejecting] = useState(false);
  const [hostError, setHostError] = useState<string | null>(null);
  const [copiedUri, setCopiedUri] = useState(false);
  const [pendingJoin, setPendingJoin] = useState<{
    deviceLabel: string;
    sasCode: string;
    pk2Raw: Uint8Array;
  } | null>(null);

  // Join state
  const [pairingUriInput, setPairingUriInput] = useState('');
  const [deviceLabel, setDeviceLabel] = useState(() =>
    defaultDeviceLabelForPlatform(platform.capabilities.platform)
  );
  const [joinSession, setJoinSession] = useState<JoinerPairingSession | null>(null);
  const [joinLoading, setJoinLoading] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  // Recovery key restore state
  const [recoveryKeyInput, setRecoveryKeyInput] = useState('');
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const [recoveryError, setRecoveryError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const sessionEpochRef = useRef(0);
  const activeHostSessionRef = useRef<HostingPairingSession | null>(null);
  const expiredPairIdRef = useRef<string | null>(null);
  const pairTabRef = useRef<HTMLButtonElement>(null);
  const recoveryTabRef = useRef<HTMLButtonElement>(null);

  const parsedJoinServerUrl = useMemo(() => {
    const trimmed = pairingUriInput.trim();
    if (!trimmed) return null;
    try {
      return decodePairingUri(trimmed).serverUrl;
    } catch {
      return null;
    }
  }, [pairingUriInput]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Keep latest callbacks in refs so parent re-renders (e.g. SyncContext state updates
  // mid-pairing) never restart the Host/Joiner polling effects and double-consume a slot.
  const pollPairingJoinRef = useRef(pollPairingJoin);
  pollPairingJoinRef.current = pollPairingJoin;
  const pollPairingBlobRef = useRef(pollPairingBlob);
  pollPairingBlobRef.current = pollPairingBlob;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onPairedRef = useRef(onPaired);
  onPairedRef.current = onPaired;

  const clearSensitiveState = useCallback(() => {
    sessionEpochRef.current += 1;
    const prevHost = activeHostSessionRef.current;
    activeHostSessionRef.current = null;
    if (prevHost) {
      void cancelPairing(prevHost).catch(() => undefined);
    }
    setHostSession(null);
    setHostExpiresAtMs(null);
    setHostRemainingSec(60);
    setHostLoading(false);
    setHostApproving(false);
    setHostRejecting(false);
    setHostError(null);
    expiredPairIdRef.current = null;
    setCopiedUri(false);
    setPendingJoin(null);
    setPairingUriInput('');
    setJoinSession(null);
    setJoinLoading(false);
    setJoinError(null);
    setRecoveryKeyInput('');
    setRecoveryLoading(false);
    setRecoveryError(null);
    setJoinTab('pair');
  }, [cancelPairing]);

  const clearSensitiveStateRef = useRef(clearSensitiveState);
  clearSensitiveStateRef.current = clearSensitiveState;

  const handleClose = useCallback(() => {
    clearSensitiveState();
    onClose();
  }, [clearSensitiveState, onClose]);

  const createHostSlot = useCallback(async () => {
    const epoch = ++sessionEpochRef.current;
    const prevHost = activeHostSessionRef.current;
    activeHostSessionRef.current = null;
    if (prevHost) {
      void cancelPairing(prevHost).catch(() => undefined);
    }
    setHostLoading(true);
    setHostRejecting(false);
    setHostError(null);
    setPendingJoin(null);
    setCopiedUri(false);
    try {
      const next = await startHostingPairing();
      if (!mountedRef.current || epoch !== sessionEpochRef.current) {
        void cancelPairing(next).catch(() => undefined);
        return;
      }
      activeHostSessionRef.current = next;
      expiredPairIdRef.current = null;
      const ttlExpiry = clock.now() + SYNC_PAIRING_TTL_MS;
      const parsedExpiry = Date.parse(next.expiresAt);
      const effectiveExpiry = Number.isFinite(parsedExpiry)
        ? Math.min(ttlExpiry, parsedExpiry)
        : ttlExpiry;
      setHostSession(next);
      setHostExpiresAtMs(effectiveExpiry);
      setHostRemainingSec(Math.max(0, Math.ceil((effectiveExpiry - clock.now()) / 1000)));
    } catch (err) {
      if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
      setHostError(err instanceof Error ? err.message : 'Failed to start pairing session');
    } finally {
      if (mountedRef.current && epoch === sessionEpochRef.current) {
        setHostLoading(false);
      }
    }
  }, [startHostingPairing, cancelPairing, clock]);

  // Initialize / cleanup on open/close
  useEffect(() => {
    if (!isOpen) {
      clearSensitiveState();
      return;
    }
    if (initialMode === 'host') {
      void createHostSlot();
    } else {
      setDeviceLabel(defaultDeviceLabelForPlatform(platform.capabilities.platform));
    }
    return () => {
      const prevHost = activeHostSessionRef.current;
      activeHostSessionRef.current = null;
      sessionEpochRef.current += 1;
      if (prevHost) {
        void cancelPairing(prevHost).catch(() => undefined);
      }
    };
  }, [isOpen, initialMode, createHostSlot, clearSensitiveState, cancelPairing, platform]);

  // Host 60s auto-regeneration countdown (reacts to both interval & ControllableTestClock jumps)
  useEffect(() => {
    if (!isOpen || initialMode !== 'host' || !hostSession || hostExpiresAtMs === null) {
      return;
    }
    if (pendingJoin) {
      return;
    }

    const checkExpiry = () => {
      const remainingMs = hostExpiresAtMs - clock.now();
      const remainingSec = Math.max(0, Math.ceil(remainingMs / 1000));
      setHostRemainingSec(remainingSec);
      if (remainingMs <= 0 && expiredPairIdRef.current !== hostSession.pairId) {
        expiredPairIdRef.current = hostSession.pairId;
        void createHostSlot();
      }
    };

    checkExpiry();
    const interval = setInterval(checkExpiry, 1_000);
    return () => {
      clearInterval(interval);
    };
  }, [
    isOpen,
    initialMode,
    hostSession,
    hostExpiresAtMs,
    pendingJoin,
    clock,
    clockVersion,
    createHostSlot,
  ]);

  // Host polling for Device 2 join
  useEffect(() => {
    if (!isOpen || initialMode !== 'host' || !hostSession || pendingJoin) {
      return;
    }
    const epoch = sessionEpochRef.current;
    let active = true;
    let inFlight = false;

    const poll = async () => {
      if (!active || inFlight || !mountedRef.current || epoch !== sessionEpochRef.current) return;
      inFlight = true;
      try {
        const info = await pollPairingJoinRef.current(hostSession);
        if (!active || !mountedRef.current || epoch !== sessionEpochRef.current) return;
        if (info.status === 'joined' && info.sasCode && info.pk2Raw) {
          setPendingJoin({
            deviceLabel: info.deviceLabel ?? 'New Device',
            sasCode: info.sasCode,
            pk2Raw: info.pk2Raw,
          });
        }
      } catch (err) {
        if (!active || !mountedRef.current || epoch !== sessionEpochRef.current) return;
        setHostError(err instanceof Error ? err.message : 'Unable to check pairing status');
        if (err instanceof SyncPairingError || err instanceof SyncAuthError) {
          active = false;
          clearInterval(timer);
        }
      } finally {
        inFlight = false;
      }
    };

    const timer = setInterval(() => {
      void poll();
    }, PAIRING_POLL_INTERVAL_MS);
    void poll();

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [isOpen, initialMode, hostSession, pendingJoin]);

  // Joiner polling for Host approval blob
  useEffect(() => {
    if (!isOpen || initialMode !== 'join' || !joinSession) {
      return;
    }
    const epoch = sessionEpochRef.current;
    let active = true;
    let inFlight = false;

    const poll = async () => {
      if (!active || inFlight || !mountedRef.current || epoch !== sessionEpochRef.current) return;
      inFlight = true;
      try {
        const res = await pollPairingBlobRef.current(joinSession);
        if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
        if (res.status === 'completed') {
          active = false;
          clearInterval(timer);
          clearSensitiveStateRef.current();
          onCloseRef.current();
          onPairedRef.current?.('Vault synced!');
        }
      } catch (err) {
        if (!active || !mountedRef.current || epoch !== sessionEpochRef.current) return;
        setJoinError(err instanceof Error ? err.message : 'Pairing approval failed');
        if (err instanceof SyncPairingError || err instanceof SyncAuthError) {
          active = false;
          clearInterval(timer);
        }
      } finally {
        inFlight = false;
      }
    };

    const timer = setInterval(() => {
      void poll();
    }, PAIRING_POLL_INTERVAL_MS);
    void poll();

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [isOpen, initialMode, joinSession]);

  const handleCopyUri = async () => {
    if (!hostSession) return;
    try {
      await platform.clipboard.copySensitive(hostSession.pairingUri, 30_000);
      setCopiedUri(true);
    } catch {
      setCopiedUri(false);
    }
  };

  const handleApprove = async () => {
    if (!hostSession || !pendingJoin || hostApproving) return;
    setHostApproving(true);
    setHostError(null);
    const epoch = sessionEpochRef.current;
    try {
      await approvePairing(hostSession, pendingJoin.pk2Raw);
      if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
      // Clear active ref without sending cancelPairing (slot is completed!)
      activeHostSessionRef.current = null;
      clearSensitiveState();
      onClose();
      onPaired?.('Device paired!');
    } catch (err) {
      if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
      setHostError(err instanceof Error ? err.message : 'Failed to approve pairing');
      setHostApproving(false);
    }
  };

  const handleReject = async () => {
    if (!hostSession || hostApproving || hostRejecting) return;
    const prev = hostSession;
    const epoch = ++sessionEpochRef.current;
    activeHostSessionRef.current = null;
    setHostRejecting(true);
    setHostSession(null);
    setHostExpiresAtMs(null);
    setPendingJoin(null);
    setHostLoading(true);
    try {
      await rejectPairing(prev);
    } catch {
      // Ignore cleanup errors and issue a fresh QR slot
    }
    if (mountedRef.current && epoch === sessionEpochRef.current) {
      setHostRejecting(false);
      void createHostSlot();
    }
  };

  const submitJoinUri = async (rawUri: string) => {
    const trimmed = rawUri.trim();
    if (!trimmed) {
      setJoinError('Paste or scan a pairing code starting with ewapair1:');
      return;
    }
    const epoch = ++sessionEpochRef.current;
    setJoinLoading(true);
    setJoinError(null);
    try {
      const session = await joinPairing(trimmed, deviceLabel.trim() || 'New Device');
      if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
      setPairingUriInput('');
      setJoinSession(session);
    } catch (err) {
      if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
      setJoinError(err instanceof Error ? err.message : 'Invalid pairing code');
    } finally {
      if (mountedRef.current && epoch === sessionEpochRef.current) {
        setJoinLoading(false);
      }
    }
  };

  const applyScannedPairingUri = (scanned: string) => {
    const trimmed = scanned.trim();
    try {
      decodePairingUri(trimmed);
      setPairingUriInput(trimmed);
      setJoinError(null);
    } catch (err) {
      setJoinError(err instanceof Error ? err.message : 'Scanned QR is not a valid pairing code.');
    }
  };

  const handleLiveQrScan = async () => {
    const epoch = sessionEpochRef.current;
    setJoinError(null);
    try {
      const scanned = await platform.camera.scanQrCode();
      if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
      if (scanned) {
        applyScannedPairingUri(scanned);
      }
    } catch (err) {
      if (mountedRef.current && epoch === sessionEpochRef.current) {
        setJoinError(err instanceof Error ? err.message : 'QR scan failed');
      }
    }
  };

  const handleTabQrScan = async () => {
    if (!platform.browserTab) return;
    const epoch = sessionEpochRef.current;
    setJoinError(null);
    try {
      const scanned = await platform.browserTab.scanActiveTabQr();
      if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
      if (!scanned) {
        setJoinError('No pairing QR code found on the current tab.');
        return;
      }
      applyScannedPairingUri(scanned);
    } catch (err) {
      if (mountedRef.current && epoch === sessionEpochRef.current) {
        setJoinError(err instanceof Error ? err.message : 'Failed to scan current tab');
      }
    }
  };

  const handleImageQrScan = async () => {
    if (!platform.browserTab) return;
    const epoch = sessionEpochRef.current;
    setJoinError(null);
    try {
      const scanned = await platform.browserTab.scanQrImageFile();
      if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
      if (!scanned) {
        setJoinError('No pairing QR code found in the selected image.');
        return;
      }
      applyScannedPairingUri(scanned);
    } catch (err) {
      if (mountedRef.current && epoch === sessionEpochRef.current) {
        setJoinError(err instanceof Error ? err.message : 'Failed to scan QR image');
      }
    }
  };

  const switchJoinTab = (next: 'pair' | 'recovery') => {
    if (next === joinTab) return;
    setJoinTab(next);
    setJoinError(null);
    setRecoveryError(null);
    if (next === 'recovery') {
      setPairingUriInput('');
    } else {
      setRecoveryKeyInput('');
    }
  };

  const handleJoinTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = joinTab === 'pair' ? 'recovery' : 'pair';
      switchJoinTab(next);
      (next === 'pair' ? pairTabRef : recoveryTabRef).current?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      switchJoinTab('pair');
      pairTabRef.current?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      switchJoinTab('recovery');
      recoveryTabRef.current?.focus();
    }
  };

  const handleRecoveryRestore = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = recoveryKeyInput.trim();
    if (!trimmed) {
      setRecoveryError('Enter your ewa-sync-v1: recovery key.');
      return;
    }
    const epoch = ++sessionEpochRef.current;
    setRecoveryLoading(true);
    setRecoveryError(null);
    try {
      await restoreFromRecoveryKey(trimmed);
      if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
      clearSensitiveState();
      onClose();
      onPaired?.('Vault restored from Recovery Key!');
    } catch (err) {
      if (!mountedRef.current || epoch !== sessionEpochRef.current) return;
      setRecoveryError(err instanceof Error ? err.message : 'Failed to restore from Recovery Key');
    } finally {
      if (mountedRef.current && epoch === sessionEpochRef.current) {
        setRecoveryLoading(false);
      }
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      labelledBy="pair-device-modal-title"
      variant="sheet"
      testId="pair-device-modal"
    >
      <div className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="pair-device-modal-title" className="text-lg font-semibold text-primary">
              {initialMode === 'host' ? 'Pair New Device' : 'Pair with Existing Device'}
            </h2>
            <p className="mt-0.5 text-xs text-muted">
              {initialMode === 'host'
                ? 'Scan this 60-second ephemeral QR code on your new device.'
                : 'Securely transfer your zero-knowledge sync key to this device.'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close pairing dialog"
            data-testid="pair-device-close"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-secondary hover:bg-subtle hover:text-primary"
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>

        {initialMode === 'host' ? (
          <div className="mt-5">
            {hostError && (
              <div
                role="alert"
                className="mb-4 rounded-xl border border-danger-border bg-danger-subtle p-3 text-xs text-danger-text"
              >
                {hostError}
              </div>
            )}

            {pendingJoin ? (
              <div
                data-testid="pairing-approval-card"
                className="space-y-4 rounded-2xl border border-border-subtle bg-subtle p-4 text-center"
              >
                <p className="text-sm font-medium text-primary">
                  Approve pairing with{' '}
                  <span className="font-semibold" data-testid="pairing-device-name">
                    {pendingJoin.deviceLabel}
                  </span>
                  ?
                </p>
                <p className="text-xs text-secondary">
                  Confirm this 6-digit verification code matches your new device:
                </p>
                <div
                  aria-live="polite"
                  data-testid="pairing-sas-code"
                  className="rounded-xl border border-border-strong bg-surface px-4 py-3 font-mono text-3xl font-bold tracking-widest text-primary tabular-nums"
                >
                  {formatSasCode(pendingJoin.sasCode)}
                </div>
                <div className="flex gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={hostApproving || hostRejecting}
                    onClick={() => void handleReject()}
                    data-testid="pairing-reject-button"
                    className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-danger px-4 text-sm font-medium text-danger-fg hover:bg-danger-hover disabled:opacity-50"
                  >
                    {hostRejecting ? 'Rejecting...' : 'Reject'}
                  </button>
                  <button
                    type="button"
                    disabled={hostApproving || hostRejecting}
                    onClick={() => void handleApprove()}
                    data-testid="pairing-approve-button"
                    className="inline-flex min-h-[44px] flex-1 items-center justify-center rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                  >
                    {hostApproving ? 'Approving...' : 'Approve'}
                  </button>
                </div>
              </div>
            ) : hostLoading && !hostSession ? (
              <div className="flex min-h-[260px] flex-col items-center justify-center gap-3 text-sm text-secondary">
                <RefreshIcon className="h-5 w-5 animate-spin text-accent-text" />
                <span>Generating ephemeral pairing QR...</span>
              </div>
            ) : hostSession ? (
              <div className="flex flex-col items-center gap-4">
                <div data-pair-id={hostSession.pairId} data-testid="pairing-qr-wrapper">
                  <QrCodeSvg
                    value={hostSession.pairingUri}
                    label="Ephemeral device pairing QR code"
                    testId="pairing-qr-svg"
                  />
                </div>

                <div className="flex items-center gap-2 text-xs font-medium text-secondary">
                  <span role="timer" data-testid="pairing-countdown" className="tabular-nums">
                    Expires in {hostRemainingSec}s
                  </span>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => void createHostSlot()}
                    className="inline-flex items-center gap-1 text-accent-text hover:underline"
                  >
                    <RefreshIcon className="h-3.5 w-3.5" />
                    <span>Refresh now</span>
                  </button>
                </div>

                <div className="w-full space-y-1.5">
                  <label htmlFor="ewa-pairing-uri" className="text-xs font-medium text-secondary">
                    Pairing Code (for camera-less devices)
                  </label>
                  <div className="flex gap-2">
                    <input
                      id="ewa-pairing-uri"
                      type="text"
                      readOnly
                      value={hostSession.pairingUri}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      data-testid="pairing-uri-text"
                      className="h-10 min-w-0 flex-1 rounded-xl border border-border-subtle bg-subtle px-3 font-mono text-xs text-primary select-all"
                    />
                    <button
                      type="button"
                      onClick={() => void handleCopyUri()}
                      aria-label="Copy pairing code"
                      data-testid="pairing-copy-uri"
                      className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-border-strong bg-subtle px-3 text-xs font-medium text-primary hover:bg-subtle-hover"
                    >
                      {copiedUri ? (
                        <>
                          <CheckIcon className="h-4 w-4 text-success-text" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <CopyIcon className="h-4 w-4" />
                          <span>Copy</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex justify-center py-6">
                <button
                  type="button"
                  onClick={() => void createHostSlot()}
                  className="inline-flex min-h-[42px] items-center gap-2 rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover"
                >
                  <RefreshIcon className="h-4 w-4" />
                  <span>Try Again</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="mt-4">
            {!joinSession && (
              <div
                role="tablist"
                aria-label="Pairing method"
                className="grid grid-cols-2 gap-1 rounded-xl border border-border-subtle bg-subtle p-1"
              >
                <button
                  ref={pairTabRef}
                  id="ewa-pair-tab-code"
                  type="button"
                  role="tab"
                  aria-selected={joinTab === 'pair'}
                  aria-controls="ewa-pair-panel-code"
                  tabIndex={joinTab === 'pair' ? 0 : -1}
                  data-testid="pair-tab-code"
                  onClick={() => switchJoinTab('pair')}
                  onKeyDown={handleJoinTabKeyDown}
                  className={`min-h-[36px] rounded-lg text-xs font-medium transition-colors ${
                    joinTab === 'pair'
                      ? 'bg-accent text-accent-fg'
                      : 'text-secondary hover:text-primary'
                  }`}
                >
                  Pair via Code / QR
                </button>
                <button
                  ref={recoveryTabRef}
                  id="ewa-pair-tab-recovery"
                  type="button"
                  role="tab"
                  aria-selected={joinTab === 'recovery'}
                  aria-controls="ewa-pair-panel-recovery"
                  tabIndex={joinTab === 'recovery' ? 0 : -1}
                  data-testid="pair-tab-recovery"
                  onClick={() => switchJoinTab('recovery')}
                  onKeyDown={handleJoinTabKeyDown}
                  className={`min-h-[36px] rounded-lg text-xs font-medium transition-colors ${
                    joinTab === 'recovery'
                      ? 'bg-accent text-accent-fg'
                      : 'text-secondary hover:text-primary'
                  }`}
                >
                  Recovery Key
                </button>
              </div>
            )}

            {joinTab === 'pair' ? (
              joinSession ? (
                <div
                  data-testid="pairing-join-waiting"
                  className="mt-4 space-y-4 rounded-2xl border border-border-subtle bg-subtle p-4 text-center"
                >
                  <p className="text-sm font-medium text-primary">
                    Confirm this code matches your other device:
                  </p>
                  <div
                    aria-live="polite"
                    data-testid="pairing-join-sas-code"
                    className="rounded-xl border border-border-strong bg-surface px-4 py-3 font-mono text-3xl font-bold tracking-widest text-primary tabular-nums"
                  >
                    {formatSasCode(joinSession.sasCode)}
                  </div>
                  <p
                    data-testid="pairing-join-server-url"
                    className="truncate font-mono text-xs text-secondary"
                  >
                    Server: {joinSession.serverUrl}
                  </p>
                  <p className="flex items-center justify-center gap-2 text-xs text-secondary">
                    <RefreshIcon className="h-3.5 w-3.5 animate-spin text-accent-text" />
                    <span>Waiting for approval on your other device...</span>
                  </p>
                  {joinError && (
                    <div
                      role="alert"
                      className="rounded-xl border border-danger-border bg-danger-subtle p-3 text-xs text-danger-text"
                    >
                      {joinError}
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      sessionEpochRef.current += 1;
                      setJoinSession(null);
                      setJoinError(null);
                    }}
                    className="inline-flex min-h-[40px] w-full items-center justify-center rounded-xl border border-border-strong bg-surface px-4 text-xs font-medium text-primary hover:bg-subtle-hover"
                  >
                    Cancel Pairing
                  </button>
                </div>
              ) : (
                <form
                  id="ewa-pair-panel-code"
                  role="tabpanel"
                  aria-labelledby="ewa-pair-tab-code"
                  className="mt-4 space-y-3.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitJoinUri(pairingUriInput);
                  }}
                >
                  {(platform.capabilities.hasLiveQrScanner ||
                    (platform.capabilities.hasTabQrScanner && platform.browserTab)) && (
                    <div className="flex flex-wrap gap-2">
                      {platform.capabilities.hasLiveQrScanner && (
                        <button
                          type="button"
                          onClick={() => void handleLiveQrScan()}
                          data-testid="pairing-scan-qr-button"
                          className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-2 rounded-xl bg-accent px-3 text-sm font-medium text-accent-fg hover:bg-accent-hover"
                        >
                          <QrCodeIcon className="h-4 w-4" />
                          <span>Scan Pairing QR</span>
                        </button>
                      )}
                      {platform.capabilities.hasTabQrScanner && platform.browserTab && (
                        <>
                          <button
                            type="button"
                            onClick={() => void handleTabQrScan()}
                            data-testid="pairing-scan-tab-button"
                            className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-2 rounded-xl border border-border-strong bg-subtle px-3 text-xs font-medium text-primary hover:bg-subtle-hover"
                          >
                            <QrCodeIcon className="h-4 w-4" />
                            <span>Scan Current Tab</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleImageQrScan()}
                            data-testid="pairing-scan-image-button"
                            className="inline-flex min-h-[42px] flex-1 items-center justify-center gap-2 rounded-xl border border-border-strong bg-subtle px-3 text-xs font-medium text-primary hover:bg-subtle-hover"
                          >
                            <ImageIcon className="h-4 w-4" />
                            <span>Scan QR Image</span>
                          </button>
                        </>
                      )}
                    </div>
                  )}

                  <div>
                    <label
                      htmlFor="ewa-pairing-device-label"
                      className="text-xs font-medium text-secondary"
                    >
                      This Device Name
                    </label>
                    <input
                      id="ewa-pairing-device-label"
                      type="text"
                      value={deviceLabel}
                      onChange={(e) => setDeviceLabel(e.target.value)}
                      maxLength={40}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      data-testid="pairing-device-label"
                      className="mt-1 h-10 w-full rounded-xl border border-border-subtle bg-subtle px-3 text-sm text-primary"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="ewa-pairing-uri-input"
                      className="text-xs font-medium text-secondary"
                    >
                      Paste Pairing Code
                    </label>
                    <textarea
                      id="ewa-pairing-uri-input"
                      value={pairingUriInput}
                      onChange={(e) => setPairingUriInput(e.target.value)}
                      placeholder="ewapair1:..."
                      rows={3}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      data-testid="pairing-uri-input"
                      className="mt-1 w-full resize-none rounded-xl border border-border-subtle bg-subtle p-3 font-mono text-xs text-primary placeholder:text-muted"
                    />
                    {parsedJoinServerUrl && (
                      <p
                        data-testid="pairing-uri-server-preview"
                        className="mt-1.5 truncate font-mono text-xs text-secondary"
                      >
                        Sync Server: {parsedJoinServerUrl}
                      </p>
                    )}
                  </div>

                  {joinError && (
                    <div
                      role="alert"
                      className="rounded-xl border border-danger-border bg-danger-subtle p-3 text-xs text-danger-text"
                    >
                      {joinError}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={joinLoading}
                    data-testid="pairing-join-submit"
                    className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                  >
                    {joinLoading ? 'Connecting...' : 'Connect'}
                  </button>
                </form>
              )
            ) : (
              <form
                id="ewa-pair-panel-recovery"
                role="tabpanel"
                aria-labelledby="ewa-pair-tab-recovery"
                className="mt-4 space-y-3.5"
                onSubmit={(e) => void handleRecoveryRestore(e)}
              >
                <div>
                  <label
                    htmlFor="ewa-recovery-key-input"
                    className="text-xs font-medium text-secondary"
                  >
                    Recovery Key
                  </label>
                  <textarea
                    id="ewa-recovery-key-input"
                    value={recoveryKeyInput}
                    onChange={(e) => setRecoveryKeyInput(e.target.value)}
                    placeholder="ewa-sync-v1:..."
                    rows={4}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    data-testid="recovery-key-input"
                    className="mt-1 w-full resize-none rounded-xl border border-border-subtle bg-subtle p-3 font-mono text-xs text-primary placeholder:text-muted"
                  />
                </div>

                {recoveryError && (
                  <div
                    role="alert"
                    className="rounded-xl border border-danger-border bg-danger-subtle p-3 text-xs text-danger-text"
                  >
                    {recoveryError}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={recoveryLoading}
                  data-testid="recovery-key-submit"
                  className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                >
                  {recoveryLoading ? 'Restoring Vault...' : 'Restore from Recovery Key'}
                </button>
              </form>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
