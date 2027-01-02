import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { matchAccountsForHostname, type ImportSummary } from '@everywhere-auth/core';
import type { ClockProvider } from '@everywhere-auth/platform';
import { AccountGrid, type AccountSortBy } from './components/AccountGrid.js';
import { AddAccountFlow } from './components/AddAccountFlow.js';
import { AppHeader } from './components/AppHeader.js';
import { AppLockScreen } from './components/AppLockScreen.js';
import { CodeDetailModal } from './components/CodeDetailModal.js';
import { DeleteFlow } from './components/DeleteFlow.js';
import { ExportModal } from './components/ExportModal.js';
import { HamburgerMenu } from './components/HamburgerMenu.js';
import { QrCodeIcon, ShieldIcon } from './components/Icons.js';
import { ImportModal } from './components/ImportModal.js';
import { QrTransferModal } from './components/QrTransferModal.js';
import { SecuritySettingsModal } from './components/SecuritySettingsModal.js';
import { PairDeviceModal } from './components/sync/PairDeviceModal.js';
import { SyncSettingsModal } from './components/sync/SyncSettingsModal.js';
import { Toast, type ToastMessage } from './components/Toast.js';
import { ClockProviderWrapper, type ClockSubscription } from './context/ClockContext.js';
import { usePlatform } from './context/PlatformContext.js';
import { SyncProvider } from './context/SyncContext.js';
import { ThemeProvider, type ThemePreference } from './context/ThemeContext.js';
import {
  AUTOFILL_BANNER_DISMISSED_KEY,
  SECURITY_BANNER_DISMISSED_KEY,
  VaultProvider,
  useVault,
  type CryptoWorkerClient,
} from './context/VaultContext.js';
import { useAutoLock } from './hooks/useAutoLock.js';

export interface AppProps {
  clock?: ClockProvider;
  clockSubscription?: ClockSubscription;
  cryptoWorker?: CryptoWorkerClient;
  initialThemePreference?: ThemePreference;
  defaultSyncServerUrl?: string;
}

function formatImportSummaryToast(summary: ImportSummary): string {
  const parts: string[] = [];
  if (summary.added > 0) parts.push(`${summary.added} added`);
  if (summary.keptBoth > 0) parts.push(`${summary.keptBoth} kept both`);
  if (summary.overwritten > 0) parts.push(`${summary.overwritten} overwritten`);
  if (summary.skipped > 0) parts.push(`${summary.skipped} skipped`);
  return parts.length > 0 ? `Imported: ${parts.join(', ')}` : 'Import complete';
}

