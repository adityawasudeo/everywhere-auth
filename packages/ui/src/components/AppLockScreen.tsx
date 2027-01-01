import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useClock } from '../context/ClockContext.js';
import { usePlatform } from '../context/PlatformContext.js';
import { useVault } from '../context/VaultContext.js';
import { AppLogo, EyeIcon, EyeOffIcon, LockIcon } from './Icons.js';

export function AppLockScreen() {
  const platform = usePlatform();
  const isPassphraseMode = platform.capabilities.supportsPassphraseVekWrap === true;
  const { clock, clockVersion } = useClock();
  const { biometricsAvailable, lockoutUntilMs, unlockWithPin, unlockWithBiometrics } = useVault();

  const [pin, setPin] = useState('');
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [, setTick] = useState(0);
  const wasLockedOutRef = useRef(false);

  const nowMs = clock.now();
  const remainingLockoutSec =
    lockoutUntilMs !== null && lockoutUntilMs > nowMs
      ? Math.ceil((lockoutUntilMs - nowMs) / 1000)
      : 0;

  useEffect(() => {
    if (remainingLockoutSec > 0) {
      wasLockedOutRef.current = true;
    } else if (wasLockedOutRef.current) {
      wasLockedOutRef.current = false;
      setError(null);
    }
  }, [remainingLockoutSec]);

  useEffect(() => {
    if (lockoutUntilMs === null || lockoutUntilMs <= clock.now()) {
      return;
    }
    const timer = setInterval(() => {
      setTick((v) => v + 1);
      if (clock.now() >= lockoutUntilMs) {
        clearInterval(timer);
      }
    }, 250);
    return () => clearInterval(timer);
  }, [lockoutUntilMs, clock, clockVersion]);

  const activeError =
    remainingLockoutSec > 0 ? `Too many attempts. Try again in ${remainingLockoutSec}s.` : error;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pin || isUnlocking) return;

    const currentNow = clock.now();
    if (lockoutUntilMs !== null && lockoutUntilMs > currentNow) {
      setPin('');
      setTick((v) => v + 1);
      return;
    }

    setError(null);
    setIsUnlocking(true);
    try {
      const ok = await unlockWithPin(pin);
      if (!ok) {
        setError(
          isPassphraseMode
            ? 'Incorrect passphrase. Please try again.'
            : 'Incorrect PIN. Please try again.'
        );
      }
    } catch {
      setError(
        isPassphraseMode
          ? 'Unable to verify passphrase. Please try again.'
          : 'Unable to verify PIN. Please try again.'
      );
    } finally {
      setPin('');
      setIsUnlocking(false);
    }
  };

  const handleBiometric = async () => {
    setError(null);
    setIsUnlocking(true);
    try {
      const ok = await unlockWithBiometrics();
      if (!ok) {
        setError('Biometric authentication failed. Enter your PIN instead.');
      }
    } catch {
      setError('Biometric authentication is unavailable. Enter your PIN instead.');
    } finally {
      setIsUnlocking(false);
    }
  };

  return (
    <main
      data-testid="app-lock-screen"
      className="flex min-h-screen items-center justify-center bg-canvas px-4 py-10"
    >
      <div
        style={{ boxShadow: 'var(--ewa-shadow-modal)' }}
        className="w-full max-w-sm rounded-[20px] border border-border-subtle bg-surface p-7 text-center"
      >
        <div className="mx-auto flex justify-center">
          <AppLogo size="lg" />
        </div>
        <h1 className="mt-4 text-xl font-semibold text-primary">Everywhere Auth Locked</h1>
        <p className="mt-1 text-xs text-secondary">
          {isPassphraseMode
            ? 'Enter your vault passphrase to decrypt your authenticator vault.'
            : 'Enter your local PIN to decrypt your authenticator vault.'}
        </p>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-5 space-y-3 text-left">
          <div className="relative flex items-center">
            <label htmlFor="ewa-unlock-pin" className="sr-only">
              {isPassphraseMode ? 'Vault passphrase' : 'PIN'}
            </label>
            <input
              id="ewa-unlock-pin"
              type={isPassphraseMode && showPassphrase ? 'text' : 'password'}
              {...(!isPassphraseMode ? { inputMode: 'numeric' as const } : {})}
              value={pin}
              onChange={(e) => {
                setPin(e.target.value);
                if (error) setError(null);
              }}
              placeholder={isPassphraseMode ? 'Enter passphrase' : 'Enter PIN'}
              aria-label={isPassphraseMode ? 'Vault passphrase' : 'PIN'}
              autoFocus
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              spellCheck={false}
              data-testid="unlock-pin-input"
              className={
                isPassphraseMode
                  ? 'h-11 w-full rounded-xl border border-border-strong bg-subtle pl-3.5 pr-10 text-sm text-primary placeholder:text-muted focus:border-accent'
                  : 'h-11 w-full rounded-xl border border-border-strong bg-subtle px-3.5 text-center text-base tracking-[0.25em] text-primary placeholder:tracking-normal placeholder:text-muted focus:border-accent'
              }
            />
            {isPassphraseMode && (
              <button
                type="button"
                onClick={() => setShowPassphrase((v) => !v)}
                aria-label={showPassphrase ? 'Hide passphrase' : 'Show passphrase'}
                className="absolute right-2 inline-flex h-8 w-8 items-center justify-center rounded-lg text-secondary hover:bg-subtle-hover hover:text-primary"
              >
                {showPassphrase ? (
                  <EyeOffIcon className="h-4 w-4" />
                ) : (
                  <EyeIcon className="h-4 w-4" />
                )}
              </button>
            )}
          </div>

          {activeError && (
            <p
              role="alert"
              data-testid="unlock-error"
              className="text-center text-xs font-medium text-danger-text"
            >
              {activeError}
            </p>
          )}

          <button
            type="submit"
            disabled={isUnlocking || !pin || remainingLockoutSec > 0}
            data-testid="unlock-pin-submit"
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
          >
            <LockIcon className="h-4 w-4" />
            <span>
              {isUnlocking
                ? 'Unlocking...'
                : remainingLockoutSec > 0
                  ? `Locked (${remainingLockoutSec}s)`
                  : 'Unlock'}
            </span>
          </button>
        </form>

        {biometricsAvailable && (
          <button
            type="button"
            onClick={() => void handleBiometric()}
            disabled={isUnlocking}
            data-testid="unlock-biometrics"
            className="mt-3 inline-flex min-h-[44px] w-full items-center justify-center rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover disabled:opacity-50"
          >
            {platform.capabilities.platform === 'macos'
              ? 'Unlock with Touch ID'
              : 'Unlock with Biometrics'}
          </button>
        )}
      </div>
    </main>
  );
}
