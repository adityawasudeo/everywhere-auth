import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
} from 'react';
import {
  DEFAULT_MIGRATION_BATCH_ACCOUNT_LIMIT,
  GoogleMigrationBatchAssembler,
  InvalidPassphraseOrCorruptFileError,
  QrTransferAssembler,
  encodeMigrationBatches,
  isOtpAuthMigrationUri,
  isQrTransferFrame,
  normalizeTransferCode,
  zeroize,
  type ConflictResolutionAction,
  type ExportedAccountRecord,
  type ImportAnalysis,
  type ImportSummary,
  type MigrationBatchFrame,
  type QrTransferProgress,
  type SkippedMigrationEntry,
} from '@everywhere-auth/core';
import { usePlatform } from '../context/PlatformContext.js';
import { useVault } from '../context/VaultContext.js';
import { ConflictDialog } from './ConflictDialog.js';
import {
  AlertIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  ImageIcon,
  QrCodeIcon,
} from './Icons.js';
import { Modal } from './Modal.js';
import { QrCodeSvg } from './QrCodeSvg.js';

export interface QrTransferModalProps {
  isOpen: boolean;
  initialTab?: 'send' | 'receive';
  initialPayload?: string | null;
  onConsumeInitialPayload?: () => void;
  onClose: () => void;
  onImported: (summary: ImportSummary) => void;
  onNotify: (message: string) => void;
}

type ReceiveStage = 'capture' | 'unlock' | 'conflicts';

const MAX_RENDERED_SKIPPED_ENTRIES = 20;

const EMPTY_EWA_PROGRESS: QrTransferProgress = {
  sessionId: null,
  total: 0,
  receivedIndices: [],
  receivedCount: 0,
  isComplete: false,
};

const EMPTY_MIGRATION_PROGRESS = {
  batchSize: 0,
  receivedCount: 0,
  totalAccounts: 0,
  skipped: [] as SkippedMigrationEntry[],
};

function SkippedMigrationNotice({ skipped }: { skipped: readonly SkippedMigrationEntry[] }) {
  if (skipped.length === 0) return null;
  const visible = skipped.slice(0, MAX_RENDERED_SKIPPED_ENTRIES);
  const remaining = skipped.length - visible.length;

  return (
    <div className="rounded-xl border border-warning-border bg-warning-subtle px-3 py-2 text-xs text-warning-text">
      <p className="font-medium">Skipped {skipped.length} unsupported entry(s):</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-4">
        {visible.map((entry, idx) => (
          <li key={`${idx}-${entry.index}-${entry.name}`}>
            {entry.issuer || entry.name || `Entry ${entry.index + 1}`}: {entry.reason}
          </li>
        ))}
        {remaining > 0 && <li>…and {remaining} more unsupported entry(s)</li>}
      </ul>
    </div>
  );
}

