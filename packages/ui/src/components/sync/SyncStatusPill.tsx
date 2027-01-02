import { useSync, type SyncStatus } from '../../context/SyncContext.js';

export interface SyncStatusPillProps {
  onClick: () => void;
}

const STATUS_META: Record<SyncStatus, { label: string; dotClass: string; pillClass: string }> = {
  disabled: {
    label: 'Sync Off',
    dotClass: 'bg-muted',
    pillClass:
      'border-border-subtle bg-subtle text-secondary hover:bg-subtle-hover hover:text-primary',
  },
  idle: {
    label: 'Synced',
    dotClass: 'bg-success',
    pillClass: 'border-border-subtle bg-subtle text-secondary hover:bg-subtle-hover',
  },
  synced: {
    label: 'Synced',
    dotClass: 'bg-success',
    pillClass: 'border-border-subtle bg-success-subtle text-success-text hover:opacity-90',
  },
  syncing: {
    label: 'Syncing',
    dotClass: 'bg-accent animate-pulse',
    pillClass: 'border-border-subtle bg-accent-subtle text-accent-text hover:opacity-90',
  },
  offline: {
    label: 'Offline',
    dotClass: 'bg-warning',
    pillClass: 'border-warning-border bg-warning-subtle text-warning-text hover:opacity-90',
  },
  auth_error: {
    label: 'Action Required',
    dotClass: 'bg-danger',
    pillClass: 'border-danger-border bg-danger-subtle text-danger-text hover:opacity-90',
  },
  error: {
    label: 'Action Required',
    dotClass: 'bg-danger',
    pillClass: 'border-danger-border bg-danger-subtle text-danger-text hover:opacity-90',
  },
};

export function SyncStatusPill({ onClick }: SyncStatusPillProps) {
  const { isSupported, isEnabled, status } = useSync();

  if (!isSupported) {
    return null;
  }

  const effectiveStatus: SyncStatus = isEnabled ? status : 'disabled';
  const meta = STATUS_META[effectiveStatus];

  return (
    <button
      type="button"
      onClick={onClick}
      data-testid="sync-status-pill"
      data-sync-status={effectiveStatus}
      aria-label={`Sync status: ${meta.label}. Open sync settings`}
      className={`inline-flex h-10 min-w-[40px] shrink-0 items-center justify-center gap-1.5 rounded-xl border px-2.5 text-xs font-medium transition-colors sm:px-3 ${meta.pillClass}`}
    >
      <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${meta.dotClass}`} />
      <span className="hidden sm:inline">{meta.label}</span>
    </button>
  );
}
