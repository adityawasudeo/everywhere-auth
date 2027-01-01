import { AlertIcon, CheckIcon, CloseIcon } from './Icons.js';

export interface ToastMessage {
  id: number;
  text: string;
  tone?: 'success' | 'error' | 'info';
}

export interface ToastProps {
  toast: ToastMessage | null;
  onDismiss: () => void;
}

export function Toast({ toast, onDismiss }: ToastProps) {
  if (!toast) {
    return null;
  }

  const tone = toast.tone ?? 'success';
  const containerClasses =
    tone === 'error'
      ? 'border-danger-border bg-surface text-danger-text'
      : tone === 'success'
        ? 'border-success/35 bg-surface text-primary'
        : 'border-border-strong bg-surface text-primary';

  const iconClasses =
    tone === 'error'
      ? 'text-danger-text'
      : tone === 'success'
        ? 'text-success-text'
        : 'text-accent-text';

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-30 flex justify-center px-4 sm:bottom-5">
      <div
        role="status"
        aria-live="polite"
        data-testid="toast-banner"
        style={{ boxShadow: 'var(--ewa-shadow-modal)' }}
        className={`pointer-events-auto flex max-w-full items-center gap-2.5 rounded-full border px-4 py-2.5 text-sm font-medium ${containerClasses}`}
      >
        {tone === 'error' ? (
          <AlertIcon className={`h-4 w-4 shrink-0 ${iconClasses}`} />
        ) : (
          <CheckIcon className={`h-4 w-4 shrink-0 ${iconClasses}`} />
        )}
        <span className="truncate">{toast.text}</span>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className="ml-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-secondary hover:bg-subtle hover:text-primary"
        >
          <CloseIcon className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
