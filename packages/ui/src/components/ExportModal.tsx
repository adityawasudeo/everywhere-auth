import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { MIN_EXPORT_PASSPHRASE_LENGTH } from '@everywhere-auth/core';
import { useClock } from '../context/ClockContext.js';
import { usePlatform } from '../context/PlatformContext.js';
import { useVault } from '../context/VaultContext.js';
import { CheckIcon, CloseIcon, DownloadIcon, EyeIcon, EyeOffIcon } from './Icons.js';
import { Modal } from './Modal.js';

export interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onExported?: () => void;
}

interface StrengthResult {
  label: 'Too short' | 'Fair' | 'Good' | 'Strong';
  bars: number;
  barClass: string;
  textClass: string;
}

function evaluatePassphraseStrength(passphrase: string): StrengthResult {
  if (passphrase.length < MIN_EXPORT_PASSPHRASE_LENGTH || !passphrase.trim()) {
    return {
      label: 'Too short',
      bars: 1,
      barClass: 'bg-danger',
      textClass: 'text-danger-text',
    };
  }
  let classes = 0;
  if (/[a-z]/.test(passphrase)) classes += 1;
  if (/[A-Z]/.test(passphrase)) classes += 1;
  if (/[0-9]/.test(passphrase)) classes += 1;
  if (/[^a-zA-Z0-9]/.test(passphrase)) classes += 1;

  if (passphrase.length >= 14 && classes >= 3) {
    return {
      label: 'Strong',
      bars: 4,
      barClass: 'bg-success',
      textClass: 'text-success-text',
    };
  }
  if (passphrase.length >= 10 && classes >= 2) {
    return {
      label: 'Good',
      bars: 3,
      barClass: 'bg-accent',
      textClass: 'text-accent-text',
    };
  }
  return {
    label: 'Fair',
    bars: 2,
    barClass: 'bg-warning',
    textClass: 'text-warning-text',
  };
}

