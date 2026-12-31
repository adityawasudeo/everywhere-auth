import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getVisibleFocusables(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => el.offsetParent !== null || el.getClientRects().length > 0
  );
}

export function useFocusTrap(
  containerRef: RefObject<HTMLElement | null>,
  isOpen: boolean,
  onClose: () => void
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const previousActive =
      typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null;
    const container = containerRef.current;

    if (container) {
      const focusables = getVisibleFocusables(container);
      const fallbackFocusables =
        focusables.length > 0
          ? focusables
          : Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
      if (fallbackFocusables.length > 0 && !container.contains(document.activeElement)) {
        fallbackFocusables[0]!.focus();
      }
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (event.defaultPrevented) {
          return;
        }
        event.stopPropagation();
        onCloseRef.current();
        return;
      }

      if (event.key === 'Tab' && container) {
        const visible = getVisibleFocusables(container);
        const focusables =
          visible.length > 0
            ? visible
            : Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
        if (focusables.length === 0) {
          event.preventDefault();
          return;
        }
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        const active = document.activeElement;
        if (!active || !container.contains(active)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
          return;
        }
        if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      if (
        previousActive &&
        previousActive.isConnected &&
        typeof previousActive.focus === 'function'
      ) {
        previousActive.focus();
      }
    };
  }, [containerRef, isOpen]);
}
