import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CoreError,
  type ConflictResolutionAction,
  type ImportAnalysis,
  type ImportSummary,
} from '@everywhere-auth/core';
import type { PickedFile } from '@everywhere-auth/platform';
import { usePlatform } from '../context/PlatformContext.js';
import { useVault } from '../context/VaultContext.js';
import { ConflictDialog } from './ConflictDialog.js';
import { AlertIcon, CloseIcon, EyeIcon, EyeOffIcon, UploadIcon } from './Icons.js';
import { Modal } from './Modal.js';

const MAX_IMPORT_FILE_BYTES = 16 * 1024 * 1024;

export interface ImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImported: (summary: ImportSummary) => void;
}

type ImportStep = 'select-file' | 'passphrase' | 'resolve';

export function ImportModal({ isOpen, onClose, onImported }: ImportModalProps) {
  const platform = usePlatform();
  const { accounts, previewImport, commitImport } = useVault();

  const [step, setStep] = useState<ImportStep>('select-file');
  const [selectedFile, setSelectedFile] = useState<PickedFile | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<ImportAnalysis | null>(null);
  const [resolutions, setResolutions] = useState<Map<number, ConflictResolutionAction>>(new Map());
  const passphraseInputRef = useRef<HTMLInputElement>(null);

  const sessionIdRef = useRef(0);
  const selectedFileRef = useRef<PickedFile | null>(null);
  selectedFileRef.current = selectedFile;

  const clearSelectedFileBytes = useCallback(() => {
    if (selectedFileRef.current) {
      selectedFileRef.current.data.fill(0);
      selectedFileRef.current = null;
    }
    setSelectedFile(null);
  }, []);

  const clearAllState = useCallback(() => {
    sessionIdRef.current += 1;
    clearSelectedFileBytes();
    setStep('select-file');
    setPassphrase('');
    setShowPassphrase(false);
    setIsDecrypting(false);
    setIsCommitting(false);
    setError(null);
    setAnalysis(null);
    setResolutions(new Map());
  }, [clearSelectedFileBytes]);

  useEffect(() => {
    if (!isOpen) {
      clearAllState();
    }
  }, [isOpen, clearAllState]);

  useEffect(() => {
    return () => {
      sessionIdRef.current += 1;
      if (selectedFileRef.current) {
        selectedFileRef.current.data.fill(0);
        selectedFileRef.current = null;
      }
    };
  }, []);

  const resetAndClose = () => {
    clearAllState();
    onClose();
  };

  const handlePickFile = async () => {
    const sessionId = ++sessionIdRef.current;
    setError(null);
    try {
      const picked = await platform.fileIO.pickFile(['.ewa']);
      if (sessionId !== sessionIdRef.current) {
        if (picked) {
          picked.data.fill(0);
        }
        return;
      }
      if (!picked) {
        return;
      }
      if (picked.data.byteLength > MAX_IMPORT_FILE_BYTES) {
        picked.data.fill(0);
        setError('Selected backup file exceeds the 16 MiB size limit.');
        return;
      }
      clearSelectedFileBytes();
      setSelectedFile(picked);
      setPassphrase('');
      setStep('passphrase');
    } catch (err) {
      if (sessionId !== sessionIdRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to read selected backup file.');
    }
  };

  const handleDecrypt = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedFile || !passphrase || isDecrypting) return;
    const sessionId = ++sessionIdRef.current;
    setError(null);
    setIsDecrypting(true);
    try {
      const result = await previewImport(selectedFile.data, passphrase);
      if (sessionId !== sessionIdRef.current) {
        return;
      }
      const initialResolutions = new Map<number, ConflictResolutionAction>();
      for (const conflict of result.conflicts) {
        initialResolutions.set(conflict.importIndex, 'keep_both');
      }
      setPassphrase('');
      setShowPassphrase(false);
      clearSelectedFileBytes();
      setAnalysis(result);
      setResolutions(initialResolutions);
      setStep('resolve');
    } catch (err) {
      if (sessionId !== sessionIdRef.current) {
        return;
      }
      if (
        err instanceof CoreError &&
        (err.code === 'INVALID_PASSPHRASE_OR_CORRUPT_FILE' ||
          err.code === 'UNSUPPORTED_SCHEMA_VERSION')
      ) {
        setError('Incorrect passphrase or corrupted backup file. Please try again or cancel.');
      } else {
        setError(err instanceof Error ? err.message : 'Failed to decrypt backup file.');
      }
      setPassphrase('');
      passphraseInputRef.current?.focus();
    } finally {
      if (sessionId === sessionIdRef.current) {
        setIsDecrypting(false);
      }
    }
  };

  const handleConfirmImport = async () => {
    if (!analysis || isCommitting) return;
    const sessionId = sessionIdRef.current;
    setError(null);
    setIsCommitting(true);
    try {
      const summary = await commitImport(analysis, resolutions);
      if (sessionId !== sessionIdRef.current) return;
      onImported(summary);
      resetAndClose();
    } catch (err) {
      if (sessionId !== sessionIdRef.current) return;
      setError(err instanceof Error ? err.message : 'Failed to import accounts.');
    } finally {
      if (sessionId === sessionIdRef.current) {
        setIsCommitting(false);
      }
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={resetAndClose}
      labelledBy="import-modal-title"
      maxWidthClass="max-w-lg"
      testId="import-modal"
    >
      <div className="p-6">
        <div className="flex items-center justify-between gap-3">
          <h2 id="import-modal-title" className="text-lg font-semibold text-primary">
            {step === 'resolve' && analysis && analysis.conflicts.length > 0
              ? 'Resolve Import Conflicts'
              : 'Import Accounts (.ewa)'}
          </h2>
          <button
            type="button"
            onClick={resetAndClose}
            aria-label="Close import dialog"
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-secondary hover:bg-subtle hover:text-primary"
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-4">
          {step === 'select-file' && (
            <div className="space-y-4">
              <p className="text-sm text-secondary">
                Select an encrypted <code className="font-mono">.ewa</code> backup file to import
                accounts without overwriting your existing vault.
              </p>

              {error && (
                <div
                  role="alert"
                  data-testid="import-error"
                  className="flex items-start gap-2 rounded-xl border border-danger-border bg-danger-subtle p-3 text-xs text-danger-text"
                >
                  <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="button"
                onClick={() => void handlePickFile()}
                data-testid="import-pick-file"
                className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover"
              >
                <UploadIcon className="h-4 w-4" />
                <span>Choose Backup File (.ewa)</span>
              </button>
            </div>
          )}

          {step === 'passphrase' && selectedFile && (
            <form onSubmit={(e) => void handleDecrypt(e)} className="space-y-4">
              <div className="flex items-center justify-between gap-2 rounded-xl border border-border-subtle bg-subtle px-3.5 py-2.5 text-xs text-secondary">
                <span className="truncate">
                  Selected file: <strong className="text-primary">{selectedFile.name}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => void handlePickFile()}
                  className="shrink-0 font-medium text-accent-text hover:underline"
                >
                  Change
                </button>
              </div>

              <div>
                <label
                  htmlFor="ewa-import-passphrase"
                  className="block text-xs font-medium text-secondary"
                >
                  Backup Passphrase
                </label>
                <div className="relative mt-1 flex items-center">
                  <input
                    ref={passphraseInputRef}
                    id="ewa-import-passphrase"
                    type={showPassphrase ? 'text' : 'password'}
                    value={passphrase}
                    onChange={(e) => setPassphrase(e.target.value)}
                    placeholder="Enter backup passphrase"
                    autoFocus
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    data-testid="import-passphrase"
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
              </div>

              {error && (
                <div
                  role="alert"
                  data-testid="import-error"
                  className="flex items-start gap-2 rounded-xl border border-danger-border bg-danger-subtle p-3 text-xs text-danger-text"
                >
                  <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={resetAndClose}
                  data-testid="import-cancel"
                  className="inline-flex min-h-[44px] items-center rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isDecrypting || !passphrase}
                  data-testid="import-decrypt"
                  className="inline-flex min-h-[44px] items-center rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                >
                  {isDecrypting ? 'Decrypting...' : 'Decrypt & Preview'}
                </button>
              </div>
            </form>
          )}

          {step === 'resolve' && analysis && (
            <div className="space-y-4">
              {error && (
                <div
                  role="alert"
                  data-testid="import-error"
                  className="flex items-start gap-2 rounded-xl border border-danger-border bg-danger-subtle p-3 text-xs text-danger-text"
                >
                  <AlertIcon className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{error}</span>
                </div>
              )}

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
                    for (const conflict of analysis.conflicts) {
                      next.set(conflict.importIndex, action);
                    }
                    setResolutions(next);
                  }}
                  onCancel={resetAndClose}
                  onConfirm={() => void handleConfirmImport()}
                  isCommitting={isCommitting}
                />
              ) : analysis.nonConflicting.length === 0 ? (
                <div className="space-y-4">
                  <p className="text-sm text-secondary">
                    This backup contains no accounts to import.
                  </p>
                  <div className="flex items-center justify-end gap-2.5 pt-2">
                    <button
                      type="button"
                      onClick={resetAndClose}
                      className="inline-flex min-h-[44px] items-center rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover"
                    >
                      Close
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <p className="text-sm text-secondary">
                    Ready to add{' '}
                    <strong className="text-primary">{analysis.nonConflicting.length}</strong>{' '}
                    {analysis.nonConflicting.length === 1 ? 'account' : 'accounts'} to your vault.
                    No conflicts detected.
                  </p>
                  <div className="flex items-center justify-end gap-2.5 pt-2">
                    <button
                      type="button"
                      onClick={resetAndClose}
                      className="inline-flex min-h-[44px] items-center rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover"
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
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
