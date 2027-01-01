import { useEffect, useState, type FormEvent } from 'react';
import { MIN_VAULT_PASSPHRASE_LENGTH } from '@everywhere-auth/core';
import { usePlatform } from '../context/PlatformContext.js';
import { AUTOFILL_BANNER_DISMISSED_KEY, useVault } from '../context/VaultContext.js';
import {
  AlertIcon,
  ChevronDownIcon,
  CloseIcon,
  EyeIcon,
  EyeOffIcon,
  LockIcon,
  TrashIcon,
} from './Icons.js';
import { Modal } from './Modal.js';

function getPassphraseStrength(value: string): { label: 'Weak' | 'Fair' | 'Strong'; cls: string } {
  const trimmed = value.trim();
  if (trimmed.length < MIN_VAULT_PASSPHRASE_LENGTH) {
    return { label: 'Weak', cls: 'text-danger-text' };
  }
  const classes =
    (/[a-z]/.test(trimmed) ? 1 : 0) +
    (/[A-Z]/.test(trimmed) ? 1 : 0) +
    (/\d/.test(trimmed) ? 1 : 0) +
    (/[^A-Za-z0-9]/.test(trimmed) ? 1 : 0);
  if (trimmed.length >= 14 && classes >= 3) {
    return { label: 'Strong', cls: 'text-success-text' };
  }
  if (trimmed.length >= 10 || classes >= 3) {
    return { label: 'Fair', cls: 'text-warning-text' };
  }
  return { label: 'Weak', cls: 'text-danger-text' };
}

export interface SecuritySettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNotify: (text: string) => void;
  onAutofillOverlayEnabled?: () => void;
}

