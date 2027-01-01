import { useRef, type ReactNode } from 'react';
import { useFocusTrap } from '../hooks/useFocusTrap.js';

export interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  labelledBy: string;
  variant?: 'center' | 'sheet';
  maxWidthClass?: string;
  testId?: string;
  children: ReactNode;
}

export function Modal({
  isOpen,
  onClose,
  labelledBy,
  variant = 'center',
  maxWidthClass = 'max-w-md',
  testId,
  children,
}: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  useFocusTrap(panelRef, isOpen, onClose);

  if (!isOpen) {
    return null;
  }

  const containerLayout =
    variant === 'sheet'
      ? 'items-end sm:items-center justify-center p-0 sm:p-4'
      : 'items-center justify-center p-4';

  const panelRadius =
    variant === 'sheet'
      ? 'rounded-t-3xl pb-[env(safe-area-inset-bottom)] sm:rounded-[20px] sm:pb-0'
      : 'rounded-[20px]';

  return (
    <div
      className={`fixed inset-0 z-50 flex ${containerLayout} bg-overlay backdrop-blur-[2px]`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        data-testid={testId}
        style={{ boxShadow: 'var(--ewa-shadow-modal)' }}
        className={`w-full ${maxWidthClass} ${panelRadius} max-h-[92vh] overflow-y-auto border border-border-subtle bg-surface text-primary`}
      >
        {variant === 'sheet' && (
          <div
            aria-hidden="true"
            className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-border-strong sm:hidden"
          />
        )}
        {children}
      </div>
    </div>
  );
}
