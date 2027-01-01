import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  DEFAULT_TOTP_PERIOD,
  MAX_ACCOUNT_ID_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_ISSUER_LENGTH,
  MAX_TOTP_PERIOD,
  MIN_TOTP_PERIOD,
  isOtpAuthMigrationUri,
  isWeakSecretLength,
  matchBrand,
  normalizeBase32,
  parseOtpAuthUri,
  type CreateAccountInput,
  type HashAlgorithm,
  type OtpDigits,
  type OtpType,
  type ParsedOtpAuthUri,
} from '@everywhere-auth/core';
import { usePlatform } from '../context/PlatformContext.js';
import { useOtpCode } from '../hooks/useOtpCode.js';
import { CountdownBar } from './CountdownBar.js';
import {
  AlertIcon,
  CheckIcon,
  ChevronDownIcon,
  CloseIcon,
  CopyIcon,
  ImageIcon,
  PlusIcon,
  QrCodeIcon,
} from './Icons.js';
import { ServiceIcon } from './ServiceIcon.js';

export interface ManualEntryFormProps {
  initialData?: ParsedOtpAuthUri | null;
  onSubmit: (input: CreateAccountInput) => Promise<void>;
  onCancel: () => void;
  onBackToQr?: () => void;
  onMigrationScanned?: (rawUri: string) => void;
}

