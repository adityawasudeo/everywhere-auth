import { useEffect, useRef, useState } from 'react';
import {
  MAX_DISPLAY_NAME_LENGTH,
  matchBrand,
  pickContrastingForeground,
  type AccountRecord,
} from '@everywhere-auth/core';
import { usePlatform } from '../context/PlatformContext.js';
import { useVault } from '../context/VaultContext.js';
import { useOtpCode } from '../hooks/useOtpCode.js';
import { CountdownBar } from './CountdownBar.js';
import { CheckIcon, CloseIcon, CopyIcon, PencilIcon, RefreshIcon, TrashIcon } from './Icons.js';
import { Modal } from './Modal.js';
import { ServiceIcon } from './ServiceIcon.js';

export interface CodeDetailModalProps {
  account: AccountRecord | null;
  onClose: () => void;
  onRequestDelete: (account: AccountRecord) => void;
  onNotify: (text: string) => void;
}

export function CodeDetailModal({
  account,
  onClose,
  onRequestDelete,
  onNotify,
}: CodeDetailModalProps) {
  const platform = usePlatform();
  const { updateAccount, incrementHotpCounter } = useVault();

  const [isEditingName, setIsEditingName] = useState(false);
  const [draftName, setDraftName] = useState('');
  const [isSavingName, setIsSavingName] = useState(false);
  const [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const restoreEditFocusRef = useRef(false);

  const otp = useOtpCode({
    secret: account?.secret ?? '',
    type: account?.type ?? 'totp',
    algorithm: account?.algorithm ?? 'SHA-1',
    digits: account?.digits ?? 6,
    period: account?.period ?? 30,
    counter: account?.counter ?? 0,
    enabled: account !== null,
  });

  useEffect(() => {
    setIsEditingName(false);
    setCopied(false);
    setActionError(null);
  }, [account?.id]);

  useEffect(() => {
    setCopied(false);
  }, [otp.code]);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 3_000);
    return () => clearTimeout(timer);
  }, [copied]);

  useEffect(() => {
    if (isEditingName) {
      nameInputRef.current?.focus();
      nameInputRef.current?.select();
    } else if (restoreEditFocusRef.current) {
      restoreEditFocusRef.current = false;
      editButtonRef.current?.focus();
    }
  }, [isEditingName]);

  if (!account) {
    return null;
  }

  const resolved = matchBrand({
    brandSlug: account.brandSlug,
    issuer: account.issuer,
    accountId: account.accountId,
    displayName: account.displayName,
  });
  const bg = account.customColor ?? resolved.backgroundColor;
  const fg = account.customColor
    ? pickContrastingForeground(account.customColor)
    : resolved.foregroundColor;

  const fallbackName = account.issuer.trim() || account.accountId.trim() || 'Account';

  const handleSaveName = async () => {
    if (isSavingName) return;
    const nextName = draftName.trim() || fallbackName;
    setIsSavingName(true);
    setActionError(null);
    try {
      await updateAccount(account.id, { displayName: nextName });
      restoreEditFocusRef.current = true;
      setIsEditingName(false);
      onNotify('Display name updated');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to update display name');
    } finally {
      setIsSavingName(false);
    }
  };

  const handleCancelEdit = () => {
    setDraftName(account.displayName);
    setActionError(null);
    restoreEditFocusRef.current = true;
    setIsEditingName(false);
  };

  const handleCopy = async () => {
    if (!otp.code) return;
    setActionError(null);
    try {
      await platform.clipboard.copySensitive(otp.code, 30_000);
      setCopied(true);
    } catch {
      setActionError('Unable to copy code to clipboard.');
    }
  };

  const handleNextHotp = async () => {
    setActionError(null);
    try {
      await incrementHotpCounter(account.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Failed to generate next code');
    }
  };

  return (
    <Modal
      isOpen={true}
      onClose={onClose}
      labelledBy="code-detail-title"
      variant="sheet"
      testId="code-detail-modal"
    >
      <div
        className="p-5 sm:p-6"
        onKeyDown={(e) => {
          if (isEditingName && e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            handleCancelEdit();
          }
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <span
              className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
              style={{ backgroundColor: bg, color: fg }}
            >
              <ServiceIcon
                svgPath={resolved.svgPath}
                monogram={resolved.monogram}
                foregroundColor={fg}
                size="md"
                showBadge={false}
              />
            </span>

            <div className="min-w-0 flex-1">
              {isEditingName ? (
                <div className="flex items-center gap-1.5 border-r border-border-subtle pr-2.5">
                  <h2 id="code-detail-title" className="sr-only">
                    Edit display name for {account.displayName}
                  </h2>
                  <input
                    ref={nameInputRef}
                    type="text"
                    value={draftName}
                    maxLength={MAX_DISPLAY_NAME_LENGTH}
                    onChange={(e) => setDraftName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleSaveName();
                      } else if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        handleCancelEdit();
                      }
                    }}
                    placeholder={fallbackName}
                    aria-label="Display name"
                    data-testid="edit-display-name-input"
                    className="h-9 min-w-0 flex-1 rounded-lg border border-accent bg-subtle px-2.5 text-sm font-semibold text-primary"
                  />
                  <button
                    type="button"
                    onClick={() => void handleSaveName()}
                    disabled={isSavingName}
                    aria-label="Save display name"
                    data-testid="save-display-name-button"
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent text-accent-fg hover:bg-accent-hover disabled:opacity-50"
                  >
                    <CheckIcon className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={handleCancelEdit}
                    aria-label="Cancel editing display name"
                    data-testid="cancel-display-name-button"
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border-strong bg-subtle text-secondary hover:bg-subtle-hover hover:text-primary"
                  >
                    <CloseIcon className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1.5">
                  <h2
                    id="code-detail-title"
                    className="truncate text-lg font-semibold text-primary"
                  >
                    {account.displayName}
                  </h2>
                  <button
                    ref={editButtonRef}
                    type="button"
                    onClick={() => {
                      setDraftName(account.displayName);
                      setIsEditingName(true);
                    }}
                    aria-label="Edit display name"
                    data-testid="edit-display-name-button"
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-secondary hover:bg-subtle hover:text-primary"
                  >
                    <PencilIcon className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              <p className="mt-0.5 truncate text-xs text-secondary">
                {account.accountId ? `${account.accountId} · ` : ''}
                {account.type === 'totp'
                  ? `TOTP · ${account.period}s`
                  : `HOTP · Counter #${account.counter ?? 0}`}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close code details"
            data-testid="close-code-detail"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-secondary hover:bg-subtle hover:text-primary"
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="mt-5 rounded-2xl border border-border-subtle bg-subtle p-4 text-center">
          <button
            type="button"
            onClick={() => void handleCopy()}
            data-testid="otp-code"
            title="Click to copy code"
            aria-label={`One-time password ${otp.formattedCode}, click to copy`}
            className="w-full cursor-pointer rounded-xl py-2.5 font-mono text-[2.5rem] font-bold leading-none tracking-[0.12em] text-primary tabular-nums transition-colors hover:bg-subtle-hover/60"
          >
            {otp.formattedCode || '------'}
          </button>
        </div>

        {account.type === 'totp' ? (
          <div className="mt-4">
            <CountdownBar
              period={account.period}
              remainingSeconds={otp.remainingSeconds}
              progress={otp.progress}
              urgency={otp.urgency}
            />
          </div>
        ) : (
          <div className="mt-4 flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-secondary">
              Counter: #{account.counter ?? 0}
            </span>
            <button
              type="button"
              onClick={() => void handleNextHotp()}
              data-testid="hotp-next-button"
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-border-strong bg-subtle px-3.5 text-xs font-medium text-primary hover:bg-subtle-hover"
            >
              <RefreshIcon className="h-3.5 w-3.5" />
              <span>Generate Next Code</span>
            </button>
          </div>
        )}

        {actionError && (
          <p role="alert" className="mt-3 text-center text-xs font-medium text-danger-text">
            {actionError}
          </p>
        )}

        <div className="mt-5 space-y-2">
          <button
            type="button"
            onClick={() => void handleCopy()}
            data-testid="copy-code-button"
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-medium text-accent-fg hover:bg-accent-hover"
          >
            {copied ? <CheckIcon className="h-4 w-4" /> : <CopyIcon className="h-4 w-4" />}
            <span>{copied ? 'Copied!' : 'Copy Code'}</span>
          </button>

          <div className="flex min-h-[28px] items-center justify-center">
            {copied && (
              <p
                role="status"
                aria-live="polite"
                className="w-full rounded-xl bg-success-subtle px-3 py-1 text-center text-xs font-medium text-success-text"
              >
                {platform.capabilities.supportsClipboardAutoClear
                  ? 'Copied · auto-clears in 30s'
                  : 'Copied to clipboard'}
              </p>
            )}
          </div>
        </div>

        <div className="mt-3 flex justify-end border-t border-border-subtle pt-3">
          <button
            type="button"
            onClick={() => onRequestDelete(account)}
            data-testid="delete-account-button"
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3 text-xs font-medium text-danger-text hover:bg-danger-subtle"
          >
            <TrashIcon className="h-3.5 w-3.5" />
            <span>Delete</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}