export function ExportModal({ isOpen, onClose, onExported }: ExportModalProps) {
  const platform = usePlatform();
  const { clock } = useClock();
  const { accounts, exportEncrypted } = useVault();

  const [passphrase, setPassphrase] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedBytes, setSavedBytes] = useState<Uint8Array | null>(null);
  const [savedFilename, setSavedFilename] = useState('');

  const sessionIdRef = useRef(0);
  const savedBytesRef = useRef<Uint8Array | null>(null);
  savedBytesRef.current = savedBytes;

  const strength = useMemo(() => evaluatePassphraseStrength(passphrase), [passphrase]);
  const validPassphrase =
    passphrase.length >= MIN_EXPORT_PASSPHRASE_LENGTH && passphrase.trim().length > 0;
  const matches = passphrase === confirm;

  const clearSensitiveState = useCallback(() => {
    sessionIdRef.current += 1;
    if (savedBytesRef.current) {
      savedBytesRef.current.fill(0);
      savedBytesRef.current = null;
    }
    setPassphrase('');
    setConfirm('');
    setShowPassphrase(false);
    setIsExporting(false);
    setError(null);
    setSavedBytes(null);
    setSavedFilename('');
  }, []);

  useEffect(() => {
    if (!isOpen) {
      clearSensitiveState();
    }
  }, [isOpen, clearSensitiveState]);

  useEffect(() => {
    return () => {
      sessionIdRef.current += 1;
      if (savedBytesRef.current) {
        savedBytesRef.current.fill(0);
        savedBytesRef.current = null;
      }
    };
  }, []);

  const resetAndClose = () => {
    clearSensitiveState();
    onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!validPassphrase) {
      setError(`Passphrase must be at least ${MIN_EXPORT_PASSPHRASE_LENGTH} characters.`);
      return;
    }
    if (!matches) {
      setError('Passphrases do not match.');
      return;
    }

    const sessionId = ++sessionIdRef.current;
    setIsExporting(true);
    try {
      const bytes = await exportEncrypted(passphrase);
      if (sessionId !== sessionIdRef.current) {
        bytes.fill(0);
        return;
      }
      const yyyyMmDd = new Date(clock.now()).toISOString().slice(0, 10);
      const filename = `everywhere-auth-backup-${yyyyMmDd}.ewa`;
      const saved = await platform.fileIO.saveFile(filename, bytes, 'application/octet-stream');
      if (sessionId !== sessionIdRef.current || !saved) {
        bytes.fill(0);
        return;
      }
      setPassphrase('');
      setConfirm('');
      setShowPassphrase(false);
      setSavedBytes(bytes);
      setSavedFilename(filename);
      onExported?.();
    } catch (err) {
      if (sessionId !== sessionIdRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to export encrypted backup');
    } finally {
      if (sessionId === sessionIdRef.current) {
        setIsExporting(false);
      }
    }
  };

  const handleDownloadAgain = async () => {
    if (!savedBytes) return;
    setError(null);
    try {
      await platform.fileIO.saveFile(savedFilename, savedBytes, 'application/octet-stream');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save encrypted backup');
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={resetAndClose}
      labelledBy="export-modal-title"
      testId="export-modal"
    >
      <div className="p-6">
        <div className="flex items-center justify-between gap-3">
          <h2 id="export-modal-title" className="text-lg font-semibold text-primary">
            Export Credentials
          </h2>
          <button
            type="button"
            onClick={resetAndClose}
            aria-label="Close export dialog"
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-secondary hover:bg-subtle hover:text-primary"
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>

        {savedBytes ? (
          <div className="mt-4 space-y-4" data-testid="export-success">
            <div className="flex items-center gap-3 rounded-2xl bg-success-subtle p-4 text-success-text">
              <CheckIcon className="h-5 w-5 shrink-0" />
              <div className="text-sm">
                <p className="font-semibold">Encrypted backup saved</p>
                <p className="text-xs opacity-90">{savedFilename}</p>
              </div>
            </div>

            {error && (
              <p role="alert" data-testid="export-error" className="text-xs text-danger-text">
                {error}
              </p>
            )}

            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => void handleDownloadAgain()}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover"
              >
                <DownloadIcon className="h-4 w-4" />
                <span>Download Again</span>
              </button>
              <button
                type="button"
                onClick={resetAndClose}
                data-testid="export-done-button"
                className="inline-flex min-h-[44px] items-center rounded-xl bg-accent px-5 text-sm font-medium text-accent-fg hover:bg-accent-hover"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="mt-3 space-y-4">
            <p className="text-sm text-secondary">
              Exporting <strong className="text-primary">{accounts.length}</strong>{' '}
              {accounts.length === 1 ? 'account' : 'accounts'} into an Argon2id + AES-256-GCM
              encrypted <code className="font-mono">.ewa</code> file.
            </p>

            <div>
              <label
                htmlFor="ewa-export-passphrase"
                className="block text-xs font-medium text-secondary"
              >
                Backup Passphrase
              </label>
              <div className="relative mt-1 flex items-center">
                <input
                  id="ewa-export-passphrase"
                  type={showPassphrase ? 'text' : 'password'}
                  value={passphrase}
                  onChange={(e) => setPassphrase(e.target.value)}
                  placeholder="At least 8 characters"
                  autoComplete="new-password"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  data-testid="export-passphrase"
                  className="h-10 w-full rounded-xl border border-border-strong bg-subtle pl-3 pr-10 text-sm text-primary placeholder:text-muted focus:border-accent"
                />
                <button
                  type="button"
                  onClick={() => setShowPassphrase((v) => !v)}
                  aria-label={showPassphrase ? 'Hide passphrase' : 'Show passphrase'}
                  className="absolute right-2 inline-flex h-7 w-7 items-center justify-center rounded-lg text-secondary hover:text-primary"
                >
                  {showPassphrase ? (
                    <EyeOffIcon className="h-4 w-4" />
                  ) : (
                    <EyeIcon className="h-4 w-4" />
                  )}
                </button>
              </div>

              {passphrase.length > 0 && (
                <div className="mt-2 space-y-1">
                  <div className="grid grid-cols-4 gap-1.5">
                    {[1, 2, 3, 4].map((idx) => (
                      <div
                        key={idx}
                        className={`h-1.5 rounded-full ${
                          idx <= strength.bars ? strength.barClass : 'bg-subtle-hover'
                        }`}
                      />
                    ))}
                  </div>
                  <p className={`text-xs font-medium ${strength.textClass}`}>
                    Strength: {strength.label}
                  </p>
                </div>
              )}
            </div>

            <div>
              <label
                htmlFor="ewa-export-confirm"
                className="block text-xs font-medium text-secondary"
              >
                Confirm Passphrase
              </label>
              <input
                id="ewa-export-confirm"
                type={showPassphrase ? 'text' : 'password'}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="Re-enter passphrase"
                autoComplete="new-password"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-testid="export-passphrase-confirm"
                className="mt-1 h-10 w-full rounded-xl border border-border-strong bg-subtle px-3 text-sm text-primary placeholder:text-muted focus:border-accent"
              />
              {confirm.length > 0 && !matches && (
                <p
                  role="alert"
                  data-testid="export-mismatch-hint"
                  className="mt-1 text-xs text-danger-text"
                >
                  Passphrases do not match.
                </p>
              )}
            </div>

            {error && (
              <p role="alert" data-testid="export-error" className="text-xs text-danger-text">
                {error}
              </p>
            )}

            <div className="flex flex-col-reverse gap-2.5 pt-2 sm:flex-row sm:items-center sm:justify-end">
              <button
                type="button"
                onClick={resetAndClose}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isExporting || !validPassphrase || !matches}
                data-testid="export-submit"
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
              >
                <DownloadIcon className="h-4 w-4 shrink-0" />
                <span>{isExporting ? 'Encrypting...' : 'Encrypt & Download (.ewa)'}</span>
              </button>
            </div>
          </form>
        )}
      </div>
    </Modal>
  );
}
