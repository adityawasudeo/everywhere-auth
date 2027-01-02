import { useEffect, useState } from 'react';
import { usePlatform } from '../../context/PlatformContext.js';
import { AlertIcon, CheckIcon, CloseIcon, CopyIcon, ShieldIcon } from '../Icons.js';
import { Modal } from '../Modal.js';

export interface RecoveryKeyModalProps {
  isOpen: boolean;
  recoveryKey: string;
  mode: 'setup' | 'view';
  title?: string;
  onClose: () => void;
  onNotify?: (message: string) => void;
}

export function RecoveryKeyModal({
  isOpen,
  recoveryKey,
  mode,
  title,
  onClose,
  onNotify,
}: RecoveryKeyModalProps) {
  const platform = usePlatform();
  const [confirmed, setConfirmed] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setConfirmed(false);
    setCopied(false);
    return () => {
      setConfirmed(false);
      setCopied(false);
    };
  }, [isOpen, recoveryKey]);

  const canDismiss = mode !== 'setup' || confirmed;
  const handleDismiss = () => {
    if (canDismiss) {
      onClose();
    }
  };

  const handleCopy = async () => {
    try {
      await platform.clipboard.copySensitive(recoveryKey, 30_000);
      setCopied(true);
      onNotify?.('Recovery key copied to clipboard');
    } catch {
      setCopied(false);
    }
  };

  const resolvedTitle =
    title ?? (mode === 'setup' ? 'Save Your Recovery Key' : 'Sync Recovery Key');

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleDismiss}
      labelledBy="recovery-key-modal-title"
      variant="sheet"
      testId="recovery-key-modal"
    >
      <div className="p-5 sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-subtle text-accent-text">
              <ShieldIcon className="h-5 w-5" />
            </span>
            <div>
              <h2 id="recovery-key-modal-title" className="text-lg font-semibold text-primary">
                {resolvedTitle}
              </h2>
              <p className="text-xs text-muted">Zero-knowledge encryption key</p>
            </div>
          </div>
          {canDismiss && (
            <button
              type="button"
              onClick={handleDismiss}
              aria-label="Close recovery key modal"
              data-testid="recovery-key-close"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-secondary hover:bg-subtle hover:text-primary"
            >
              <CloseIcon className="h-5 w-5" />
            </button>
          )}
        </div>

        <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-warning-border bg-warning-subtle p-3 text-xs leading-relaxed text-warning-text">
          <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            This key decrypts your synced vault. Save it offline in a password manager or printed
            backup. Your sync server never sees this key and cannot recover it for you.
          </p>
        </div>

        <div className="mt-4">
          <label htmlFor="ewa-recovery-key-display" className="text-xs font-medium text-secondary">
            Recovery Key
          </label>
          <textarea
            id="ewa-recovery-key-display"
            readOnly
            value={recoveryKey}
            rows={4}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            data-testid="recovery-key-value"
            className="mt-1.5 w-full resize-none rounded-xl border border-border-strong bg-subtle p-3 font-mono text-xs leading-relaxed break-all text-primary select-all"
          />
        </div>

        <div className="mt-3">
          <button
            type="button"
            onClick={() => void handleCopy()}
            data-testid="recovery-key-copy"
            className="inline-flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover"
          >
            {copied ? (
              <>
                <CheckIcon className="h-4 w-4 text-success-text" />
                <span>Copied Recovery Key</span>
              </>
            ) : (
              <>
                <CopyIcon className="h-4 w-4" />
                <span>Copy Recovery Key</span>
              </>
            )}
          </button>
        </div>

        {mode === 'setup' && (
          <label className="mt-4 flex cursor-pointer items-start gap-2.5 rounded-xl border border-border-subtle bg-subtle p-3 text-xs text-primary">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
              data-testid="recovery-key-confirm-checkbox"
              className="mt-0.5 h-4 w-4 rounded border-border-strong accent-accent"
            />
            <span>I have saved my Recovery Key in a safe place.</span>
          </label>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            disabled={mode === 'setup' && !confirmed}
            onClick={onClose}
            data-testid="recovery-key-done"
            className="inline-flex min-h-[42px] w-full items-center justify-center rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {mode === 'setup' ? 'Continue' : 'Done'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