export function ManualEntryForm({
  initialData,
  onSubmit,
  onCancel,
  onBackToQr,
  onMigrationScanned,
}: ManualEntryFormProps) {
  const platform = usePlatform();
  const canScanTabQr = Boolean(platform.capabilities.hasTabQrScanner && platform.browserTab);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [scanError, setScanError] = useState<string | null>(null);
  const [isScanningQr, setIsScanningQr] = useState(false);
  const [displayName, setDisplayName] = useState(
    initialData ? initialData.issuer || initialData.accountId || 'Account' : ''
  );
  const [displayNameTouched, setDisplayNameTouched] = useState(false);
  const [issuer, setIssuer] = useState(initialData?.issuer ?? '');
  const [accountId, setAccountId] = useState(initialData?.accountId ?? '');
  const [secret, setSecret] = useState(initialData?.secret ?? '');
  const [type, setType] = useState<OtpType>(initialData?.type ?? 'totp');
  const [algorithm, setAlgorithm] = useState<HashAlgorithm>(initialData?.algorithm ?? 'SHA-1');
  const [digits, setDigits] = useState<OtpDigits>(initialData?.digits ?? 6);
  const [periodText, setPeriodText] = useState<string>(
    String(initialData?.period ?? DEFAULT_TOTP_PERIOD)
  );
  const [counterText, setCounterText] = useState<string>(String(initialData?.counter ?? 0));
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [secretTouched, setSecretTouched] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [previewCopied, setPreviewCopied] = useState(false);

  const periodValidation = useMemo(() => {
    const trimmed = periodText.trim();
    if (!/^\d+$/.test(trimmed)) {
      return {
        valid: false,
        value: DEFAULT_TOTP_PERIOD,
        error: `Period must be a whole number between ${MIN_TOTP_PERIOD} and ${MAX_TOTP_PERIOD}.`,
      };
    }
    const num = Number(trimmed);
    if (!Number.isSafeInteger(num) || num < MIN_TOTP_PERIOD || num > MAX_TOTP_PERIOD) {
      return {
        valid: false,
        value: DEFAULT_TOTP_PERIOD,
        error: `Period must be between ${MIN_TOTP_PERIOD} and ${MAX_TOTP_PERIOD} seconds.`,
      };
    }
    return { valid: true, value: num, error: null as string | null };
  }, [periodText]);

  const counterValidation = useMemo(() => {
    const trimmed = counterText.trim();
    if (!/^\d+$/.test(trimmed)) {
      return {
        valid: false,
        value: 0,
        error: 'Initial counter must be a non-negative whole number.',
      };
    }
    const num = Number(trimmed);
    if (!Number.isSafeInteger(num) || num < 0) {
      return {
        valid: false,
        value: 0,
        error: 'Initial counter must be a non-negative whole number.',
      };
    }
    return { valid: true, value: num, error: null as string | null };
  }, [counterText]);

  const advancedValid = type === 'totp' ? periodValidation.valid : counterValidation.valid;

  const secretValidation = useMemo(() => {
    const trimmed = secret.trim();
    if (!trimmed) {
      return { valid: false, normalized: '', error: 'Secret key is required', weak: false };
    }
    if (/^otpauth:\/\//i.test(trimmed)) {
      try {
        const parsed = parseOtpAuthUri(trimmed);
        return {
          valid: true,
          normalized: parsed.secret,
          error: null as string | null,
          weak: isWeakSecretLength(parsed.secret),
        };
      } catch (err) {
        return {
          valid: false,
          normalized: '',
          error: err instanceof Error ? err.message : 'Invalid otpauth:// URI',
          weak: false,
        };
      }
    }
    try {
      const normalized = normalizeBase32(trimmed);
      return {
        valid: true,
        normalized,
        error: null as string | null,
        weak: isWeakSecretLength(normalized),
      };
    } catch (err) {
      return {
        valid: false,
        normalized: '',
        error: err instanceof Error ? err.message : 'Invalid Base32 secret',
        weak: false,
      };
    }
  }, [secret]);

  const resolvedDisplayName = displayName.trim() || issuer.trim() || accountId.trim() || 'Account';
  const displayNamePlaceholder = issuer.trim() || accountId.trim() || 'Account';

  const matchedBrand = useMemo(
    () =>
      matchBrand({
        issuer: issuer.trim(),
        accountId: accountId.trim(),
        displayName: resolvedDisplayName,
      }),
    [issuer, accountId, resolvedDisplayName]
  );

  const previewOtp = useOtpCode({
    secret: secretValidation.normalized,
    type,
    algorithm,
    digits,
    period: periodValidation.value,
    counter: counterValidation.value,
    enabled: secretValidation.valid && advancedValid,
  });

  useEffect(() => {
    setPreviewCopied(false);
  }, [previewOtp.code]);

  useEffect(() => {
    if (!previewCopied) return;
    const timer = setTimeout(() => setPreviewCopied(false), 2_000);
    return () => clearTimeout(timer);
  }, [previewCopied]);

  const handleCopyPreview = async () => {
    if (!previewOtp.code) return;
    try {
      await platform.clipboard.copySensitive(previewOtp.code, 30_000);
      setPreviewCopied(true);
    } catch {
      // Ignore clipboard failure during preview
    }
  };

  const applyDecodedQr = (raw: string) => {
    const trimmed = raw.trim();
    if (isOtpAuthMigrationUri(trimmed)) {
      if (onMigrationScanned) {
        onMigrationScanned(trimmed);
        return;
      }
      setScanError('Google Authenticator migration QR detected. Open Bulk QR Transfer to import.');
      return;
    }
    try {
      const parsed = parseOtpAuthUri(trimmed);
      setIssuer(parsed.issuer);
      setAccountId(parsed.accountId);
      setDisplayName(parsed.issuer || parsed.accountId || 'Account');
      setDisplayNameTouched(true);
      setSecret(parsed.secret);
      setType(parsed.type);
      setAlgorithm(parsed.algorithm);
      setDigits(parsed.digits);
      setPeriodText(String(parsed.period));
      setCounterText(String(parsed.counter ?? 0));
      setSecretTouched(true);
      setScanError(null);
      setSubmitError(null);
    } catch (err) {
      setScanError(
        err instanceof Error ? err.message : 'QR code does not contain a valid 2FA URI.'
      );
    }
  };

  const handleScanActiveTab = async () => {
    if (!platform.browserTab || isScanningQr) return;
    setScanError(null);
    setIsScanningQr(true);
    try {
      const raw = await platform.browserTab.scanActiveTabQr();
      if (!mountedRef.current) return;
      if (!raw) {
        setScanError(
          'No QR code found on the visible page. Make sure the QR code is in view and try again, or use Scan QR Image.'
        );
        return;
      }
      applyDecodedQr(raw);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof Error && err.name === 'ActiveTabPermissionError') {
        setScanError(
          'Site access is required to scan the current tab (Chrome internal pages cannot be captured). Allow access when prompted, or use Scan QR Image.'
        );
      } else {
        setScanError(err instanceof Error ? err.message : 'Failed to scan current tab.');
      }
    } finally {
      if (mountedRef.current) {
        setIsScanningQr(false);
      }
    }
  };

  const handleScanQrImage = async () => {
    if (!platform.browserTab || isScanningQr) return;
    setScanError(null);
    setIsScanningQr(true);
    try {
      const raw = await platform.browserTab.scanQrImageFile();
      if (!mountedRef.current) return;
      if (!raw) {
        return;
      }
      applyDecodedQr(raw);
    } catch (err) {
      if (!mountedRef.current) return;
      setScanError(err instanceof Error ? err.message : 'Failed to decode QR image.');
    } finally {
      if (mountedRef.current) {
        setIsScanningQr(false);
      }
    }
  };

  const handleSecretChange = (rawValue: string) => {
    setSubmitError(null);
    setSecret(rawValue);
    const trimmed = rawValue.trim();
    if (/^otpauth:\/\//i.test(trimmed)) {
      try {
        const parsed = parseOtpAuthUri(trimmed);
        setIssuer(parsed.issuer);
        setAccountId(parsed.accountId);
        if (!displayNameTouched) {
          setDisplayName(parsed.issuer || parsed.accountId || 'Account');
        }
        setType(parsed.type);
        setAlgorithm(parsed.algorithm);
        setDigits(parsed.digits);
        setPeriodText(String(parsed.period));
        setCounterText(String(parsed.counter ?? 0));
        setSecretTouched(true);
      } catch {
        // Wait for complete otpauth:// URI
      }
    }
  };

  const handleFormSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSecretTouched(true);
    setSubmitError(null);

    if (!secretValidation.valid || !advancedValid) {
      return;
    }

    setIsSubmitting(true);
    try {
      await onSubmit({
        displayName: resolvedDisplayName,
        issuer: issuer.trim(),
        accountId: accountId.trim(),
        secret: secretValidation.normalized,
        type,
        algorithm,
        digits,
        period: periodValidation.value,
        ...(type === 'hotp' ? { counter: counterValidation.value } : {}),
      });
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Failed to add account');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={(e) => void handleFormSubmit(e)}
      className="flex max-h-[88vh] flex-col"
      data-testid="manual-entry-form"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 px-6 pt-6 pb-4">
        <div>
          <h2 id="add-account-title" className="text-lg font-semibold text-primary">
            Add Account
          </h2>
          {onBackToQr && (
            <button
              type="button"
              onClick={onBackToQr}
              className="mt-0.5 text-xs font-medium text-accent-text hover:underline"
            >
              &larr; Back to QR Scanner
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={onCancel}
          aria-label="Close add account dialog"
          className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-secondary hover:bg-subtle hover:text-primary"
        >
          <CloseIcon className="h-5 w-5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-6 pb-4">
        {canScanTabQr && (
          <div className="space-y-2.5 rounded-xl border border-border-subtle bg-subtle p-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isScanningQr}
                onClick={() => void handleScanActiveTab()}
                data-testid="scan-active-tab-qr"
                className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded-lg bg-accent px-3 text-xs font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
              >
                <QrCodeIcon className="h-3.5 w-3.5 shrink-0" />
                <span>{isScanningQr ? 'Scanning...' : 'Scan Current Tab'}</span>
              </button>
              <button
                type="button"
                disabled={isScanningQr}
                onClick={() => void handleScanQrImage()}
                data-testid="scan-qr-image"
                className="inline-flex min-h-[36px] flex-1 items-center justify-center gap-1.5 rounded-lg border border-border-strong bg-surface px-3 text-xs font-medium text-primary hover:bg-subtle-hover disabled:opacity-50"
              >
                <ImageIcon className="h-3.5 w-3.5 shrink-0" />
                <span>Scan QR Image</span>
              </button>
            </div>
            {scanError && (
              <div
                role="alert"
                data-testid="tab-qr-error"
                className="flex items-start gap-2 rounded-lg border border-danger-border bg-danger-subtle px-3 py-2 text-xs leading-relaxed text-danger-text"
              >
                <AlertIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{scanError}</span>
              </div>
            )}
          </div>
        )}

        <div>
          <label htmlFor="ewa-display-name" className="block text-xs font-medium text-secondary">
            Display Name <span className="text-muted">(optional)</span>
          </label>
          <input
            id="ewa-display-name"
            type="text"
            value={displayName}
            maxLength={MAX_DISPLAY_NAME_LENGTH}
            onChange={(e) => {
              setDisplayName(e.target.value);
              setDisplayNameTouched(e.target.value.trim().length > 0);
            }}
            placeholder={displayNamePlaceholder}
            data-testid="input-display-name"
            className="mt-1 h-10 w-full rounded-xl border border-border-strong bg-subtle px-3 text-sm text-primary placeholder:text-muted focus:border-accent"
          />
        </div>

        <div>
          <label htmlFor="ewa-issuer" className="block text-xs font-medium text-secondary">
            Service / Issuer
          </label>
          <div className="relative mt-1 flex items-center">
            <input
              id="ewa-issuer"
              type="text"
              value={issuer}
              maxLength={MAX_ISSUER_LENGTH}
              onChange={(e) => setIssuer(e.target.value)}
              placeholder="e.g. GitHub, Gmail"
              data-testid="input-issuer"
              className="h-10 w-full rounded-xl border border-border-strong bg-subtle pl-3 pr-10 text-sm text-primary placeholder:text-muted focus:border-accent"
            />
            {(issuer.trim() || accountId.trim()) && (
              <span
                className="pointer-events-none absolute right-2 inline-flex h-6 w-6 items-center justify-center rounded-md"
                style={{
                  backgroundColor: matchedBrand.backgroundColor,
                  color: matchedBrand.foregroundColor,
                }}
              >
                <ServiceIcon
                  svgPath={matchedBrand.svgPath}
                  monogram={matchedBrand.monogram}
                  foregroundColor={matchedBrand.foregroundColor}
                  size="sm"
                  showBadge={false}
                />
              </span>
            )}
          </div>
        </div>

        <div>
          <label htmlFor="ewa-account-id" className="block text-xs font-medium text-secondary">
            Account ID
          </label>
          <input
            id="ewa-account-id"
            type="text"
            value={accountId}
            maxLength={MAX_ACCOUNT_ID_LENGTH}
            onChange={(e) => setAccountId(e.target.value)}
            placeholder="alice@example.com"
            data-testid="input-account-id"
            className="mt-1 h-10 w-full rounded-xl border border-border-strong bg-subtle px-3 text-sm text-primary placeholder:text-muted focus:border-accent"
          />
        </div>

        <div>
          <label htmlFor="ewa-secret" className="block text-xs font-medium text-secondary">
            Secret Key (Base32)
          </label>
          <input
            id="ewa-secret"
            type="text"
            value={secret}
            onChange={(e) => handleSecretChange(e.target.value)}
            onBlur={() => setSecretTouched(true)}
            placeholder="JBSW Y3DP EHPK 3PXP"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            data-testid="input-secret"
            className="mt-1 h-10 w-full rounded-xl border border-border-strong bg-subtle px-3 font-mono text-sm text-primary placeholder:text-muted focus:border-accent"
          />
          <p className="mt-1 text-xs text-muted">
            Paste a Base32 key or full <code className="font-mono">otpauth://</code> URI
          </p>

          {secretTouched && secretValidation.error && (
            <p role="alert" data-testid="secret-error" className="mt-1 text-xs text-danger-text">
              {secretValidation.error}
            </p>
          )}

          {secretValidation.valid && secretValidation.weak && (
            <div
              role="status"
              data-testid="weak-secret-warning"
              className="mt-2 flex items-center gap-2 rounded-xl bg-warning-subtle px-3 py-2 text-xs text-warning-text"
            >
              <AlertIcon className="h-4 w-4 shrink-0" />
              <span>Short secret key (&lt; 80 bits). Consider using a longer key if possible.</span>
            </div>
          )}
        </div>

        <div>
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            data-testid="toggle-advanced"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-accent-text hover:underline"
          >
            <ChevronDownIcon
              className={`h-3.5 w-3.5 transition-transform ${showAdvanced ? 'rotate-180' : ''}`}
            />
            <span>
              Advanced settings ({algorithm} · {digits} digits ·{' '}
              {type === 'totp' ? `${periodValidation.value}s` : `HOTP #${counterValidation.value}`})
            </span>
          </button>

          {showAdvanced && (
            <div className="mt-2.5 space-y-2.5 rounded-xl border border-border-subtle bg-subtle p-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="ewa-type" className="block text-xs font-medium text-secondary">
                    Type
                  </label>
                  <select
                    id="ewa-type"
                    value={type}
                    onChange={(e) => setType(e.target.value as OtpType)}
                    data-testid="select-otp-type"
                    className="mt-1 h-9 w-full rounded-lg border border-border-strong bg-surface px-2 text-xs text-primary"
                  >
                    <option value="totp">TOTP (Time-based)</option>
                    <option value="hotp">HOTP (Counter-based)</option>
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="ewa-algorithm"
                    className="block text-xs font-medium text-secondary"
                  >
                    Algorithm
                  </label>
                  <select
                    id="ewa-algorithm"
                    value={algorithm}
                    onChange={(e) => setAlgorithm(e.target.value as HashAlgorithm)}
                    className="mt-1 h-9 w-full rounded-lg border border-border-strong bg-surface px-2 text-xs text-primary"
                  >
                    <option value="SHA-1">SHA-1</option>
                    <option value="SHA-256">SHA-256</option>
                    <option value="SHA-512">SHA-512</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="ewa-digits" className="block text-xs font-medium text-secondary">
                    Digits
                  </label>
                  <select
                    id="ewa-digits"
                    value={digits}
                    onChange={(e) => setDigits(Number(e.target.value) as OtpDigits)}
                    className="mt-1 h-9 w-full rounded-lg border border-border-strong bg-surface px-2 text-xs text-primary"
                  >
                    <option value={6}>6 digits</option>
                    <option value={7}>7 digits</option>
                    <option value={8}>8 digits</option>
                  </select>
                </div>

                {type === 'totp' ? (
                  <div>
                    <label
                      htmlFor="ewa-period"
                      className="block text-xs font-medium text-secondary"
                    >
                      Period (sec)
                    </label>
                    <input
                      id="ewa-period"
                      type="number"
                      step={1}
                      min={MIN_TOTP_PERIOD}
                      max={MAX_TOTP_PERIOD}
                      value={periodText}
                      onChange={(e) => setPeriodText(e.target.value)}
                      onBlur={() => {
                        if (!periodText.trim()) {
                          setPeriodText(String(DEFAULT_TOTP_PERIOD));
                        }
                      }}
                      className="mt-1 h-9 w-full rounded-lg border border-border-strong bg-surface px-2 text-xs text-primary"
                    />
                  </div>
                ) : (
                  <div>
                    <label
                      htmlFor="ewa-counter"
                      className="block text-xs font-medium text-secondary"
                    >
                      Initial Counter
                    </label>
                    <input
                      id="ewa-counter"
                      type="number"
                      step={1}
                      min={0}
                      value={counterText}
                      onChange={(e) => setCounterText(e.target.value)}
                      onBlur={() => {
                        if (!counterText.trim()) {
                          setCounterText('0');
                        }
                      }}
                      data-testid="input-hotp-counter"
                      className="mt-1 h-9 w-full rounded-lg border border-border-strong bg-surface px-2 text-xs text-primary"
                    />
                  </div>
                )}
              </div>

              {type === 'totp' && periodValidation.error && (
                <p role="alert" className="text-xs text-danger-text">
                  {periodValidation.error}
                </p>
              )}
              {type === 'hotp' && counterValidation.error && (
                <p role="alert" className="text-xs text-danger-text">
                  {counterValidation.error}
                </p>
              )}
            </div>
          )}
        </div>

        {secretValidation.valid && advancedValid && previewOtp.isValid && (
          <div
            data-testid="live-code-preview"
            className="rounded-2xl border border-border-subtle bg-subtle p-4"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md"
                  style={{
                    backgroundColor: matchedBrand.backgroundColor,
                    color: matchedBrand.foregroundColor,
                  }}
                >
                  <ServiceIcon
                    svgPath={matchedBrand.svgPath}
                    monogram={matchedBrand.monogram}
                    foregroundColor={matchedBrand.foregroundColor}
                    size="sm"
                    showBadge={false}
                  />
                </span>
                <span className="truncate text-xs font-semibold text-primary">
                  {resolvedDisplayName}
                </span>
              </div>
              <span className="shrink-0 text-[10px] font-semibold tracking-wider text-secondary uppercase">
                Live Code Preview
              </span>
            </div>

            <div className="mt-2.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span
                  data-testid="preview-otp-code"
                  className="font-mono text-[1.875rem] font-bold leading-none tracking-[0.1em] text-primary tabular-nums"
                >
                  {previewOtp.formattedCode}
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyPreview()}
                  aria-label={previewCopied ? 'Preview code copied' : 'Copy preview code'}
                  title={previewCopied ? 'Copied!' : 'Copy code'}
                  data-testid="preview-copy-button"
                  className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-colors ${
                    previewCopied
                      ? 'border-success/40 bg-success-subtle text-success-text'
                      : 'border-border-strong bg-surface text-secondary hover:bg-subtle-hover hover:text-primary'
                  }`}
                >
                  {previewCopied ? (
                    <CheckIcon className="h-4 w-4" />
                  ) : (
                    <CopyIcon className="h-4 w-4" />
                  )}
                </button>
              </div>
              {type === 'totp' && (
                <div className="flex-1">
                  <CountdownBar
                    period={periodValidation.value}
                    remainingSeconds={previewOtp.remainingSeconds}
                    progress={previewOtp.progress}
                    urgency={previewOtp.urgency}
                    compact={true}
                  />
                </div>
              )}
            </div>
          </div>
        )}

        {submitError && (
          <p role="alert" className="text-xs font-medium text-danger-text">
            {submitError}
          </p>
        )}
      </div>

      <div className="flex shrink-0 items-center justify-end gap-2.5 border-t border-border-subtle bg-surface px-6 py-4">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-border-strong bg-subtle px-4 text-sm font-medium text-primary hover:bg-subtle-hover"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={isSubmitting || !secretValidation.valid || !advancedValid}
          data-testid="submit-add-account"
          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl bg-accent px-4 text-sm font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
        >
          <PlusIcon className="h-4 w-4" />
          <span>{isSubmitting ? 'Adding...' : 'Add Account'}</span>
        </button>
      </div>
    </form>
  );
}
