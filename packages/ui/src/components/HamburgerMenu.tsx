import { useRef } from 'react';
import { useSync } from '../context/SyncContext.js';
import { useTheme, type ThemePreference } from '../context/ThemeContext.js';
import { useVault } from '../context/VaultContext.js';
import { useFocusTrap } from '../hooks/useFocusTrap.js';
import {
  AppLogo,
  CloseIcon,
  DownloadIcon,
  LockIcon,
  QrCodeIcon,
  RefreshIcon,
  TrashIcon,
  UploadIcon,
} from './Icons.js';

export interface HamburgerMenuProps {
  isOpen: boolean;
  onClose: () => void;
  onExport: () => void;
  onImport: () => void;
  onQrTransfer: () => void;
  onSync?: () => void;
  onDeleteAccounts: () => void;
  onSecurity: () => void;
}

const THEME_OPTIONS: readonly { value: ThemePreference; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

export function HamburgerMenu({
  isOpen,
  onClose,
  onExport,
  onImport,
  onQrTransfer,
  onSync,
  onDeleteAccounts,
  onSecurity,
}: HamburgerMenuProps) {
  const drawerRef = useRef<HTMLDivElement>(null);
  useFocusTrap(drawerRef, isOpen, onClose);
  const { isSupported: supportsSync } = useSync();
  const { preference, setPreference } = useTheme();
  const { hasPinLock, lockNow } = useVault();

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex bg-overlay backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label="Navigation menu"
        data-testid="hamburger-menu"
        style={{ boxShadow: 'var(--ewa-shadow-modal)' }}
        className="flex h-full w-72 max-w-[85vw] flex-col justify-between border-r border-border-subtle bg-surface px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] pt-[calc(1.25rem+env(safe-area-inset-top))] text-primary"
      >
        <div>
          <div className="flex items-center justify-between border-b border-border-subtle pb-4">
            <div className="flex items-center gap-2.5">
              <AppLogo size="md" />
              <div>
                <p className="text-sm font-semibold text-primary">Everywhere Auth</p>
                <p className="text-xs text-muted">Standalone Vault</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close menu"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-secondary hover:bg-subtle hover:text-primary"
            >
              <CloseIcon className="h-5 w-5" />
            </button>
          </div>

          <nav aria-label="Vault actions" className="mt-4 space-y-1.5">
            <button
              type="button"
              onClick={() => {
                onClose();
                onExport();
              }}
              data-testid="menu-export"
              className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-primary hover:bg-subtle"
            >
              <DownloadIcon className="h-4 w-4 text-secondary" />
              <span>Export Credentials (.ewa)</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onClose();
                onImport();
              }}
              data-testid="menu-import"
              className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-primary hover:bg-subtle"
            >
              <UploadIcon className="h-4 w-4 text-secondary" />
              <span>Import Accounts (.ewa)</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onClose();
                onQrTransfer();
              }}
              data-testid="menu-qr-transfer"
              className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-primary hover:bg-subtle"
            >
              <QrCodeIcon className="h-4 w-4 text-secondary" />
              <span>Transfer via QR (Bulk)</span>
            </button>

            {supportsSync && onSync && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onSync();
                }}
                data-testid="menu-sync"
                className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-primary hover:bg-subtle"
              >
                <RefreshIcon className="h-4 w-4 text-secondary" />
                <span>Zero-Knowledge Sync</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                onClose();
                onDeleteAccounts();
              }}
              data-testid="menu-delete"
              className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-primary hover:bg-subtle"
            >
              <TrashIcon className="h-4 w-4 text-secondary" />
              <span>Delete Accounts</span>
            </button>

            <button
              type="button"
              onClick={() => {
                onClose();
                onSecurity();
              }}
              data-testid="menu-security"
              className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-primary hover:bg-subtle"
            >
              <LockIcon className="h-4 w-4 text-secondary" />
              <span>Security &amp; App Lock</span>
            </button>

            {hasPinLock && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  lockNow();
                }}
                data-testid="menu-lock-now"
                className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 text-left text-sm font-medium text-accent-text hover:bg-accent-subtle"
              >
                <LockIcon className="h-4 w-4" />
                <span>Lock Vault Now</span>
              </button>
            )}
          </nav>
        </div>

        <div className="border-t border-border-subtle pt-4">
          <p className="text-xs font-medium text-secondary">Appearance</p>
          <div
            role="group"
            aria-label="Theme preference"
            className="mt-2 grid grid-cols-3 gap-1 rounded-xl border border-border-subtle bg-subtle p-1"
          >
            {THEME_OPTIONS.map((opt) => {
              const selected = preference === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={selected}
                  data-testid={`theme-option-${opt.value}`}
                  onClick={() => void setPreference(opt.value)}
                  className={`min-h-[36px] rounded-lg text-xs font-medium transition-colors ${
                    selected ? 'bg-accent text-accent-fg' : 'text-secondary hover:text-primary'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