function WorkspaceShell() {
  const platform = usePlatform();
  const { status, errorMessage, accounts, isPassphraseProtected, wipeGeneration } = useVault();
  useAutoLock();

  const [activeTabHostname, setActiveTabHostname] = useState<string | null>(null);
  const [bannerDismissed, setBannerDismissed] = useState(true);
  const [autofillBannerDismissed, setAutofillBannerDismissed] = useState(true);
  const [isEnablingAutofillBanner, setIsEnablingAutofillBanner] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<AccountSortBy>('displayName');
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isQrTransferOpen, setIsQrTransferOpen] = useState(false);
  const [qrTransferInitialTab, setQrTransferInitialTab] = useState<'send' | 'receive'>('send');
  const [qrTransferInitialPayload, setQrTransferInitialPayload] = useState<string | null>(null);
  const [isDeleteOpen, setIsDeleteOpen] = useState(false);
  const [isSecurityOpen, setIsSecurityOpen] = useState(false);
  const [isSyncOpen, setIsSyncOpen] = useState(false);
  const [pairModalMode, setPairModalMode] = useState<'host' | 'join' | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastIdRef = useRef(0);

  const showToast = useCallback((text: string, tone: ToastMessage['tone'] = 'success') => {
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, text, tone });
  }, []);

  useEffect(() => {
    if (!platform.capabilities.supportsPassphraseVekWrap) {
      setBannerDismissed(true);
      return;
    }
    let active = true;
    void platform.secureStorage
      .getSecret(SECURITY_BANNER_DISMISSED_KEY)
      .then((val) => {
        if (active) {
          setBannerDismissed(val === '1');
        }
      })
      .catch(() => {
        if (active) {
          setBannerDismissed(false);
        }
      });
    return () => {
      active = false;
    };
  }, [platform, wipeGeneration]);

  useEffect(() => {
    const hasOverlay =
      platform.capabilities.hasAutofillOverlay === true && platform.autofillOverlay !== undefined;
    if (!hasOverlay || !platform.autofillOverlay) {
      setAutofillBannerDismissed(true);
      return;
    }
    let active = true;
    void Promise.all([
      platform.secureStorage.getSecret(AUTOFILL_BANNER_DISMISSED_KEY).catch(() => null),
      platform.autofillOverlay.isEnabled().catch(() => false),
    ]).then(([dismissedVal, enabled]) => {
      if (!active) return;
      if (dismissedVal === '1') {
        setAutofillBannerDismissed(true);
      } else if (enabled) {
        setAutofillBannerDismissed(true);
        void platform.secureStorage
          .setSecret(AUTOFILL_BANNER_DISMISSED_KEY, '1')
          .catch(() => undefined);
      } else {
        setAutofillBannerDismissed(false);
      }
    });
    return () => {
      active = false;
    };
  }, [platform, wipeGeneration]);

  useEffect(() => {
    const browserTab = platform.browserTab;
    if (!browserTab) {
      setActiveTabHostname(null);
      return;
    }
    let active = true;
    void browserTab
      .getActiveTabContext()
      .then((ctx) => {
        if (active) {
          setActiveTabHostname(ctx.hostname);
        }
      })
      .catch(() => undefined);

    const unsubscribe = browserTab.onActiveTabChanged?.((ctx) => {
      if (active) {
        setActiveTabHostname(ctx.hostname);
      }
    });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [platform]);

  const matchedAccountIds = useMemo(
    () =>
      activeTabHostname ? matchAccountsForHostname(accounts, activeTabHostname) : new Set<string>(),
    [accounts, activeTabHostname]
  );

  const showSecurityBanner =
    platform.capabilities.supportsPassphraseVekWrap === true &&
    !isPassphraseProtected &&
    !bannerDismissed;

  const showAutofillBanner =
    platform.capabilities.hasAutofillOverlay === true &&
    platform.autofillOverlay !== undefined &&
    !autofillBannerDismissed;

  const handleDismissBanner = () => {
    setBannerDismissed(true);
    void platform.secureStorage
      .setSecret(SECURITY_BANNER_DISMISSED_KEY, '1')
      .catch(() => undefined);
  };

  const markAutofillBannerDismissed = useCallback(() => {
    setAutofillBannerDismissed(true);
    void platform.secureStorage
      .setSecret(AUTOFILL_BANNER_DISMISSED_KEY, '1')
      .catch(() => undefined);
  }, [platform]);

  const handleEnableAutofillFromBanner = async () => {
    if (!platform.autofillOverlay || isEnablingAutofillBanner) {
      return;
    }
    setIsEnablingAutofillBanner(true);
    try {
      const granted = await platform.autofillOverlay.setEnabled(true);
      if (granted) {
        markAutofillBannerDismissed();
        showToast('Auto-suggest 2FA overlay enabled');
      } else {
        showToast('Site permission was not granted. Auto-suggest overlay remains off.', 'error');
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to enable auto-suggest overlay',
        'error'
      );
    } finally {
      setIsEnablingAutofillBanner(false);
    }
  };

  useEffect(() => {
    if (status !== 'unlocked') {
      setSearchQuery('');
      setSelectedAccountId(null);
      setIsAddOpen(false);
      setIsMenuOpen(false);
      setIsExportOpen(false);
      setIsImportOpen(false);
      setIsQrTransferOpen(false);
      setQrTransferInitialTab('send');
      setQrTransferInitialPayload(null);
      setIsDeleteOpen(false);
      setIsSecurityOpen(false);
      setIsSyncOpen(false);
      setPairModalMode(null);
      setToast(null);
    }
  }, [status]);

  useEffect(() => {
    if (wipeGeneration === 0) return;
    setSearchQuery('');
    setSelectedAccountId(null);
    setIsAddOpen(false);
    setIsMenuOpen(false);
    setIsExportOpen(false);
    setIsImportOpen(false);
    setIsQrTransferOpen(false);
    setQrTransferInitialTab('send');
    setQrTransferInitialPayload(null);
    setIsDeleteOpen(false);
    setIsSecurityOpen(false);
    setIsSyncOpen(false);
    setPairModalMode(null);
  }, [wipeGeneration]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4_000);
    return () => clearTimeout(timer);
  }, [toast]);

  const selectedAccount =
    selectedAccountId !== null ? (accounts.find((a) => a.id === selectedAccountId) ?? null) : null;

  if (status === 'loading') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-canvas px-4">
        <p className="text-sm text-secondary">Decrypting vault...</p>
      </main>
    );
  }

  if (status === 'error') {
    return (
      <main className="flex min-h-screen items-center justify-center bg-canvas px-4">
        <div
          role="alert"
          className="max-w-md rounded-2xl border border-danger-border bg-danger-subtle p-6 text-center text-sm text-danger-text"
        >
          {errorMessage ?? 'Unable to initialize vault'}
        </div>
      </main>
    );
  }

  if (status === 'locked') {
    return <AppLockScreen />;
  }

  return (
    <div className="min-h-screen bg-canvas text-primary">
      <AppHeader
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        onOpenMenu={() => setIsMenuOpen(true)}
        onOpenAdd={() => setIsAddOpen(true)}
        onOpenSync={() => setIsSyncOpen(true)}
      />

      <main className="mx-auto max-w-[1120px] space-y-4 bg-canvas px-4 py-6 sm:px-6 lg:px-8">
        {showSecurityBanner && (
          <div
            role="region"
            aria-label="Vault security recommendation"
            data-testid="extension-security-banner"
            className="flex flex-col gap-2.5 rounded-2xl border border-warning-border bg-warning-subtle px-3.5 py-3 text-xs text-warning-text sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-4"
          >
            <div className="flex min-w-0 items-start gap-2.5 sm:flex-1 sm:items-center">
              <ShieldIcon className="mt-0.5 h-4 w-4 shrink-0 sm:mt-0" />
              <p className="min-w-0 leading-relaxed font-medium">
                Stored locally in Chrome. Add an optional passphrase for stronger disk encryption.
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2 pl-6 sm:pl-0">
              <button
                type="button"
                onClick={() => setIsSecurityOpen(true)}
                data-testid="banner-set-passphrase"
                className="inline-flex min-h-[32px] items-center rounded-lg bg-accent px-3 text-xs font-medium text-accent-fg hover:bg-accent-hover"
              >
                Set Passphrase
              </button>
              <button
                type="button"
                onClick={handleDismissBanner}
                data-testid="banner-dismiss"
                className="inline-flex min-h-[32px] items-center rounded-lg border border-warning-border bg-surface px-3 text-xs font-medium text-primary hover:bg-subtle"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {showAutofillBanner && (
          <div
            role="region"
            aria-label="Auto-suggest 2FA overlay recommendation"
            data-testid="extension-autofill-banner"
            className="flex flex-col gap-2.5 rounded-2xl border border-border-subtle bg-accent-subtle px-3.5 py-3 text-xs text-primary sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-4"
          >
            <div className="flex min-w-0 items-start gap-2.5 sm:flex-1 sm:items-center">
              <QrCodeIcon className="mt-0.5 h-4 w-4 shrink-0 text-accent-text sm:mt-0" />
              <p className="min-w-0 leading-relaxed font-medium text-accent-text">
                Auto-suggest 2FA codes on login pages with a dismissible Fill overlay. Codes stay
                hidden until clicked.
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2 pl-6 sm:pl-0">
              <button
                type="button"
                disabled={isEnablingAutofillBanner}
                onClick={() => void handleEnableAutofillFromBanner()}
                data-testid="autofill-banner-enable"
                className="inline-flex min-h-[32px] items-center rounded-lg bg-accent px-3 text-xs font-medium text-accent-fg hover:bg-accent-hover disabled:opacity-50"
              >
                {isEnablingAutofillBanner ? 'Enabling...' : 'Enable'}
              </button>
              <button
                type="button"
                disabled={isEnablingAutofillBanner}
                onClick={markAutofillBannerDismissed}
                data-testid="autofill-banner-dismiss"
                className="inline-flex min-h-[32px] items-center rounded-lg border border-border-strong bg-surface px-3 text-xs font-medium text-primary hover:bg-subtle disabled:opacity-50"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        <AccountGrid
          accounts={accounts}
          searchQuery={searchQuery}
          sortBy={sortBy}
          activeTabHostname={activeTabHostname}
          matchedAccountIds={matchedAccountIds}
          onSortChange={setSortBy}
          onClearSearch={() => setSearchQuery('')}
          onSelectAccount={(acc) => setSelectedAccountId(acc.id)}
          onAddAccount={() => setIsAddOpen(true)}
          onImportBackup={() => setIsImportOpen(true)}
        />
      </main>

      {selectedAccount && (
        <CodeDetailModal
          account={selectedAccount}
          onClose={() => setSelectedAccountId(null)}
          onNotify={(msg) => showToast(msg)}
        />
      )}

      {isAddOpen && (
        <AddAccountFlow
          isOpen={true}
          onClose={() => setIsAddOpen(false)}
          onAdded={(name) => showToast(`Added "${name}"`)}
          onMigrationScanned={(rawUri) => {
            setIsAddOpen(false);
            setQrTransferInitialTab('receive');
            setQrTransferInitialPayload(rawUri);
            setIsQrTransferOpen(true);
          }}
        />
      )}

      <HamburgerMenu
        isOpen={isMenuOpen}
        onClose={() => setIsMenuOpen(false)}
        onExport={() => setIsExportOpen(true)}
        onImport={() => setIsImportOpen(true)}
        onQrTransfer={() => {
          setQrTransferInitialTab('send');
          setQrTransferInitialPayload(null);
          setIsQrTransferOpen(true);
        }}
        onSync={() => setIsSyncOpen(true)}
        onDeleteAccounts={() => setIsDeleteOpen(true)}
        onSecurity={() => setIsSecurityOpen(true)}
      />

      {isExportOpen && <ExportModal isOpen={true} onClose={() => setIsExportOpen(false)} />}

      {isImportOpen && (
        <ImportModal
          isOpen={true}
          onClose={() => setIsImportOpen(false)}
          onImported={(summary) => showToast(formatImportSummaryToast(summary))}
        />
      )}

      {isQrTransferOpen && (
        <QrTransferModal
          isOpen={true}
          initialTab={qrTransferInitialTab}
          initialPayload={qrTransferInitialPayload}
          onConsumeInitialPayload={() => setQrTransferInitialPayload(null)}
          onClose={() => {
            setIsQrTransferOpen(false);
            setQrTransferInitialPayload(null);
          }}
          onImported={(summary) => showToast(formatImportSummaryToast(summary))}
          onNotify={(msg) => showToast(msg)}
        />
      )}

      {isDeleteOpen && (
        <DeleteFlow
          isOpen={true}
          onClose={() => setIsDeleteOpen(false)}
          onDeleted={(name) => showToast(`Deleted "${name}"`)}
        />
      )}

      {isSecurityOpen && (
        <SecuritySettingsModal
          isOpen={true}
          onClose={() => setIsSecurityOpen(false)}
          onNotify={(msg) => showToast(msg)}
          onAutofillOverlayEnabled={markAutofillBannerDismissed}
        />
      )}

      {isSyncOpen && (
        <SyncSettingsModal
          isOpen={true}
          onClose={() => setIsSyncOpen(false)}
          onOpenPair={(mode) => setPairModalMode(mode)}
          onNotify={(msg) => showToast(msg)}
        />
      )}

      {pairModalMode !== null && (
        <PairDeviceModal
          isOpen={true}
          initialMode={pairModalMode}
          onClose={() => setPairModalMode(null)}
          onPaired={(msg) => showToast(msg)}
        />
      )}

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}

export function App({
  clock,
  clockSubscription,
  cryptoWorker,
  initialThemePreference,
  defaultSyncServerUrl,
}: AppProps) {
  return (
    <ClockProviderWrapper clock={clock} subscription={clockSubscription}>
      <ThemeProvider initialPreference={initialThemePreference}>
        <VaultProvider cryptoWorker={cryptoWorker}>
          <SyncProvider defaultSyncServerUrl={defaultSyncServerUrl}>
            <WorkspaceShell />
          </SyncProvider>
        </VaultProvider>
      </ThemeProvider>
    </ClockProviderWrapper>
  );
}
