import { ControllableTestClock, createMockPlatformAdapter } from '@everywhere-auth/platform';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App.js';
import type { ClockSubscription } from '../src/context/ClockContext.js';
import { PlatformProvider } from '../src/context/PlatformContext.js';
import { PIN_HASH_STORAGE_KEY } from '../src/context/VaultContext.js';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

function createClockHarness(initialMs: number) {
  const clock = new ControllableTestClock(initialMs);
  const listeners = new Set<() => void>();
  const subscription: ClockSubscription = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    clock,
    subscription,
    advance(ms: number) {
      clock.advanceBy(ms);
      for (const l of listeners) l();
    },
  };
}

describe('Double-Confirmation Delete & App Lock', () => {
  it('requires double confirmation to delete, supports PIN lockout backoff, biometrics, auto-lock, remove PIN, and wipe', async () => {
    const user = userEvent.setup();
    const harness = createClockHarness(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({
      clock: harness.clock,
      capabilities: { platform: 'macos', hasBiometrics: true },
    });
    adapter.mockControls.setBiometricsAvailable(true);
    adapter.mockControls.setNextBiometricResult(true);

    const { unmount } = render(
      <PlatformProvider adapter={adapter}>
        <App clock={harness.clock} clockSubscription={harness.subscription} />
      </PlatformProvider>
    );

    await screen.findByTestId('empty-state');

    // Add 2 accounts
    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-display-name'), 'KeepMe');
    await user.type(screen.getByTestId('input-secret'), RFC_SECRET);
    await user.click(screen.getByTestId('submit-add-account'));

    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-display-name'), 'DeleteMe');
    await user.type(screen.getByTestId('input-secret'), RFC_SECRET);
    await user.click(screen.getByTestId('submit-add-account'));

    await waitFor(() => expect(screen.getAllByTestId('account-tile')).toHaveLength(2));

    // Delete via Hamburger menu: cancel step 1 -> preserves
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-delete'));
    await user.click(screen.getByRole('button', { name: 'Delete DeleteMe' }));
    await user.click(screen.getByTestId('delete-cancel-1'));
    expect(screen.getAllByTestId('account-tile')).toHaveLength(2);

    // Cancel step 2 -> preserves
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-delete'));
    await user.click(screen.getByRole('button', { name: 'Delete DeleteMe' }));
    await user.click(screen.getByTestId('delete-continue-1'));
    expect(screen.getByTestId('delete-confirm-final')).toBeDisabled();
    await user.click(screen.getByTestId('delete-cancel-2'));
    expect(screen.getAllByTestId('account-tile')).toHaveLength(2);

    // Confirm step 2 -> deletes
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-delete'));
    await user.click(screen.getByRole('button', { name: 'Delete DeleteMe' }));
    await user.click(screen.getByTestId('delete-continue-1'));
    await user.click(screen.getByTestId('delete-confirm-checkbox'));
    await user.click(screen.getByTestId('delete-confirm-final'));

    await waitFor(() => expect(screen.getAllByTestId('account-tile')).toHaveLength(1));
    expect(screen.queryByText('DeleteMe')).not.toBeInTheDocument();

    // Enable PIN Lock (reject whitespace-only PIN)
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-security'));
    await user.type(screen.getByTestId('setup-pin-input'), '    ');
    await user.type(screen.getByTestId('setup-pin-confirm'), '    ');
    await user.click(screen.getByTestId('enable-pin-button'));
    expect(screen.getByRole('alert')).toHaveTextContent(/non-whitespace/i);

    await user.clear(screen.getByTestId('setup-pin-input'));
    await user.clear(screen.getByTestId('setup-pin-confirm'));
    await user.type(screen.getByTestId('setup-pin-input'), '2468');
    await user.type(screen.getByTestId('setup-pin-confirm'), '2468');
    await user.click(screen.getByTestId('enable-pin-button'));
    await screen.findByTestId('security-lock-now', {}, { timeout: 5000 });
    await user.click(screen.getByTestId('security-lock-now'));

    // Locked screen hides all accounts
    await screen.findByTestId('app-lock-screen');
    expect(screen.queryByText('KeepMe')).not.toBeInTheDocument();

    // 3 wrong PIN attempts trigger 2s backoff immediately on 3rd failure
    for (let i = 0; i < 3; i++) {
      await user.type(screen.getByTestId('unlock-pin-input'), '9999');
      await user.click(screen.getByTestId('unlock-pin-submit'));
      await screen.findByTestId('unlock-error', {}, { timeout: 5000 });
    }
    expect(screen.getByTestId('unlock-error')).toHaveTextContent(/Try again in 2s/i);
    expect(screen.getByTestId('unlock-pin-submit')).toBeDisabled();

    // Lockout persists across remount
    unmount();
    render(
      <PlatformProvider adapter={adapter}>
        <App clock={harness.clock} clockSubscription={harness.subscription} />
      </PlatformProvider>
    );
    await screen.findByTestId('app-lock-screen');
    expect(screen.getByTestId('unlock-error')).toHaveTextContent(/Try again in 2s/i);

    // Advance clock past 2s cooldown -> unlock with correct PIN succeeds
    harness.advance(2_500);
    await waitFor(() => expect(screen.queryByTestId('unlock-error')).not.toBeInTheDocument());
    await user.type(screen.getByTestId('unlock-pin-input'), '2468');
    await user.click(screen.getByTestId('unlock-pin-submit'));
    await waitFor(() => expect(screen.getByText('KeepMe')).toBeInTheDocument());

    // Inactivity auto-lock triggers after 2 minutes via clock advance
    harness.advance(2 * 60_000 + 100);
    await screen.findByTestId('app-lock-screen');
    expect(screen.queryByText('KeepMe')).not.toBeInTheDocument();

    // Biometric unlock restores vault
    await user.click(screen.getByTestId('unlock-biometrics'));
    await waitFor(() => expect(screen.getByText('KeepMe')).toBeInTheDocument());

    // Remove PIN: wrong current PIN rejected, correct PIN removes lock
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-security'));
    await user.type(screen.getByTestId('remove-pin-input'), '0000');
    await user.click(screen.getByTestId('remove-pin-button'));
    await waitFor(() => expect(screen.getByText(/Current PIN is incorrect/i)).toBeInTheDocument());

    await user.type(screen.getByTestId('remove-pin-input'), '2468');
    await user.click(screen.getByTestId('remove-pin-button'));
    await screen.findByTestId('setup-pin-input', {}, { timeout: 5000 });

    // Wipe all data
    await user.click(screen.getByTestId('wipe-data-trigger'));
    await user.click(screen.getByTestId('wipe-data-confirm'));
    await screen.findByTestId('empty-state');
  }, 30_000);

  it('fails closed when stored App Lock PIN metadata is corrupted', async () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({ clock });
    await adapter.secureStorage.setSecret(PIN_HASH_STORAGE_KEY, '{corrupted-json');

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/corrupted/i);
    expect(screen.queryByTestId('empty-state')).not.toBeInTheDocument();
  });
});
