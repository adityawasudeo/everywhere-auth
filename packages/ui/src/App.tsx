import { useCallback, useEffect, useRef, useState } from 'react';
import type { ImportSummary } from '@everywhere-auth/core';
import type { ClockProvider } from '@everywhere-auth/platform';
import { AccountGrid, type AccountSortBy } from './components/AccountGrid.js';
import { AddAccountFlow } from './components/AddAccountFlow.js';
import { AppHeader } from './components/AppHeader.js';
import { AppLockScreen } from './components/AppLockScreen.js';
import { CodeDetailModal } from './components/CodeDetailModal.js';
import { DeleteFlow } from './components/DeleteFlow.js';
import { ExportModal } from './components/ExportModal.js';
import { HamburgerMenu } from './components/HamburgerMenu.js';
import { ImportModal } from './components/ImportModal.js';
import { SecuritySettingsModal } from './components/SecuritySettingsModal.js';
import { Toast, type ToastMessage } from './components/Toast.js';
import { ClockProviderWrapper, type ClockSubscription } from './context/ClockContext.js';
import { ThemeProvider, type ThemePreference } from './context/ThemeContext.js';
import { VaultProvider, useVault, type CryptoWorkerClient } from './context/VaultContext.js';
import { useAutoLock } from './hooks/useAutoLock.js';

export interface AppProps {
  clock?: ClockProvider;
  clockSubscription?: ClockSubscription;
  cryptoWorker?: CryptoWorkerClient;
  initialThemePreference?: ThemePreference;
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
  const { status, errorMessage, accounts } = useVault();
  useAutoLock();

  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<AccountSortBy>('displayName');
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null);
  const [isAddOpen, setIsAddOpen] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isExportOpen, setIsExportOpen] = useState(false);
  const [isImportOpen, setIsImportOpen] = useState(false);
  const [deleteState, setDeleteState] = useState<{
    isOpen: boolean;
    targetId: string | null;
  }>({ isOpen: false, targetId: null });
  const [isSecurityOpen, setIsSecurityOpen] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastIdRef = useRef(0);

  const showToast = useCallback((text: string, tone: ToastMessage['tone'] = 'success') => {
    toastIdRef.current += 1;
    setToast({ id: toastIdRef.current, text, tone });
  }, []);

  useEffect(() => {
    if (status !== 'unlocked') {
      setSearchQuery('');
      setSelectedAccountId(null);
      setIsAddOpen(false);
      setIsMenuOpen(false);
      setIsExportOpen(false);
      setIsImportOpen(false);
      setDeleteState({ isOpen: false, targetId: null });
      setIsSecurityOpen(false);
      setToast(null);
    }
  }, [status]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 4_000);
    return () => clearTimeout(timer);
  }, [toast]);

  const selectedAccount =
    selectedAccountId !== null ? (accounts.find((a) => a.id === selectedAccountId) ?? null) : null;
  const deleteTargetAccount =
    deleteState.targetId !== null
      ? (accounts.find((a) => a.id === deleteState.targetId) ?? null)
      : null;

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
      />

      <main className="mx-auto max-w-[1120px] bg-canvas px-4 py-6 sm:px-6 lg:px-8">
        <AccountGrid
          accounts={accounts}
          searchQuery={searchQuery}
          sortBy={sortBy}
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
          onRequestDelete={(acc) => {
            setSelectedAccountId(null);
            setDeleteState({ isOpen: true, targetId: acc.id });
          }}
          onNotify={(msg) => showToast(msg)}
        />
      )}

      {isAddOpen && (
        <AddAccountFlow
          isOpen={true}
          onClose={() => setIsAddOpen(false)}
          onAdded={(name) => showToast(`Added "${name}"`)}
        />
      )}

      <HamburgerMenu
        isOpen={isMenuOpen}
        onClose={() => setIsMenuOpen(false)}
        onExport={() => setIsExportOpen(true)}
        onImport={() => setIsImportOpen(true)}
        onDeleteAccounts={() => setDeleteState({ isOpen: true, targetId: null })}
        onSecurity={() => setIsSecurityOpen(true)}
      />

      {isExportOpen && (
        <ExportModal
          isOpen={true}
          onClose={() => setIsExportOpen(false)}
          onExported={() => showToast('Encrypted backup saved')}
        />
      )}

      {isImportOpen && (
        <ImportModal
          isOpen={true}
          onClose={() => setIsImportOpen(false)}
          onImported={(summary) => showToast(formatImportSummaryToast(summary))}
        />
      )}

      {deleteState.isOpen && (
        <DeleteFlow
          isOpen={true}
          initialTarget={deleteTargetAccount}
          onClose={() => setDeleteState({ isOpen: false, targetId: null })}
          onDeleted={(name) => showToast(`Deleted "${name}"`)}
        />
      )}

      {isSecurityOpen && (
        <SecuritySettingsModal
          isOpen={true}
          onClose={() => setIsSecurityOpen(false)}
          onNotify={(msg) => showToast(msg)}
        />
      )}

      <Toast toast={toast} onDismiss={() => setToast(null)} />
    </div>
  );
}

export function App({ clock, clockSubscription, cryptoWorker, initialThemePreference }: AppProps) {
  return (
    <ClockProviderWrapper clock={clock} subscription={clockSubscription}>
      <ThemeProvider initialPreference={initialThemePreference}>
        <VaultProvider cryptoWorker={cryptoWorker}>
          <WorkspaceShell />
        </VaultProvider>
      </ThemeProvider>
    </ClockProviderWrapper>
  );
}
