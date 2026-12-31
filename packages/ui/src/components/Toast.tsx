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
  const toneClasses =
    tone === 'error'
      ? 'border-danger-border bg-danger-subtle text-danger-text'
      : tone === 'success'
        ? 'border-border-subtle bg-success-subtle text-success-text'
        : 'border-border-subtle bg-surface text-primary';

  return (
    <div className="pointer-events-none fixed inset-x-0 top-4 z-[60] flex justify-center px-4 sm:top-auto sm:bottom-5">
      <div
        role="status"
        aria-live="polite"
        data-testid="toast-banner"
        style={{ boxShadow: 'var(--ewa-shadow-modal)' }}
        className={`pointer-events-auto flex items-center gap-2.5 rounded-full border px-4 py-2.5 text-sm font-medium ${toneClasses}`}
      >
        {tone === 'error' ? (
          <AlertIcon className="h-4 w-4 shrink-0" />
        ) : (
          <CheckIcon className="h-4 w-4 shrink-0" />
        )}
        <span>{toast.text}</span>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss notification"
          className="ml-1 rounded-full p-0.5 opacity-80 hover:opacity-100"
        >
          <CloseIcon className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
