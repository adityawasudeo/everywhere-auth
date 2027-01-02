import { ControllableTestClock, createMockPlatformAdapter } from '@everywhere-auth/platform';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';
import { PlatformProvider } from '../src/context/PlatformContext.js';
import { THEME_STORAGE_KEY } from '../src/context/ThemeContext.js';

describe('Theme & Accessibility', () => {
  it('persists Light/Dark theme preference via PlatformAdapter, resolves system theme, and traps focus in dialogs', async () => {
    const user = userEvent.setup();
    const clock = new ControllableTestClock(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({ clock });

    const listeners: Array<(e: MediaQueryListEvent) => void> = [];
    const matchMediaMock = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => listeners.push(cb),
      removeEventListener: (_: string, cb: (e: MediaQueryListEvent) => void) => {
        const idx = listeners.indexOf(cb);
        if (idx >= 0) listeners.splice(idx, 1);
      },
    }));
    vi.stubGlobal('matchMedia', matchMediaMock);

    try {
      const { unmount } = render(
        <PlatformProvider adapter={adapter}>
          <App clock={clock} />
        </PlatformProvider>
      );

      await screen.findByTestId('empty-state');
      expect(document.documentElement.dataset.theme).toBe('light');

      const menuBtn = screen.getByTestId('menu-button');
      await user.click(menuBtn);
      const drawer = screen.getByTestId('hamburger-menu');
      expect(drawer).toHaveAttribute('role', 'dialog');
      expect(drawer).toHaveAttribute('aria-modal', 'true');
      expect(drawer.contains(document.activeElement)).toBe(true);

      // Shift+Tab from first focusable wraps inside drawer
      await user.tab({ shift: true });
      expect(drawer.contains(document.activeElement)).toBe(true);

      await user.click(screen.getByTestId('theme-option-light'));
      expect(document.documentElement.dataset.theme).toBe('light');
      expect(await adapter.secureStorage.getSecret(THEME_STORAGE_KEY)).toBe('light');

      // Escape closes drawer and restores focus to trigger button
      await user.keyboard('{Escape}');
      expect(screen.queryByTestId('hamburger-menu')).not.toBeInTheDocument();
      expect(menuBtn).toHaveFocus();

      // Re-open menu and switch to dark
      await user.click(menuBtn);
      await user.click(screen.getByTestId('theme-option-dark'));
      await user.keyboard('{Escape}');
      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(await adapter.secureStorage.getSecret(THEME_STORAGE_KEY)).toBe('dark');

      unmount();

      // Remount restores dark theme from secureStorage
      render(
        <PlatformProvider adapter={adapter}>
          <App clock={clock} />
        </PlatformProvider>
      );
      await screen.findByTestId('empty-state');
      await waitFor(() => {
        expect(document.documentElement.dataset.theme).toBe('dark');
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