export function QrTransferModal({
  isOpen,
  initialTab = 'send',
  initialPayload = null,
  onConsumeInitialPayload,
  onClose,
  onImported,
  onNotify,
}: QrTransferModalProps) {
  const platform = usePlatform();
  const { accounts, previewImport, previewDirectImport, commitImport } = useVault();

  const [tab, setTab] = useState<'send' | 'receive'>(initialTab);

  // --- Send state ---
  const [sendError, setSendError] = useState<string | null>(null);
  const [batches, setBatches] = useState<MigrationBatchFrame[]>([]);
  const [activeBatchIndex, setActiveBatchIndex] = useState(0);

  // --- Receive state ---
  const [receiveStage, setReceiveStage] = useState<ReceiveStage>('capture');
  const [manualInput, setManualInput] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [receiveError, setReceiveError] = useState<string | null>(null);
  const [receiveInfo, setReceiveInfo] = useState<string | null>(null);
  const [hasSessionMismatch, setHasSessionMismatch] = useState(false);
  const [ewaProgress, setEwaProgress] = useState<QrTransferProgress>(EMPTY_EWA_PROGRESS);
  const [migrationProgress, setMigrationProgress] = useState(EMPTY_MIGRATION_PROGRESS);

  const [receiveUseCustomPassphrase, setReceiveUseCustomPassphrase] = useState(false);
  const [receiveCode, setReceiveCode] = useState('');
  const [showReceiveCode, setShowReceiveCode] = useState(false);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [analysis, setAnalysis] = useState<ImportAnalysis | null>(null);
  const [resolutions, setResolutions] = useState<Map<number, ConflictResolutionAction>>(new Map());
  const [isCommitting, setIsCommitting] = useState(false);

  const ewaAssemblerRef = useRef<QrTransferAssembler>(new QrTransferAssembler());
  const migrationAssemblerRef = useRef<GoogleMigrationBatchAssembler>(
    new GoogleMigrationBatchAssembler()
  );
  const reassembledBytesRef = useRef<Uint8Array | null>(null);
  const receiveCodeInputRef = useRef<HTMLInputElement>(null);
  const sendTabRef = useRef<HTMLButtonElement>(null);
  const receiveTabRef = useRef<HTMLButtonElement>(null);
  const sessionIdRef = useRef(0);
  const isMountedRef = useRef(true);
  const consumedInitialPayloadRef = useRef<string | null>(null);

  const clearSendState = useCallback(() => {
    sessionIdRef.current += 1;
    setBatches([]);
    setActiveBatchIndex(0);
    setSendError(null);
  }, []);

  const clearReceiveState = useCallback(() => {
    sessionIdRef.current += 1;
    ewaAssemblerRef.current.zeroize();
    migrationAssemblerRef.current.reset();
    if (reassembledBytesRef.current) {
      zeroize(reassembledBytesRef.current);
      reassembledBytesRef.current = null;
    }
    setReceiveStage('capture');
    setManualInput('');
    setIsScanning(false);
    setReceiveError(null);
    setReceiveInfo(null);
    setHasSessionMismatch(false);
    setEwaProgress(EMPTY_EWA_PROGRESS);
    setMigrationProgress(EMPTY_MIGRATION_PROGRESS);
    setReceiveUseCustomPassphrase(false);
    setReceiveCode('');
    setShowReceiveCode(false);
    setIsDecrypting(false);
    setAnalysis(null);
    setResolutions(new Map());
    setIsCommitting(false);
    onConsumeInitialPayload?.();
  }, [onConsumeInitialPayload]);

  const resetAll = useCallback(() => {
    clearSendState();
    clearReceiveState();
    consumedInitialPayloadRef.current = null;
  }, [clearSendState, clearReceiveState]);

  useEffect(() => {
    isMountedRef.current = true;
    const ewaAssembler = ewaAssemblerRef.current;
    const migrationAssembler = migrationAssemblerRef.current;
    return () => {
      isMountedRef.current = false;
      sessionIdRef.current += 1;
      consumedInitialPayloadRef.current = null;
      ewaAssembler.zeroize();
      migrationAssembler.reset();
      if (reassembledBytesRef.current) {
        zeroize(reassembledBytesRef.current);
        reassembledBytesRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (isOpen) {
      setTab(initialTab);
    } else {
      resetAll();
    }
  }, [isOpen, initialTab, resetAll]);

  // Focus code input when transitioning into the unlock step
  useEffect(() => {
    if (isOpen && tab === 'receive' && receiveStage === 'unlock') {
      receiveCodeInputRef.current?.focus();
    }
  }, [isOpen, tab, receiveStage]);

  const stageImportAnalysis = useCallback(
    (nextAnalysis: ImportAnalysis) => {
      const defaults = new Map<number, ConflictResolutionAction>();
      for (const conflict of nextAnalysis.conflicts) {
        defaults.set(conflict.importIndex, 'keep_both');
      }
      setAnalysis(nextAnalysis);
      setResolutions(defaults);
      setReceiveStage('conflicts');
      setReceiveError(null);
      setReceiveInfo(null);
      onConsumeInitialPayload?.();
    },
    [onConsumeInitialPayload]
  );

  const ingestPayload = useCallback(
    (rawPayload: string) => {
      const trimmed = rawPayload.trim();
      setReceiveError(null);
      setReceiveInfo(null);

      if (!trimmed) {
        setReceiveError('Paste or scan a QR transfer frame or Google Authenticator migration URI.');
        return false;
      }

      if (isQrTransferFrame(trimmed)) {
        try {
          // Mutually exclude active Google Migration state when capturing an EWA1 transfer
          if (migrationAssemblerRef.current.getProgress().batchSize > 0) {
            migrationAssemblerRef.current.reset();
            setMigrationProgress(EMPTY_MIGRATION_PROGRESS);
          }

          const result = ewaAssemblerRef.current.addFrame(trimmed);
          const progress = ewaAssemblerRef.current.getProgress();
          setEwaProgress(progress);

          if (result.status === 'session_mismatch') {
            setHasSessionMismatch(true);
            setReceiveError(
              'This QR frame belongs to a different transfer session. Reset to start a new transfer.'
            );
            return false;
          }

          setHasSessionMismatch(false);
          if (result.status === 'duplicate') {
            setReceiveInfo(`Frame ${result.index} already captured.`);
            return true;
          }

          if (result.isComplete) {
            const bytes = ewaAssemblerRef.current.assemble();
            ewaAssemblerRef.current.zeroize();
            if (reassembledBytesRef.current) {
              zeroize(reassembledBytesRef.current);
            }
            reassembledBytesRef.current = bytes;
            setReceiveStage('unlock');
            setReceiveInfo(null);
          }
          return true;
        } catch (err) {
          setReceiveError(err instanceof Error ? err.message : 'Invalid or corrupted QR frame.');
          return false;
        }
      }

      if (isOtpAuthMigrationUri(trimmed)) {
        try {
          // Mutually exclude active EWA1 state when capturing a Google Migration batch
          if (ewaAssemblerRef.current.getProgress().total > 0) {
            ewaAssemblerRef.current.zeroize();
            setEwaProgress(EMPTY_EWA_PROGRESS);
          }

          const result = migrationAssemblerRef.current.addUri(trimmed);
          const progress = migrationAssemblerRef.current.getProgress();
          const skipped = migrationAssemblerRef.current.getSkipped();

          if (result.status === 'batch_mismatch') {
            setHasSessionMismatch(true);
            setReceiveError(
              'This Google Authenticator QR belongs to a different export batch. Reset to start over.'
            );
            return false;
          }

          setMigrationProgress({
            batchSize: progress.batchSize,
            receivedCount: progress.receivedIndices.length,
            totalAccounts: progress.totalAccounts,
            skipped,
          });

          setHasSessionMismatch(false);
          if (result.status === 'duplicate') {
            setReceiveInfo(`Migration QR ${result.batchIndex + 1} already scanned.`);
            return true;
          }

          if (result.isComplete) {
            const accountsToImport = migrationAssemblerRef.current.getAccounts();
            // Always release assembler state once batch completes
            migrationAssemblerRef.current.reset();
            if (accountsToImport.length === 0) {
              setReceiveError('No supported accounts were found in the scanned migration QR.');
              return false;
            }
            const nextAnalysis = previewDirectImport(accountsToImport);
            stageImportAnalysis(nextAnalysis);
          }
          return true;
        } catch (err) {
          setReceiveError(
            err instanceof Error ? err.message : 'Invalid Google Authenticator migration URI.'
          );
          return false;
        }
      }

      setReceiveError(
        'Unrecognized QR payload. Scan an Everywhere Auth transfer QR (EWA1) or Google Authenticator export QR (otpauth-migration://).'
      );
      return false;
    },
    [previewDirectImport, stageImportAnalysis]
  );

  // Ingest initialPayload when opened via QrScannerView handoff
  useEffect(() => {
    if (
      isOpen &&
      initialPayload &&
      consumedInitialPayloadRef.current !== initialPayload &&
      tab === 'receive'
    ) {
      consumedInitialPayloadRef.current = initialPayload;
      ingestPayload(initialPayload);
    }
  }, [isOpen, initialPayload, tab, ingestPayload]);

  const handleClose = () => {
    if (isCommitting) return;
    resetAll();
    onClose();
  };

  const handleTabChange = (nextTab: 'send' | 'receive') => {
    if (isCommitting || nextTab === tab) return;
    clearSendState();
    clearReceiveState();
    setTab(nextTab);
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (isCommitting) return;
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const nextTab = tab === 'send' ? 'receive' : 'send';
      handleTabChange(nextTab);
      (nextTab === 'send' ? sendTabRef : receiveTabRef).current?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      handleTabChange('send');
      sendTabRef.current?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      handleTabChange('receive');
      receiveTabRef.current?.focus();
    }
  };

  const handleShowTransferQr = () => {
    setSendError(null);
    try {
      const exported: ExportedAccountRecord[] = accounts.map((account) => ({
        displayName: account.displayName,
        issuer: account.issuer,
        accountId: account.accountId,
        secret: account.secret,
        type: account.type,
        algorithm: account.algorithm,
        digits: account.digits,
        period: account.period,
        ...(account.counter !== undefined ? { counter: account.counter } : {}),
        ...(account.brandSlug !== undefined ? { brandSlug: account.brandSlug } : {}),
        ...(account.customColor !== undefined ? { customColor: account.customColor } : {}),
      }));
      const encodedBatches = encodeMigrationBatches(exported);
      setBatches(encodedBatches);
      setActiveBatchIndex(0);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Failed to generate transfer QR codes.');
    }
  };

  const handleCopyCurrentBatchUri = async () => {
    const current = batches[activeBatchIndex];
    if (!current) return;
    setSendError(null);
    try {
      await platform.clipboard.copySensitive(current.uri, 30_000);
      onNotify(
        batches.length === 1
          ? 'QR URI copied'
          : `QR ${current.batchIndex + 1} of ${current.batchSize} URI copied`
      );
    } catch {
      setSendError('Unable to copy QR URI.');
    }
  };

  const handleCameraScan = async () => {
    if (isScanning) return;
    setReceiveError(null);
    setReceiveInfo(null);
    setIsScanning(true);
    const sessionId = ++sessionIdRef.current;
    try {
      const permission = await platform.camera.checkPermission();
      if (!isMountedRef.current || sessionId !== sessionIdRef.current) {
        return;
      }
      if (permission === 'denied') {
        setReceiveError(
          'Camera access is denied. Enable camera permission in device settings or paste the QR payload below.'
        );
        return;
      }

      const raw = await platform.camera.scanQrCode();
      if (!isMountedRef.current || sessionId !== sessionIdRef.current) {
        return;
      }
      if (raw === null) {
        const afterPermission = await platform.camera.checkPermission();
        if (!isMountedRef.current || sessionId !== sessionIdRef.current) {
          return;
        }
        if (afterPermission === 'denied') {
          setReceiveError(
            'Camera access is denied. Enable camera permission in device settings or paste the QR payload below.'
          );
        } else {
          setReceiveInfo('No QR code detected. Try scanning again.');
        }
        return;
      }
      ingestPayload(raw);
    } catch (err) {
      if (!isMountedRef.current || sessionId !== sessionIdRef.current) {
        return;
      }
      setReceiveError(err instanceof Error ? err.message : 'Failed to scan QR code.');
    } finally {
      if (isMountedRef.current && sessionId === sessionIdRef.current) {
        setIsScanning(false);
      }
    }
  };

  const handleBrowserTabScan = async () => {
    if (!platform.browserTab || isScanning) return;
    setReceiveError(null);
    setReceiveInfo(null);
    const sessionId = ++sessionIdRef.current;
    setIsScanning(true);
    try {
      const raw = await platform.browserTab.scanActiveTabQr();
      if (!isMountedRef.current || sessionId !== sessionIdRef.current) {
        return;
      }
      if (!raw) {
        setReceiveError(
          'No QR code found on the visible page. Make sure the QR code is in view and try again, or use Scan QR Image.'
        );
        return;
      }
      ingestPayload(raw);
    } catch (err) {
      if (!isMountedRef.current || sessionId !== sessionIdRef.current) {
        return;
      }
      if (err instanceof Error && err.name === 'ActiveTabPermissionError') {
        setReceiveError(
          'Site access is required to scan the current tab (Chrome internal pages cannot be captured). Allow access when prompted, or use Scan QR Image.'
        );
      } else {
        setReceiveError(err instanceof Error ? err.message : 'Failed to scan current tab.');
      }
    } finally {
      if (isMountedRef.current && sessionId === sessionIdRef.current) {
        setIsScanning(false);
      }
    }
  };

  const handleQrImageScan = async () => {
    if (!platform.browserTab || isScanning) return;
    setReceiveError(null);
    setReceiveInfo(null);
    const sessionId = ++sessionIdRef.current;
    setIsScanning(true);
    try {
      const raw = await platform.browserTab.scanQrImageFile();
      if (!isMountedRef.current || sessionId !== sessionIdRef.current) {
        return;
      }
      if (!raw) {
        return;
      }
      ingestPayload(raw);
    } catch (err) {
      if (!isMountedRef.current || sessionId !== sessionIdRef.current) {
        return;
      }
      setReceiveError(err instanceof Error ? err.message : 'Failed to decode QR image.');
    } finally {
      if (isMountedRef.current && sessionId === sessionIdRef.current) {
        setIsScanning(false);
      }
    }
  };

  const handleManualSubmit = (event: FormEvent) => {
    event.preventDefault();
    const ok = ingestPayload(manualInput);
    if (ok) {
      setManualInput('');
    }
  };

  const handleImportPartialMigration = () => {
    const partial = migrationAssemblerRef.current.getAccounts();
    if (partial.length === 0) {
      setReceiveError('No supported accounts have been scanned yet.');
      return;
    }
    try {
      const nextAnalysis = previewDirectImport(partial);
      migrationAssemblerRef.current.reset();
      stageImportAnalysis(nextAnalysis);
    } catch (err) {
      setReceiveError(err instanceof Error ? err.message : 'Unable to preview migration accounts.');
    }
  };

  const handleDecryptTransfer = async (event: FormEvent) => {
    event.preventDefault();
    if (isDecrypting) return;
    setReceiveError(null);

    const bytes = reassembledBytesRef.current;
    if (!bytes) {
      setReceiveError('Encrypted transfer data is missing. Please restart.');
      return;
    }

    const secret = receiveUseCustomPassphrase
      ? normalizeTransferCode(receiveCode, false)
      : normalizeTransferCode(receiveCode, true);

    if (!secret) {
      setReceiveError('Enter the transfer code or passphrase.');
      return;
    }

    const sessionId = ++sessionIdRef.current;
    setIsDecrypting(true);
    try {
      const nextAnalysis = await previewImport(bytes, secret);
      if (!isMountedRef.current || sessionId !== sessionIdRef.current) {
        return;
      }
      if (reassembledBytesRef.current) {
        zeroize(reassembledBytesRef.current);
        reassembledBytesRef.current = null;
      }
      setReceiveCode('');
      stageImportAnalysis(nextAnalysis);
    } catch (err) {
      if (!isMountedRef.current || sessionId !== sessionIdRef.current) {
        return;
      }
      if (err instanceof InvalidPassphraseOrCorruptFileError) {
        setReceiveError(
          'Incorrect transfer code or corrupted transfer. Please try again or cancel.'
        );
      } else {
        setReceiveError(err instanceof Error ? err.message : 'Unable to decrypt QR transfer.');
      }
      setReceiveCode('');
      receiveCodeInputRef.current?.focus();
    } finally {
      if (isMountedRef.current && sessionId === sessionIdRef.current) {
        setIsDecrypting(false);
      }
    }
  };

  const handleConfirmImport = async () => {
    if (!analysis || isCommitting) return;
    setIsCommitting(true);
    setReceiveError(null);
    const sessionId = ++sessionIdRef.current;
    try {
      const summary = await commitImport(analysis, resolutions);
      if (!isMountedRef.current || sessionId !== sessionIdRef.current) {
        return;
      }
      resetAll();
      onImported(summary);
      onClose();
    } catch (err) {
      if (!isMountedRef.current || sessionId !== sessionIdRef.current) {
        return;
      }
      setReceiveError(err instanceof Error ? err.message : 'Failed to import accounts.');
    } finally {
      if (isMountedRef.current && sessionId === sessionIdRef.current) {
        setIsCommitting(false);
      }
    }
  };

  const currentBatch = batches[activeBatchIndex] ?? null;
  const estimatedBatchCount = Math.ceil(accounts.length / DEFAULT_MIGRATION_BATCH_ACCOUNT_LIMIT);
  const scanButtonLabel = isScanning
    ? 'Scanning...'
    : migrationProgress.batchSize > 1 &&
        migrationProgress.receivedCount < migrationProgress.batchSize
      ? `Scan Next QR (${migrationProgress.receivedCount + 1} of ${migrationProgress.batchSize})`
      : ewaProgress.total > 1 && ewaProgress.receivedCount < ewaProgress.total
        ? `Scan Next Frame (${ewaProgress.receivedCount + 1} of ${ewaProgress.total})`
        : 'Scan QR Code';

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      labelledBy="qr-transfer-title"
      maxWidthClass="max-w-lg"
      testId="qr-transfer-modal"
    >
      <div className="p-5 sm:p-6">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <QrCodeIcon className="h-5 w-5 text-accent-text" />
            <h2 id="qr-transfer-title" className="text-lg font-semibold text-primary">
              Transfer via QR (Bulk)
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={isCommitting}
            aria-label="Close QR transfer dialog"
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-secondary hover:bg-subtle hover:text-primary disabled:opacity-50"
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>

        <div
          role="tablist"
          aria-label="QR transfer mode"
          onKeyDown={handleTabKeyDown}
          className="mt-4 grid grid-cols-2 gap-1 rounded-xl border border-border-subtle bg-subtle p-1"
        >
          <button
            ref={sendTabRef}
            id="qr-tab-send"
            type="button"
            role="tab"
            aria-selected={tab === 'send'}
            aria-controls="qr-tabpanel-send"
            tabIndex={tab === 'send' ? 0 : -1}
            disabled={isCommitting}
            data-testid="qr-tab-send"
            onClick={() => handleTabChange('send')}
            className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors disabled:opacity-50 ${
              tab === 'send' ? 'bg-accent text-accent-fg' : 'text-secondary hover:text-primary'
            }`}
          >
            Send Vault
          </button>
          <button
            ref={receiveTabRef}
            id="qr-tab-receive"
            type="button"
            role="tab"
            aria-selected={tab === 'receive'}
            aria-controls="qr-tabpanel-receive"
            tabIndex={tab === 'receive' ? 0 : -1}
            disabled={isCommitting}
            data-testid="qr-tab-receive"
            onClick={() => handleTabChange('receive')}
            className={`min-h-[40px] rounded-lg text-sm font-medium transition-colors disabled:opacity-50 ${
              tab === 'receive' ? 'bg-accent text-accent-fg' : 'text-secondary hover:text-primary'
            }`}
          >
            Receive Vault
          </button>
        </div>

        {tab === 'send' && (
          <div id="qr-tabpanel-send" className="mt-5" role="tabpanel" aria-labelledby="qr-tab-send">
            {accounts.length === 0 ? (
              <div className="rounded-2xl border border-border-subtle bg-subtle p-6 text-center">
                <p className="text-sm text-secondary">
                  Add at least one account before transferring your vault via QR.
                </p>
              </div>
            ) : currentBatch === null ? (
              <div className="space-y-4">
                <p className="text-sm text-secondary">
                  {estimatedBatchCount === 1
                    ? `Generate an ephemeral QR code for ${accounts.length} account(s) (1 QR code).`
                    : `Generate ${estimatedBatchCount} static QR codes for ${accounts.length} account(s) (${DEFAULT_MIGRATION_BATCH_ACCOUNT_LIMIT} accounts per QR).`}
                </p>

                <p className="rounded-xl border border-border-subtle bg-subtle px-3.5 py-2.5 text-xs text-secondary">
                  Device-to-device QR codes are unencrypted for instant scanning and never saved to
                  disk. Make sure no one else can see your screen. For encrypted backups, use Export
                  Credentials (.ewa).
                </p>

                {sendError && (
                  <div
                    role="alert"
                    className="flex items-center gap-2 rounded-xl border border-danger-border bg-danger-subtle px-3 py-2 text-xs text-danger-text"
                  >
                    <AlertIcon className="h-4 w-4 shrink-0" />
                    <span>{sendError}</span>
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleShowTransferQr}
                  data-testid="qr-generate-button"
                  className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover"
                >
                  <QrCodeIcon className="h-4 w-4" />
                  <span>Show Transfer QR</span>
                </button>
              </div>
            ) : (
              <div className="space-y-3.5">
                <div className="flex flex-col items-center gap-2.5">
                  <QrCodeSvg
                    value={currentBatch.uri}
                    label={`Device-to-device transfer QR ${currentBatch.batchIndex + 1} of ${currentBatch.batchSize}`}
                    testId="qr-transfer-svg"
                    frameIndex={currentBatch.batchIndex + 1}
                    frameTotal={currentBatch.batchSize}
                  />

                  <div className="text-center">
                    <p data-testid="qr-frame-counter" className="text-sm font-medium text-primary">
                      QR {currentBatch.batchIndex + 1} of {currentBatch.batchSize}
                    </p>
                    {batches.length === 1 ? (
                      <p className="text-xs text-secondary">{accounts.length} account(s)</p>
                    ) : (
                      <p data-testid="qr-batch-range" className="text-xs text-secondary">
                        Accounts {currentBatch.startAccountNumber}–{currentBatch.endAccountNumber}{' '}
                        of {accounts.length}
                      </p>
                    )}
                  </div>

                  {batches.length > 1 && (
                    <div className="flex items-center justify-center gap-2">
                      <button
                        type="button"
                        data-testid="qr-prev-frame"
                        disabled={activeBatchIndex === 0}
                        onClick={() => setActiveBatchIndex((prev) => Math.max(0, prev - 1))}
                        className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-border-strong bg-subtle px-3.5 text-xs font-medium text-primary hover:bg-subtle-hover disabled:opacity-40"
                      >
                        <ChevronLeftIcon className="h-4 w-4" />
                        <span>Previous</span>
                      </button>

                      <button
                        type="button"
                        data-testid="qr-next-frame"
                        disabled={activeBatchIndex === batches.length - 1}
                        onClick={() =>
                          setActiveBatchIndex((prev) => Math.min(batches.length - 1, prev + 1))
                        }
                        className="inline-flex min-h-[40px] items-center gap-1 rounded-xl border border-border-strong bg-subtle px-3.5 text-xs font-medium text-primary hover:bg-subtle-hover disabled:opacity-40"
                      >
                        <span>Next</span>
                        <ChevronRightIcon className="h-4 w-4" />
                      </button>
                    </div>
                  )}
                </div>

                {sendError && (
                  <div
                    role="alert"
                    className="flex items-center gap-2 rounded-xl border border-danger-border bg-danger-subtle px-3 py-2 text-xs text-danger-text"
                  >
                    <AlertIcon className="h-4 w-4 shrink-0" />
                    <span>{sendError}</span>
                  </div>
                )}

                <p className="rounded-xl border border-border-subtle bg-subtle px-3.5 py-2.5 text-xs text-secondary">
                  Scan with Receive Vault on another Everywhere Auth device or any compatible{' '}
                  <code>otpauth-migration://</code> app. Hide this QR when finished.
                </p>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    data-testid="qr-copy-frame"
                    onClick={() => void handleCopyCurrentBatchUri()}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-border-strong bg-subtle px-3.5 text-xs font-medium text-primary hover:bg-subtle-hover"
                  >
                    <CopyIcon className="h-3.5 w-3.5" />
                    <span>{batches.length === 1 ? 'Copy QR URI' : 'Copy Current QR URI'}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="qr-hide-button"
                    onClick={clearSendState}
                    className="inline-flex min-h-[40px] items-center rounded-xl border border-border-strong bg-subtle px-3.5 text-xs font-medium text-secondary hover:text-primary"
                  >
                    Hide QR
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === 'receive' && (
          <div
            id="qr-tabpanel-receive"
            className="mt-5"
            role="tabpanel"
            aria-labelledby="qr-tab-receive"
          >
            {receiveStage === 'capture' && (
              <div className="space-y-4">
                <p className="text-sm text-secondary">
                  Scan or paste a transfer QR from another Everywhere Auth device or Google
                  Authenticator (<code>otpauth-migration://</code>). Legacy encrypted{' '}
                  <code>EWA1</code> frames are also supported.
                </p>

                {platform.capabilities.hasLiveQrScanner && (
                  <button
                    type="button"
                    onClick={() => void handleCameraScan()}
                    disabled={isScanning}
                    data-testid="qr-receive-scan"
                    className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                  >
                    <QrCodeIcon className="h-4 w-4" />
                    <span>{scanButtonLabel}</span>
                  </button>
                )}

                {!platform.capabilities.hasLiveQrScanner &&
                  platform.capabilities.hasTabQrScanner &&
                  platform.browserTab && (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleBrowserTabScan()}
                        disabled={isScanning}
                        data-testid="qr-receive-scan-tab"
                        className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-accent px-3 text-xs font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                      >
                        <QrCodeIcon className="h-4 w-4 shrink-0" />
                        <span>{isScanning ? 'Scanning...' : 'Scan Current Tab'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleQrImageScan()}
                        disabled={isScanning}
                        data-testid="qr-receive-scan-image"
                        className="inline-flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-border-strong bg-surface px-3 text-xs font-medium text-primary hover:bg-subtle-hover disabled:opacity-50"
                      >
                        <ImageIcon className="h-4 w-4 shrink-0" />
                        <span>Scan QR Image</span>
                      </button>
                    </div>
                  )}

                <form onSubmit={handleManualSubmit} className="space-y-2.5">
                  <label
                    htmlFor="qr-receive-input"
                    className="block text-xs font-medium text-secondary"
                  >
                    Paste QR Payload / Migration URI
                  </label>
                  <textarea
                    id="qr-receive-input"
                    data-testid="qr-receive-input"
                    rows={3}
                    value={manualInput}
                    onChange={(e) => setManualInput(e.target.value)}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    placeholder="EWA1|... or otpauth-migration://offline?data=..."
                    className="w-full resize-none rounded-xl border border-border-strong bg-subtle px-3.5 py-2.5 font-mono text-xs text-primary focus:border-accent"
                  />
                  <button
                    type="submit"
                    data-testid="qr-receive-submit"
                    className={
                      platform.capabilities.hasLiveQrScanner ||
                      (platform.capabilities.hasTabQrScanner && Boolean(platform.browserTab))
                        ? 'inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover'
                        : 'inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover'
                    }
                  >
                    Add Scanned Payload
                  </button>
                </form>

                {ewaProgress.total > 0 && (
                  <div
                    data-testid="qr-receive-progress"
                    className="rounded-2xl border border-border-subtle bg-subtle p-3.5"
                  >
                    <div className="flex items-center justify-between text-xs font-medium text-primary">
                      <span>
                        {ewaProgress.receivedCount} / {ewaProgress.total} frames received
                      </span>
                      <span className="font-mono text-muted">Session {ewaProgress.sessionId}</span>
                    </div>
                    <div
                      role="progressbar"
                      aria-label="Encrypted QR frames received"
                      aria-valuemin={0}
                      aria-valuemax={ewaProgress.total}
                      aria-valuenow={ewaProgress.receivedCount}
                      className="mt-2 h-2 w-full overflow-hidden rounded-full bg-border-subtle"
                    >
                      <div
                        className="h-full rounded-full bg-accent transition-all"
                        style={{
                          width: `${Math.round((ewaProgress.receivedCount / ewaProgress.total) * 100)}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {migrationProgress.batchSize > 0 && (
                  <div className="space-y-2.5 rounded-2xl border border-border-subtle bg-subtle p-3.5">
                    <p className="text-xs font-medium text-primary">
                      {migrationProgress.receivedCount} of {migrationProgress.batchSize} Google
                      Authenticator QR codes scanned ({migrationProgress.totalAccounts} account(s)
                      ready)
                    </p>
                    <SkippedMigrationNotice skipped={migrationProgress.skipped} />
                    {migrationProgress.totalAccounts > 0 &&
                      migrationProgress.receivedCount < migrationProgress.batchSize && (
                        <button
                          type="button"
                          data-testid="qr-import-partial-migration"
                          onClick={handleImportPartialMigration}
                          className="inline-flex min-h-[38px] items-center rounded-xl border border-border-strong bg-surface px-3 text-xs font-medium text-primary hover:bg-subtle-hover"
                        >
                          Import {migrationProgress.totalAccounts} scanned account(s) now
                        </button>
                      )}
                  </div>
                )}

                {receiveInfo && (
                  <p
                    role="status"
                    aria-live="polite"
                    className="rounded-xl border border-border-subtle bg-subtle px-3 py-2 text-xs text-secondary"
                  >
                    {receiveInfo}
                  </p>
                )}

                {receiveError && (
                  <div
                    role="alert"
                    data-testid="qr-receive-error"
                    className="space-y-2 rounded-xl border border-danger-border bg-danger-subtle px-3 py-2.5 text-xs text-danger-text"
                  >
                    <div className="flex items-start gap-2">
                      <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>{receiveError}</span>
                    </div>
                    {hasSessionMismatch && (
                      <button
                        type="button"
                        data-testid="qr-reset-transfer"
                        onClick={clearReceiveState}
                        className="inline-flex min-h-[34px] items-center rounded-lg border border-danger-border bg-surface px-3 text-xs font-medium text-danger-text hover:bg-subtle"
                      >
                        Reset &amp; Start New Transfer
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {receiveStage === 'unlock' && (
              <form onSubmit={(e) => void handleDecryptTransfer(e)} className="space-y-4">
                <p className="text-sm text-secondary">
                  All {ewaProgress.total} encrypted frame(s) received. Enter the transfer code or
                  passphrase shown on the sending device.
                </p>

                <div
                  role="group"
                  aria-label="Receive secret type"
                  className="grid grid-cols-2 gap-1 rounded-xl border border-border-subtle bg-subtle p-1"
                >
                  <button
                    type="button"
                    aria-pressed={!receiveUseCustomPassphrase}
                    disabled={isDecrypting}
                    onClick={() => {
                      setReceiveUseCustomPassphrase(false);
                      setReceiveError(null);
                    }}
                    className={`min-h-[36px] rounded-lg text-xs font-medium transition-colors disabled:opacity-50 ${
                      !receiveUseCustomPassphrase
                        ? 'bg-surface text-primary'
                        : 'text-secondary hover:text-primary'
                    }`}
                  >
                    Transfer Code
                  </button>
                  <button
                    type="button"
                    aria-pressed={receiveUseCustomPassphrase}
                    disabled={isDecrypting}
                    onClick={() => {
                      setReceiveUseCustomPassphrase(true);
                      setReceiveError(null);
                    }}
                    className={`min-h-[36px] rounded-lg text-xs font-medium transition-colors disabled:opacity-50 ${
                      receiveUseCustomPassphrase
                        ? 'bg-surface text-primary'
                        : 'text-secondary hover:text-primary'
                    }`}
                  >
                    Custom Passphrase
                  </button>
                </div>

                <div>
                  <label
                    htmlFor="qr-receive-code"
                    className="block text-xs font-medium text-secondary"
                  >
                    {receiveUseCustomPassphrase
                      ? 'Custom Passphrase'
                      : 'Transfer Code (XXXX-XXXX-XXXX)'}
                  </label>
                  <div className="relative mt-1.5">
                    <input
                      ref={receiveCodeInputRef}
                      id="qr-receive-code"
                      data-testid="qr-receive-code"
                      type={showReceiveCode ? 'text' : 'password'}
                      value={receiveCode}
                      onChange={(e) => setReceiveCode(e.target.value)}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder={
                        receiveUseCustomPassphrase ? 'Enter passphrase' : 'XXXX-XXXX-XXXX'
                      }
                      className="h-11 w-full rounded-xl border border-border-strong bg-subtle px-3.5 pr-11 text-sm text-primary focus:border-accent"
                    />
                    <button
                      type="button"
                      onClick={() => setShowReceiveCode((prev) => !prev)}
                      aria-label={showReceiveCode ? 'Hide code' : 'Show code'}
                      className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-secondary hover:text-primary"
                    >
                      {showReceiveCode ? (
                        <EyeOffIcon className="h-4 w-4" />
                      ) : (
                        <EyeIcon className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>

                {receiveError && (
                  <div
                    role="alert"
                    data-testid="qr-receive-error"
                    className="flex items-start gap-2 rounded-xl border border-danger-border bg-danger-subtle px-3 py-2 text-xs text-danger-text"
                  >
                    <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{receiveError}</span>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2.5">
                  <button
                    type="button"
                    onClick={clearReceiveState}
                    className="inline-flex min-h-[44px] items-center rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isDecrypting}
                    data-testid="qr-decrypt-button"
                    className="inline-flex min-h-[44px] items-center rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                  >
                    {isDecrypting ? 'Decrypting...' : 'Decrypt & Preview'}
                  </button>
                </div>
              </form>
            )}

            {receiveStage === 'conflicts' && analysis && (
              <div className="space-y-4">
                <SkippedMigrationNotice skipped={migrationProgress.skipped} />

                {analysis.conflicts.length > 0 ? (
                  <ConflictDialog
                    analysis={analysis}
                    existingAccounts={accounts}
                    resolutions={resolutions}
                    onChangeResolution={(idx, action) => {
                      setResolutions((prev) => {
                        const next = new Map(prev);
                        next.set(idx, action);
                        return next;
                      });
                    }}
                    onApplyAll={(action) => {
                      const next = new Map<number, ConflictResolutionAction>();
                      for (const c of analysis.conflicts) {
                        next.set(c.importIndex, action);
                      }
                      setResolutions(next);
                    }}
                    onCancel={clearReceiveState}
                    onConfirm={() => void handleConfirmImport()}
                    isCommitting={isCommitting}
                  />
                ) : analysis.nonConflicting.length === 0 ? (
                  <div className="space-y-4">
                    <p className="text-sm text-secondary">
                      This transfer contains no accounts to import.
                    </p>
                    <div className="flex items-center justify-end border-t border-border-subtle pt-3">
                      <button
                        type="button"
                        onClick={handleClose}
                        className="inline-flex min-h-[44px] items-center rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-4">
                    <p className="text-sm text-secondary">
                      Ready to import{' '}
                      <strong className="text-primary">{analysis.nonConflicting.length}</strong> new
                      account(s) with no conflicts.
                    </p>
                    <div className="flex items-center justify-end gap-2.5 border-t border-border-subtle pt-3">
                      <button
                        type="button"
                        disabled={isCommitting}
                        onClick={clearReceiveState}
                        className="inline-flex min-h-[44px] items-center rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover disabled:opacity-50"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleConfirmImport()}
                        disabled={isCommitting}
                        data-testid="confirm-import"
                        className="inline-flex min-h-[44px] items-center rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                      >
                        {isCommitting ? 'Importing...' : 'Confirm Import'}
                      </button>
                    </div>
                  </div>
                )}

                {receiveError && (
                  <div
                    role="alert"
                    data-testid="qr-receive-error"
                    className="flex items-center gap-2 rounded-xl border border-danger-border bg-danger-subtle px-3 py-2 text-xs text-danger-text"
                  >
                    <AlertIcon className="h-4 w-4 shrink-0" />
                    <span>{receiveError}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