export function SecuritySettingsModal({
  isOpen,
  onClose,
  onNotify,
  onAutofillOverlayEnabled,
}: SecuritySettingsModalProps) {
  const platform = usePlatform();
  const isPassphraseMode = platform.capabilities.supportsPassphraseVekWrap === true;
  const minSecretLength = isPassphraseMode ? MIN_VAULT_PASSPHRASE_LENGTH : 4;

  const {
    hasPinLock,
    autoLockMinutes,
    setPinLock,
    removePinLock,
    setAutoLockMinutes,
    lockNow,
    wipeAllData,
  } = useVault();

  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [currentPin, setCurrentPin] = useState('');
  const [showNewSecret, setShowNewSecret] = useState(false);
  const [showCurrentSecret, setShowCurrentSecret] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [isSavingPin, setIsSavingPin] = useState(false);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [isWiping, setIsWiping] = useState(false);
  const [overlayEnabled, setOverlayEnabled] = useState(false);
  const [isTogglingOverlay, setIsTogglingOverlay] = useState(false);
  const [overlayError, setOverlayError] = useState<string | null>(null);

  const hasAutofillOverlay =
    platform.capabilities.hasAutofillOverlay === true && platform.autofillOverlay !== undefined;

  useEffect(() => {
    setPinError(null);
  }, [hasPinLock]);

  useEffect(() => {
    if (!isOpen || !hasAutofillOverlay || !platform.autofillOverlay) {
      return;
    }
    let cancelled = false;
    void platform.autofillOverlay
      .isEnabled()
      .then((enabled) => {
        if (!cancelled) {
          setOverlayEnabled(enabled);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOverlayEnabled(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, hasAutofillOverlay, platform.autofillOverlay]);

  useEffect(() => {
    if (!isOpen) {
      setNewPin('');
      setConfirmPin('');
      setCurrentPin('');
      setShowNewSecret(false);
      setShowCurrentSecret(false);
      setPinError(null);
      setSettingsError(null);
      setOverlayError(null);
      setConfirmWipe(false);
    }
  }, [isOpen]);

  const resetAndClose = () => {
    setNewPin('');
    setConfirmPin('');
    setCurrentPin('');
    setPinError(null);
    setSettingsError(null);
    setConfirmWipe(false);
    onClose();
  };

  const handleEnablePin = async (e: FormEvent) => {
    e.preventDefault();
    setPinError(null);
    if (newPin.trim().length < minSecretLength) {
      setPinError(
        isPassphraseMode
          ? `Passphrase must be at least ${MIN_VAULT_PASSPHRASE_LENGTH} non-whitespace characters.`
          : 'PIN must be at least 4 non-whitespace characters.'
      );
      return;
    }
    if (newPin !== confirmPin) {
      setPinError(isPassphraseMode ? 'Passphrases do not match.' : 'PINs do not match.');
      return;
    }
    setIsSavingPin(true);
    try {
      await setPinLock(newPin);
      setNewPin('');
      setConfirmPin('');
      onNotify(isPassphraseMode ? 'Vault passphrase enabled' : 'App Lock PIN enabled');
    } catch (err) {
      setNewPin('');
      setConfirmPin('');
      setPinError(
        err instanceof Error
          ? err.message
          : isPassphraseMode
            ? 'Failed to enable passphrase protection'
            : 'Failed to enable PIN lock'
      );
    } finally {
      setIsSavingPin(false);
    }
  };

  const handleRemovePin = async (e: FormEvent) => {
    e.preventDefault();
    setPinError(null);
    setIsSavingPin(true);
    try {
      const ok = await removePinLock(currentPin);
      setCurrentPin('');
      if (!ok) {
        setPinError(
          isPassphraseMode ? 'Current passphrase is incorrect.' : 'Current PIN is incorrect.'
        );
        return;
      }
      onNotify(isPassphraseMode ? 'Vault passphrase removed' : 'App Lock PIN removed');
    } catch (err) {
      setCurrentPin('');
      setPinError(
        err instanceof Error
          ? err.message
          : isPassphraseMode
            ? 'Failed to remove passphrase protection'
            : 'Failed to remove PIN lock'
      );
    } finally {
      setIsSavingPin(false);
    }
  };

  const handleAutoLockChange = async (minutes: number) => {
    setSettingsError(null);
    try {
      await setAutoLockMinutes(minutes);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : 'Failed to update auto-lock timeout');
    }
  };

  const handleToggleOverlay = async () => {
    if (!platform.autofillOverlay || isTogglingOverlay) {
      return;
    }
    const targetEnabled = !overlayEnabled;
    setOverlayError(null);
    setIsTogglingOverlay(true);
    try {
      const next = await platform.autofillOverlay.setEnabled(targetEnabled);
      setOverlayEnabled(next);
      if (targetEnabled && !next) {
        setOverlayError('Site permission was not granted. Auto-suggest overlay remains off.');
      } else {
        if (next) {
          void platform.secureStorage
            .setSecret(AUTOFILL_BANNER_DISMISSED_KEY, '1')
            .catch(() => undefined);
          onAutofillOverlayEnabled?.();
        }
        onNotify(next ? 'Auto-suggest 2FA overlay enabled' : 'Auto-suggest 2FA overlay disabled');
      }
    } catch (err) {
      setOverlayError(
        err instanceof Error ? err.message : 'Failed to update auto-suggest overlay setting'
      );
    } finally {
      setIsTogglingOverlay(false);
    }
  };

  const handleWipeAll = async () => {
    setSettingsError(null);
    setIsWiping(true);
    try {
      await wipeAllData();
      setOverlayEnabled(false);
      onNotify('All local data wiped');
      resetAndClose();
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : 'Failed to wipe local data');
    } finally {
      setIsWiping(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={resetAndClose}
      labelledBy="security-modal-title"
      testId="security-settings-modal"
    >
      <div className="space-y-5 p-6">
        <div className="flex items-center justify-between gap-3">
          <h2 id="security-modal-title" className="text-lg font-semibold text-primary">
            Security &amp; App Lock
          </h2>
          <button
            type="button"
            onClick={resetAndClose}
            aria-label="Close security settings"
            className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-secondary hover:bg-subtle hover:text-primary"
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="rounded-2xl border border-border-subtle bg-subtle p-4">
          <h3 className="text-sm font-semibold text-primary">
            {isPassphraseMode ? 'Optional Vault Passphrase (Recommended)' : 'Local App Lock PIN'}
          </h3>
          {isPassphraseMode && !hasPinLock && (
            <div className="mt-2 space-y-2">
              <p className="text-xs text-secondary">
                Default mode relies on Chrome origin isolation and OS disk encryption. Enabling a
                passphrase wraps your vault key on disk with Argon2id + AES-256-GCM and clears the
                unlocked session when Chrome closes or auto-locks.
              </p>
              <p className="rounded-xl border border-warning-border bg-warning-subtle px-3 py-2 text-xs font-medium text-warning-text">
                Forgotten passphrases cannot be recovered. Export a .ewa backup or sync with another
                device before enabling.
              </p>
            </div>
          )}
          {!hasPinLock ? (
            <form onSubmit={(e) => void handleEnablePin(e)} className="mt-3 space-y-2.5">
              <div className="relative flex items-center">
                <input
                  type={isPassphraseMode && showNewSecret ? 'text' : 'password'}
                  {...(!isPassphraseMode ? { inputMode: 'numeric' as const } : {})}
                  value={newPin}
                  onChange={(e) => {
                    setNewPin(e.target.value);
                    if (pinError) setPinError(null);
                  }}
                  placeholder={
                    isPassphraseMode
                      ? `New passphrase (min ${MIN_VAULT_PASSPHRASE_LENGTH} chars)`
                      : 'New PIN (min 4 digits)'
                  }
                  aria-label={isPassphraseMode ? 'New passphrase' : 'New PIN'}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  data-testid="setup-pin-input"
                  className={`h-10 w-full rounded-xl border border-border-strong bg-surface pl-3 text-sm text-primary ${isPassphraseMode ? 'pr-10' : 'pr-3'}`}
                />
                {isPassphraseMode && (
                  <button
                    type="button"
                    onClick={() => setShowNewSecret((v) => !v)}
                    aria-label={showNewSecret ? 'Hide passphrase' : 'Show passphrase'}
                    className="absolute right-2 inline-flex h-7 w-7 items-center justify-center rounded-lg text-secondary hover:bg-subtle hover:text-primary"
                  >
                    {showNewSecret ? (
                      <EyeOffIcon className="h-4 w-4" />
                    ) : (
                      <EyeIcon className="h-4 w-4" />
                    )}
                  </button>
                )}
              </div>
              {isPassphraseMode && newPin.length > 0 && (
                <p className="text-xs text-secondary">
                  Strength:{' '}
                  <span className={`font-medium ${getPassphraseStrength(newPin).cls}`}>
                    {getPassphraseStrength(newPin).label}
                  </span>
                </p>
              )}
              <input
                type={isPassphraseMode && showNewSecret ? 'text' : 'password'}
                {...(!isPassphraseMode ? { inputMode: 'numeric' as const } : {})}
                value={confirmPin}
                onChange={(e) => {
                  setConfirmPin(e.target.value);
                  if (pinError) setPinError(null);
                }}
                placeholder={isPassphraseMode ? 'Confirm passphrase' : 'Confirm PIN'}
                aria-label={isPassphraseMode ? 'Confirm passphrase' : 'Confirm PIN'}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-testid="setup-pin-confirm"
                className="h-10 w-full rounded-xl border border-border-strong bg-surface px-3 text-sm text-primary"
              />
              {pinError && (
                <p role="alert" className="text-xs text-danger-text">
                  {pinError}
                </p>
              )}
              <button
                type="submit"
                disabled={isSavingPin || !newPin || !confirmPin}
                data-testid="enable-pin-button"
                className="inline-flex min-h-[40px] w-full items-center justify-center rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
              >
                {isSavingPin
                  ? 'Saving...'
                  : isPassphraseMode
                    ? 'Enable Passphrase Protection'
                    : 'Enable PIN Lock'}
              </button>
            </form>
          ) : (
            <div className="mt-3 space-y-3">
              <p className="text-xs font-medium text-success-text">
                {isPassphraseMode
                  ? 'Vault passphrase protection is active.'
                  : 'App Lock PIN is active.'}
              </p>
              <button
                type="button"
                onClick={() => {
                  resetAndClose();
                  lockNow();
                }}
                data-testid="security-lock-now"
                className="inline-flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-border-strong bg-surface px-4 text-sm font-medium text-primary hover:bg-subtle-hover"
              >
                <LockIcon className="h-4 w-4" />
                <span>Lock Now</span>
              </button>

              <form
                onSubmit={(e) => void handleRemovePin(e)}
                className="space-y-2 border-t border-border-subtle pt-3"
              >
                <div className="relative flex items-center">
                  <input
                    type={isPassphraseMode && showCurrentSecret ? 'text' : 'password'}
                    {...(!isPassphraseMode ? { inputMode: 'numeric' as const } : {})}
                    value={currentPin}
                    onChange={(e) => {
                      setCurrentPin(e.target.value);
                      if (pinError) setPinError(null);
                    }}
                    placeholder={
                      isPassphraseMode ? 'Current passphrase to remove' : 'Current PIN to remove'
                    }
                    aria-label={
                      isPassphraseMode ? 'Current passphrase to remove' : 'Current PIN to remove'
                    }
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    data-testid="remove-pin-input"
                    className={`h-10 w-full rounded-xl border border-border-strong bg-surface pl-3 text-sm text-primary ${isPassphraseMode ? 'pr-10' : 'pr-3'}`}
                  />
                  {isPassphraseMode && (
                    <button
                      type="button"
                      onClick={() => setShowCurrentSecret((v) => !v)}
                      aria-label={
                        showCurrentSecret ? 'Hide current passphrase' : 'Show current passphrase'
                      }
                      className="absolute right-2 inline-flex h-7 w-7 items-center justify-center rounded-lg text-secondary hover:bg-subtle hover:text-primary"
                    >
                      {showCurrentSecret ? (
                        <EyeOffIcon className="h-4 w-4" />
                      ) : (
                        <EyeIcon className="h-4 w-4" />
                      )}
                    </button>
                  )}
                </div>
                {pinError && (
                  <p role="alert" className="text-xs text-danger-text">
                    {pinError}
                  </p>
                )}
                <button
                  type="submit"
                  disabled={isSavingPin || !currentPin}
                  data-testid="remove-pin-button"
                  className="inline-flex min-h-[40px] w-full items-center justify-center rounded-xl border border-border-strong bg-surface px-4 text-xs font-medium text-primary hover:bg-subtle-hover disabled:opacity-50"
                >
                  {isPassphraseMode ? 'Remove Passphrase Protection' : 'Remove PIN Lock'}
                </button>
              </form>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 rounded-2xl border border-border-subtle bg-subtle p-4">
          <label htmlFor="ewa-autolock-select" className="text-sm font-medium text-primary">
            Auto-Lock Timeout
          </label>
          <div className="relative inline-flex items-center">
            <select
              id="ewa-autolock-select"
              value={autoLockMinutes}
              onChange={(e) => void handleAutoLockChange(Number(e.target.value))}
              data-testid="autolock-select"
              className="h-9 appearance-none rounded-xl border border-border-strong bg-surface pl-3 pr-8 text-xs font-medium text-primary"
            >
              <option value={0}>Off</option>
              <option value={1}>1 minute</option>
              <option value={2}>2 minutes</option>
              <option value={5}>5 minutes</option>
              <option value={15}>15 minutes</option>
            </select>
            <ChevronDownIcon className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-secondary" />
          </div>
        </div>

        {hasAutofillOverlay && (
          <div className="rounded-2xl border border-border-subtle bg-subtle p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <h3 id="ewa-autofill-overlay-title" className="text-sm font-medium text-primary">
                  Auto-Suggest 2FA Overlay
                </h3>
                <p className="text-xs text-secondary">
                  Show a dismissible Fill overlay automatically when a 2FA code input appears on a
                  login page. Codes stay hidden until you click Fill. Enabling requests optional
                  browser site access.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-labelledby="ewa-autofill-overlay-title"
                aria-checked={overlayEnabled}
                disabled={isTogglingOverlay}
                onClick={() => void handleToggleOverlay()}
                data-testid="autofill-overlay-toggle"
                className={`inline-flex h-8 shrink-0 items-center justify-center rounded-xl border px-3 text-xs font-semibold transition-colors disabled:opacity-50 ${
                  overlayEnabled
                    ? 'border-accent bg-accent text-accent-fg hover:bg-accent-hover'
                    : 'border-border-strong bg-surface text-primary hover:bg-subtle-hover'
                }`}
              >
                {overlayEnabled ? 'Enabled' : 'Off'}
              </button>
            </div>
            {overlayError && (
              <p role="alert" className="mt-2 text-xs font-medium text-danger-text">
                {overlayError}
              </p>
            )}
          </div>
        )}

        {settingsError && (
          <p role="alert" className="text-xs font-medium text-danger-text">
            {settingsError}
          </p>
        )}

        <div className="rounded-2xl border border-danger-border bg-danger-subtle p-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-danger-text">
            <AlertIcon className="h-4 w-4 shrink-0" />
            <span>Danger Zone</span>
          </div>
          <p className="mt-1 text-xs text-danger-text">
            Wiping all local data permanently deletes your encrypted vault and all 2FA secrets.
          </p>
          {!confirmWipe ? (
            <button
              type="button"
              onClick={() => setConfirmWipe(true)}
              data-testid="wipe-data-trigger"
              className="mt-3 inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-danger-border bg-surface px-3.5 text-xs font-medium text-danger-text hover:bg-subtle"
            >
              <TrashIcon className="h-3.5 w-3.5" />
              <span>Wipe All Local Data</span>
            </button>
          ) : (
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={() => setConfirmWipe(false)}
                className="inline-flex min-h-[40px] items-center rounded-xl border border-border-strong bg-surface px-3 text-xs font-medium text-primary"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleWipeAll()}
                disabled={isWiping}
                data-testid="wipe-data-confirm"
                className="inline-flex min-h-[40px] items-center rounded-xl bg-danger px-3.5 text-xs font-medium text-danger-fg hover:bg-danger-hover disabled:opacity-50"
              >
                {isWiping ? 'Wiping...' : 'Confirm Permanent Wipe'}
              </button>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
