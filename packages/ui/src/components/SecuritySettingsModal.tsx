import { useEffect, useState, type FormEvent } from 'react';
import { useVault } from '../context/VaultContext.js';
import { AlertIcon, ChevronDownIcon, CloseIcon, LockIcon, TrashIcon } from './Icons.js';
import { Modal } from './Modal.js';

export interface SecuritySettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNotify: (text: string) => void;
}

export function SecuritySettingsModal({ isOpen, onClose, onNotify }: SecuritySettingsModalProps) {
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
  const [pinError, setPinError] = useState<string | null>(null);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [isSavingPin, setIsSavingPin] = useState(false);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [isWiping, setIsWiping] = useState(false);

  useEffect(() => {
    setPinError(null);
  }, [hasPinLock]);

  useEffect(() => {
    if (!isOpen) {
      setNewPin('');
      setConfirmPin('');
      setCurrentPin('');
      setPinError(null);
      setSettingsError(null);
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
    if (newPin.trim().length < 4) {
      setPinError('PIN must be at least 4 non-whitespace characters.');
      return;
    }
    if (newPin !== confirmPin) {
      setPinError('PINs do not match.');
      return;
    }
    setIsSavingPin(true);
    try {
      await setPinLock(newPin);
      setNewPin('');
      setConfirmPin('');
      onNotify('App Lock PIN enabled');
    } catch (err) {
      setNewPin('');
      setConfirmPin('');
      setPinError(err instanceof Error ? err.message : 'Failed to enable PIN lock');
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
        setPinError('Current PIN is incorrect.');
        return;
      }
      onNotify('App Lock PIN removed');
    } catch (err) {
      setCurrentPin('');
      setPinError(err instanceof Error ? err.message : 'Failed to remove PIN lock');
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

  const handleWipeAll = async () => {
    setSettingsError(null);
    setIsWiping(true);
    try {
      await wipeAllData();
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
          <h3 className="text-sm font-semibold text-primary">Local App Lock PIN</h3>
          {!hasPinLock ? (
            <form onSubmit={(e) => void handleEnablePin(e)} className="mt-3 space-y-2.5">
              <input
                type="password"
                inputMode="numeric"
                value={newPin}
                onChange={(e) => {
                  setNewPin(e.target.value);
                  if (pinError) setPinError(null);
                }}
                placeholder="New PIN (min 4 digits)"
                aria-label="New PIN"
                autoComplete="new-password"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                data-testid="setup-pin-input"
                className="h-10 w-full rounded-xl border border-border-strong bg-surface px-3 text-sm text-primary"
              />
              <input
                type="password"
                inputMode="numeric"
                value={confirmPin}
                onChange={(e) => {
                  setConfirmPin(e.target.value);
                  if (pinError) setPinError(null);
                }}
                placeholder="Confirm PIN"
                aria-label="Confirm PIN"
                autoComplete="new-password"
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
                {isSavingPin ? 'Saving...' : 'Enable PIN Lock'}
              </button>
            </form>
          ) : (
            <div className="mt-3 space-y-3">
              <p className="text-xs font-medium text-success-text">App Lock PIN is active.</p>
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
                <input
                  type="password"
                  inputMode="numeric"
                  value={currentPin}
                  onChange={(e) => {
                    setCurrentPin(e.target.value);
                    if (pinError) setPinError(null);
                  }}
                  placeholder="Current PIN to remove"
                  aria-label="Current PIN to remove"
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  data-testid="remove-pin-input"
                  className="h-10 w-full rounded-xl border border-border-strong bg-surface px-3 text-sm text-primary"
                />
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
                  Remove PIN Lock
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
            </select>
            <ChevronDownIcon className="pointer-events-none absolute right-2.5 h-3.5 w-3.5 text-secondary" />
          </div>
        </div>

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
