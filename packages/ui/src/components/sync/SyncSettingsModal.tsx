import { useEffect, useRef, useState } from 'react';
import { useSync } from '../../context/SyncContext.js';
import { AlertIcon, CloseIcon, KeyIcon, QrCodeIcon, RefreshIcon, ShieldIcon } from '../Icons.js';
import { Modal } from '../Modal.js';
import { RecoveryKeyModal } from './RecoveryKeyModal.js';

export interface SyncSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenPair: (mode: 'host' | 'join') => void;
  onNotify: (message: string) => void;
}

function formatLastSynced(iso: string | null): string {
  if (!iso) return 'Never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'Unknown';
  return date.toLocaleString();
}

export function SyncSettingsModal({
  isOpen,
  onClose,
  onOpenPair,
  onNotify,
}: SyncSettingsModalProps) {
  const {
    isEnabled,
    status,
    serverUrl,
    defaultSyncServerUrl,
    lastSyncedAt,
    pendingCount,
    lastError,
    enableSync,
    syncNow,
    exportRecoveryKey,
    rotateSyncKey,
    disableSync,
  } = useSync();

  const [urlInput, setUrlInput] = useState(defaultSyncServerUrl ?? '');
  const [actionBusy, setActionBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [revealKey, setRevealKey] = useState<{ key: string; mode: 'setup' | 'view' } | null>(null);
  const [confirmReveal, setConfirmReveal] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [rotateAck, setRotateAck] = useState(false);
  const [confirmDisable, setConfirmDisable] = useState(false);

  const mountedRef = useRef(true);
  const openEpochRef = useRef(0);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      openEpochRef.current += 1;
      setRevealKey(null);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) {
      openEpochRef.current += 1;
      wasOpenRef.current = false;
      setRevealKey(null);
      setConfirmReveal(false);
      setConfirmRotate(false);
      setRotateAck(false);
      setConfirmDisable(false);
      setFormError(null);
      setActionBusy(false);
    } else if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      if (!isEnabled) {
        setUrlInput(defaultSyncServerUrl ?? '');
      }
    }
  }, [isOpen, isEnabled, defaultSyncServerUrl]);

  const handleEnable = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = urlInput.trim();
    if (!trimmed) {
      setFormError('Enter your sync server URL (e.g., https://sync.example.com).');
      return;
    }
    const epoch = openEpochRef.current;
    setActionBusy(true);
    setFormError(null);
    try {
      const { recoveryKey } = await enableSync(trimmed);
      if (!mountedRef.current || epoch !== openEpochRef.current) return;
      setRevealKey({ key: recoveryKey, mode: 'setup' });
    } catch (err) {
      if (!mountedRef.current || epoch !== openEpochRef.current) return;
      setFormError(err instanceof Error ? err.message : 'Failed to enable sync');
    } finally {
      if (mountedRef.current && epoch === openEpochRef.current) {
        setActionBusy(false);
      }
    }
  };

  const handleSyncNow = async () => {
    const epoch = openEpochRef.current;
    setActionBusy(true);
    setFormError(null);
    try {
      const res = await syncNow();
      if (!mountedRef.current || epoch !== openEpochRef.current) return;
      if (res) {
        onNotify('Vault synced');
      }
    } finally {
      if (mountedRef.current && epoch === openEpochRef.current) {
        setActionBusy(false);
      }
    }
  };

  const handleViewRecoveryKey = async () => {
    const epoch = openEpochRef.current;
    setActionBusy(true);
    setFormError(null);
    try {
      const key = await exportRecoveryKey();
      if (!mountedRef.current || epoch !== openEpochRef.current) return;
      setConfirmReveal(false);
      setRevealKey({ key, mode: 'view' });
    } catch (err) {
      if (!mountedRef.current || epoch !== openEpochRef.current) return;
      setFormError(err instanceof Error ? err.message : 'Failed to export recovery key');
    } finally {
      if (mountedRef.current && epoch === openEpochRef.current) {
        setActionBusy(false);
      }
    }
  };

  const handleRotateKey = async () => {
    const epoch = openEpochRef.current;
    setActionBusy(true);
    setFormError(null);
    try {
      const { recoveryKey } = await rotateSyncKey();
      if (!mountedRef.current || epoch !== openEpochRef.current) return;
      setConfirmRotate(false);
      setRotateAck(false);
      setRevealKey({ key: recoveryKey, mode: 'setup' });
      onNotify('Sync key rotated. Other devices must re-pair.');
    } catch (err) {
      if (!mountedRef.current || epoch !== openEpochRef.current) return;
      setFormError(err instanceof Error ? err.message : 'Failed to rotate sync key');
    } finally {
      if (mountedRef.current && epoch === openEpochRef.current) {
        setActionBusy(false);
      }
    }
  };

  const handleDisable = async (deleteRemote: boolean) => {
    const epoch = openEpochRef.current;
    setActionBusy(true);
    setFormError(null);
    try {
      await disableSync({ deleteRemote });
      if (!mountedRef.current || epoch !== openEpochRef.current) return;
      setConfirmDisable(false);
      onNotify(deleteRemote ? 'Remote vault deleted & sync disabled' : 'Sync disabled');
    } catch (err) {
      if (!mountedRef.current || epoch !== openEpochRef.current) return;
      setFormError(err instanceof Error ? err.message : 'Failed to disable sync');
    } finally {
      if (mountedRef.current && epoch === openEpochRef.current) {
        setActionBusy(false);
      }
    }
  };

  if (revealKey) {
    return (
      <RecoveryKeyModal
        isOpen={isOpen}
        recoveryKey={revealKey.key}
        mode={revealKey.mode}
        onClose={() => setRevealKey(null)}
        onNotify={onNotify}
      />
    );
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      labelledBy="sync-settings-title"
      variant="sheet"
      testId="sync-settings-modal"
    >
      <div className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-subtle text-accent-text">
              <ShieldIcon className="h-5 w-5" />
            </span>
            <div>
              <h2 id="sync-settings-title" className="text-lg font-semibold text-primary">
                Zero-Knowledge Sync
              </h2>
              <p className="text-xs text-muted">
                {isEnabled ? 'End-to-end encrypted sync active' : 'Optional · Off by default'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sync settings"
            data-testid="sync-settings-close"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-secondary hover:bg-subtle hover:text-primary"
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>

        {(formError || (isEnabled && lastError)) && (
          <div
            role="alert"
            data-testid="sync-settings-error"
            className="mt-4 flex items-start gap-2 rounded-xl border border-danger-border bg-danger-subtle p-3 text-xs text-danger-text"
          >
            <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{formError ?? (isEnabled ? lastError : null)}</span>
          </div>
        )}

        {!isEnabled ? (
          <div className="mt-4 space-y-4">
            <p className="text-sm leading-relaxed text-secondary">
              Sync your accounts across devices using end-to-end encryption. Every record is
              encrypted on your device before upload — the sync server only stores opaque
              ciphertext.
            </p>

            <form className="space-y-3" onSubmit={(e) => void handleEnable(e)}>
              <div>
                <label htmlFor="ewa-sync-server-url" className="text-xs font-medium text-secondary">
                  Sync Server URL
                </label>
                <input
                  id="ewa-sync-server-url"
                  type="url"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="https://sync.example.com"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  data-testid="sync-server-url-input"
                  className="mt-1 h-10 w-full rounded-xl border border-border-subtle bg-subtle px-3 text-sm text-primary placeholder:text-muted focus:border-accent"
                />
                <p className="mt-1 text-xs text-muted">
                  Requires HTTPS (or localhost for local development).
                </p>
              </div>

              <button
                type="submit"
                disabled={actionBusy}
                data-testid="enable-sync-button"
                className="inline-flex min-h-[44px] w-full items-center justify-center rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
              >
                {actionBusy ? 'Enabling Sync...' : 'Enable Sync on This Device'}
              </button>
            </form>

            <div className="relative flex items-center py-1">
              <div className="flex-1 border-t border-border-subtle" />
              <span className="px-3 text-xs text-muted">or</span>
              <div className="flex-1 border-t border-border-subtle" />
            </div>

            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenPair('join');
              }}
              data-testid="open-pair-join-button"
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover"
            >
              <QrCodeIcon className="h-4 w-4" />
              <span>Pair with Existing Device</span>
            </button>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            <div className="space-y-2 rounded-2xl border border-border-subtle bg-subtle p-3.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-secondary">Server</span>
                <span className="truncate font-mono text-primary" data-testid="sync-active-server">
                  {serverUrl}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-secondary">Status</span>
                <span
                  className="font-medium capitalize text-primary"
                  data-testid="sync-active-status"
                >
                  {status === 'auth_error' ? 'Auth Required' : status}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="text-secondary">Last Synced</span>
                <span className="text-primary">{formatLastSynced(lastSyncedAt)}</span>
              </div>
              {pendingCount > 0 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-secondary">Pending Changes</span>
                  <span className="font-medium text-warning-text">{pendingCount}</span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                disabled={actionBusy || status === 'syncing'}
                onClick={() => void handleSyncNow()}
                data-testid="sync-now-button"
                className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
              >
                <RefreshIcon className={`h-4 w-4 ${status === 'syncing' ? 'animate-spin' : ''}`} />
                <span>{status === 'syncing' ? 'Syncing...' : 'Sync Now'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenPair('host');
                }}
                data-testid="open-pair-host-button"
                className="inline-flex min-h-[42px] items-center justify-center gap-2 rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover"
              >
                <QrCodeIcon className="h-4 w-4" />
                <span>Pair New Device</span>
              </button>
            </div>

            <div className="space-y-2 border-t border-border-subtle pt-3">
              {!confirmReveal ? (
                <button
                  type="button"
                  onClick={() => setConfirmReveal(true)}
                  data-testid="view-recovery-key-button"
                  className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-border-subtle bg-subtle px-3 text-xs font-medium text-primary hover:bg-subtle-hover"
                >
                  <KeyIcon className="h-4 w-4" />
                  <span>View Recovery Key</span>
                </button>
              ) : (
                <div className="space-y-2 rounded-xl border border-warning-border bg-warning-subtle p-3 text-xs text-warning-text">
                  <p>Anyone with your Recovery Key can decrypt your synced vault.</p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setConfirmReveal(false)}
                      className="inline-flex min-h-[36px] flex-1 items-center justify-center rounded-lg border border-warning-border bg-surface px-3 font-medium text-primary hover:bg-subtle"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleViewRecoveryKey()}
                      data-testid="confirm-view-recovery-key"
                      className="inline-flex min-h-[36px] flex-1 items-center justify-center rounded-lg bg-accent px-3 font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                    >
                      Reveal Key
                    </button>
                  </div>
                </div>
              )}

              {!confirmRotate ? (
                <button
                  type="button"
                  onClick={() => {
                    setConfirmRotate(true);
                    setRotateAck(false);
                  }}
                  data-testid="rotate-sync-key-button"
                  className="inline-flex min-h-[40px] w-full items-center justify-center rounded-xl border border-border-subtle bg-subtle px-3 text-xs font-medium text-primary hover:bg-subtle-hover"
                >
                  Rotate Sync Key &amp; Revoke Other Devices
                </button>
              ) : (
                <div
                  data-testid="rotate-confirm-box"
                  className="space-y-2.5 rounded-xl border border-danger-border bg-danger-subtle p-3 text-xs text-danger-text"
                >
                  <p>
                    Rotating your sync key re-encrypts the remote vault with a new key. All other
                    paired devices will lose access and must re-pair.
                  </p>
                  <label className="flex cursor-pointer items-start gap-2 text-primary">
                    <input
                      type="checkbox"
                      checked={rotateAck}
                      onChange={(e) => setRotateAck(e.target.checked)}
                      data-testid="rotate-confirm-checkbox"
                      className="mt-0.5 h-4 w-4 rounded border-border-strong accent-danger"
                    />
                    <span>I understand other devices will be revoked immediately.</span>
                  </label>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmRotate(false);
                        setRotateAck(false);
                      }}
                      className="inline-flex min-h-[36px] flex-1 items-center justify-center rounded-lg border border-border-strong bg-surface px-3 font-medium text-primary hover:bg-subtle"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy || !rotateAck}
                      onClick={() => void handleRotateKey()}
                      data-testid="confirm-rotate-sync-key"
                      className="inline-flex min-h-[36px] flex-1 items-center justify-center rounded-lg bg-danger px-3 font-medium text-danger-fg hover:bg-danger-hover disabled:opacity-50"
                    >
                      Rotate Key
                    </button>
                  </div>
                </div>
              )}

              {!confirmDisable ? (
                <button
                  type="button"
                  onClick={() => setConfirmDisable(true)}
                  data-testid="disable-sync-button"
                  className="inline-flex min-h-[40px] w-full items-center justify-center rounded-xl border border-danger-border bg-danger-subtle px-3 text-xs font-medium text-danger-text hover:opacity-90"
                >
                  Disable Sync
                </button>
              ) : (
                <div
                  data-testid="disable-confirm-box"
                  className="space-y-2 rounded-xl border border-danger-border bg-danger-subtle p-3 text-xs text-danger-text"
                >
                  <p>Disconnect only this device, or also delete your encrypted remote vault?</p>
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleDisable(false)}
                      data-testid="confirm-disable-local"
                      className="inline-flex min-h-[36px] flex-1 items-center justify-center rounded-lg border border-border-strong bg-surface px-3 font-medium text-primary hover:bg-subtle disabled:opacity-50"
                    >
                      Disconnect Only
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleDisable(true)}
                      data-testid="confirm-disable-delete-remote"
                      className="inline-flex min-h-[36px] flex-1 items-center justify-center rounded-lg bg-danger px-3 font-medium text-danger-fg hover:bg-danger-hover disabled:opacity-50"
                    >
                      Delete Remote
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setConfirmDisable(false)}
                    className="w-full text-center text-xs text-secondary hover:underline"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
