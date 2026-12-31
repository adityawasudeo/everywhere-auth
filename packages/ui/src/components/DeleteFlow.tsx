import { useEffect, useState } from 'react';
import { matchBrand, pickContrastingForeground, type AccountRecord } from '@everywhere-auth/core';
import { useVault } from '../context/VaultContext.js';
import { AlertIcon, CloseIcon, TrashIcon } from './Icons.js';
import { Modal } from './Modal.js';
import { ServiceIcon } from './ServiceIcon.js';

export interface DeleteFlowProps {
  isOpen: boolean;
  initialTarget?: AccountRecord | null;
  onClose: () => void;
  onDeleted: (displayName: string) => void;
}

type DeleteStep = 'select' | 'confirm-1' | 'confirm-2';

export function DeleteFlow({ isOpen, initialTarget = null, onClose, onDeleted }: DeleteFlowProps) {
  const { accounts, deleteAccount } = useVault();
  const [step, setStep] = useState<DeleteStep>('select');
  const [target, setTarget] = useState<AccountRecord | null>(null);
  const [understood, setUnderstood] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setUnderstood(false);
    setIsDeleting(false);
    setError(null);
    if (!isOpen) {
      setTarget(null);
      setStep('select');
      return;
    }
    if (initialTarget) {
      setTarget(initialTarget);
      setStep('confirm-1');
    } else {
      setTarget(null);
      setStep('select');
    }
  }, [isOpen, initialTarget]);

  const handleConfirmDelete = async () => {
    if (!target || !understood || isDeleting) return;
    setError(null);
    setIsDeleting(true);
    try {
      const targetName = target.displayName;
      await deleteAccount(target.id);
      setTarget(null);
      onDeleted(targetName);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete account.');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      labelledBy="delete-flow-title"
      testId="delete-flow-modal"
    >
      <div className="p-6">
        {step === 'select' && (
          <div data-testid="delete-step-select">
            <div className="flex items-center justify-between gap-3">
              <h2 id="delete-flow-title" className="text-lg font-semibold text-primary">
                Delete Accounts
              </h2>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close delete dialog"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-secondary hover:bg-subtle hover:text-primary"
              >
                <CloseIcon className="h-5 w-5" />
              </button>
            </div>

            {accounts.length === 0 ? (
              <p className="mt-4 text-sm text-secondary">No accounts available to delete.</p>
            ) : (
              <ul className="mt-4 max-h-80 space-y-2 overflow-y-auto">
                {accounts.map((acc) => {
                  const brand = matchBrand({
                    brandSlug: acc.brandSlug,
                    issuer: acc.issuer,
                    accountId: acc.accountId,
                    displayName: acc.displayName,
                  });
                  const bg = acc.customColor ?? brand.backgroundColor;
                  const fg = acc.customColor
                    ? pickContrastingForeground(acc.customColor)
                    : brand.foregroundColor;

                  return (
                    <li
                      key={acc.id}
                      className="flex items-center justify-between gap-3 rounded-xl border border-border-subtle bg-subtle p-3"
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <span
                          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                          style={{
                            backgroundColor: bg,
                            color: fg,
                          }}
                        >
                          <ServiceIcon
                            svgPath={brand.svgPath}
                            monogram={brand.monogram}
                            foregroundColor={fg}
                            size="sm"
                            showBadge={false}
                          />
                        </span>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium text-primary">
                            {acc.displayName}
                          </p>
                          {acc.accountId && (
                            <p className="truncate text-xs text-secondary">{acc.accountId}</p>
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setTarget(acc);
                          setUnderstood(false);
                          setError(null);
                          setStep('confirm-1');
                        }}
                        aria-label={`Delete ${acc.displayName}`}
                        data-testid={`select-delete-${acc.id}`}
                        className="inline-flex min-h-[36px] shrink-0 items-center gap-1 rounded-lg border border-danger-border bg-danger-subtle px-3 text-xs font-medium text-danger-text hover:opacity-90"
                      >
                        <TrashIcon className="h-3.5 w-3.5" />
                        <span>Delete</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}

        {step === 'confirm-1' && target && (
          <div data-testid="delete-step-1" className="space-y-4">
            <div className="flex items-center justify-between gap-3">
              <h2 id="delete-flow-title" className="text-lg font-semibold text-primary">
                Delete Account?
              </h2>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close delete dialog"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-secondary hover:bg-subtle hover:text-primary"
              >
                <CloseIcon className="h-5 w-5" />
              </button>
            </div>

            <p className="text-sm text-secondary">
              Are you sure you want to delete{' '}
              <strong className="text-primary">{target.displayName}</strong>
              {target.accountId ? ` (${target.accountId})` : ''}?
            </p>

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={onClose}
                data-testid="delete-cancel-1"
                className="inline-flex min-h-[44px] items-center rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => setStep('confirm-2')}
                data-testid="delete-continue-1"
                className="inline-flex min-h-[44px] items-center rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover"
              >
                Continue
              </button>
            </div>
          </div>
        )}

        {step === 'confirm-2' && target && (
          <div data-testid="delete-step-2" className="space-y-4">
            <div className="flex items-center gap-2.5 text-danger-text">
              <AlertIcon className="h-5 w-5 shrink-0" />
              <h2 id="delete-flow-title" className="text-lg font-semibold">
                Permanently Delete Account?
              </h2>
            </div>

            <div className="rounded-xl border border-danger-border bg-danger-subtle p-4 text-sm text-danger-text">
              Deleting <strong>{target.displayName}</strong>
              {target.accountId ? ` (${target.accountId})` : ''} permanently removes its 2FA secret
              from this device. Make sure you have disabled 2FA on this service or saved an
              encrypted backup.
            </div>

            <label className="flex cursor-pointer items-start gap-2.5 text-sm text-primary">
              <input
                type="checkbox"
                checked={understood}
                onChange={(e) => setUnderstood(e.target.checked)}
                data-testid="delete-confirm-checkbox"
                className="mt-0.5 h-4 w-4 rounded border-border-strong accent-danger"
              />
              <span>I understand I could lose access to this account</span>
            </label>

            {error && (
              <p role="alert" className="text-xs font-medium text-danger-text">
                {error}
              </p>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={onClose}
                data-testid="delete-cancel-2"
                className="inline-flex min-h-[44px] items-center rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDelete()}
                disabled={!understood || isDeleting}
                data-testid="delete-confirm-final"
                className="inline-flex min-h-[44px] items-center rounded-xl bg-danger px-4 text-sm font-medium text-danger-fg hover:bg-danger-hover disabled:opacity-50"
              >
                {isDeleting ? 'Deleting...' : 'Permanently Delete'}
              </button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
