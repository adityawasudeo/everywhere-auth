import { PlusIcon, ShieldIcon, UploadIcon } from './Icons.js';

export interface EmptyStateProps {
  onAddAccount: () => void;
  onImportBackup: () => void;
}

export function EmptyState({ onAddAccount, onImportBackup }: EmptyStateProps) {
  return (
    <section
      data-testid="empty-state"
      className="mx-auto mt-10 max-w-lg rounded-[20px] border border-border-subtle bg-surface p-8 text-center"
      style={{ boxShadow: 'var(--ewa-shadow-card)' }}
    >
      <div className="mx-auto inline-flex h-14 w-14 items-center justify-center rounded-2xl bg-accent-subtle text-accent-text">
        <ShieldIcon className="h-7 w-7" />
      </div>
      <h2 className="mt-4 text-xl font-semibold text-primary">No accounts yet</h2>
      <p className="mt-2 text-sm text-secondary">
        Your 2FA secrets are encrypted locally on this device with zero cloud dependencies.
      </p>
      <div className="mt-6 flex flex-col gap-2.5 sm:flex-row sm:justify-center">
        <button
          type="button"
          onClick={onAddAccount}
          data-testid="empty-add-button"
          className="inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-accent px-5 py-2.5 text-sm font-medium text-accent-fg hover:bg-accent-hover"
        >
          <PlusIcon className="h-4 w-4 shrink-0" />
          <span>Add Your First Account</span>
        </button>
        <button
          type="button"
          onClick={onImportBackup}
          data-testid="empty-import-button"
          className="inline-flex min-h-[44px] items-center justify-center gap-2 whitespace-nowrap rounded-xl border border-border-strong bg-subtle px-5 py-2.5 text-sm font-medium text-primary hover:bg-subtle-hover"
        >
          <UploadIcon className="h-4 w-4 shrink-0" />
          <span>Import Backup (.ewa)</span>
        </button>
      </div>
    </section>
  );
}
