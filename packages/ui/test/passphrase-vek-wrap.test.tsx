import {
  VEK_STORAGE_KEY,
  WRAPPED_VEK_STORAGE_KEY,
  unwrapVekWithPassphrase,
  wrapVekWithPassphrase,
} from '@everywhere-auth/core';
import { ControllableTestClock, createMockPlatformAdapter } from '@everywhere-auth/platform';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';
import type { ClockSubscription } from '../src/context/ClockContext.js';
import { PlatformProvider } from '../src/context/PlatformContext.js';
import { SESSION_VEK_STORAGE_KEY, type CryptoWorkerClient } from '../src/context/VaultContext.js';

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

describe('Optional Passphrase VEK Wrapping (Chrome Extension mode)', () => {
  it('unlocks zero-friction by default, persists banner dismissal, wraps/unwraps VEK, handles lock/backoff/external clear, and disables cleanly', async () => {
    const user = userEvent.setup();
    const harness = createClockHarness(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({
      clock: harness.clock,
      capabilities: {
        platform: 'chrome-extension',
        supportsPassphraseVekWrap: true,
        hasTabQrScanner: true,
      },
    });

    const wrapSpy = vi.fn(wrapVekWithPassphrase);
    const unwrapSpy = vi.fn(unwrapVekWithPassphrase);
    const worker: CryptoWorkerClient = {
      exportVaultToEwa: vi.fn(),
      importVaultFromEwa: vi.fn(),
      hashPin: vi.fn(),
      verifyPin: vi.fn(),
      wrapVek: wrapSpy,
      unwrapVek: unwrapSpy,
    };

    // 1. Default zero-friction startup shows recommendation banner
    const view1 = render(
      <PlatformProvider adapter={adapter}>
        <App clock={harness.clock} clockSubscription={harness.subscription} cryptoWorker={worker} />
      </PlatformProvider>
    );
    await screen.findByTestId('empty-state');
    expect(screen.getByTestId('extension-security-banner')).toBeInTheDocument();

    // 2. Dismissing banner persists across remount
    await user.click(screen.getByTestId('banner-dismiss'));
    expect(screen.queryByTestId('extension-security-banner')).not.toBeInTheDocument();
    view1.unmount();

    const view2 = render(
      <PlatformProvider adapter={adapter}>
        <App clock={harness.clock} clockSubscription={harness.subscription} cryptoWorker={worker} />
      </PlatformProvider>
    );
    await screen.findByTestId('empty-state');
    expect(screen.queryByTestId('extension-security-banner')).not.toBeInTheDocument();

    // Add an account so we verify vault decryption across lock/unlock
    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-display-name'), 'GitHub Work');
    await user.type(screen.getByTestId('input-issuer'), 'GitHub');
    await user.type(screen.getByTestId('input-secret'), RFC_SECRET);
    await user.click(screen.getByTestId('submit-add-account'));
    await screen.findByTestId('account-grid');

    // 3. Enable optional passphrase via Security Settings (also test 15m auto-lock option)
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-security'));
    await screen.findByTestId('security-settings-modal');

    await user.selectOptions(screen.getByTestId('autolock-select'), '15');
    expect(adapter.mockControls.getLastNotifiedAutoLockMinutes()).toBe(15);

    await user.type(screen.getByTestId('setup-pin-input'), 'correct-horse-battery');
    await user.type(screen.getByTestId('setup-pin-confirm'), 'correct-horse-battery');
    await user.click(screen.getByTestId('enable-pin-button'));

    await screen.findByTestId('security-lock-now');
    expect(wrapSpy).toHaveBeenCalledTimes(1);
    expect(await adapter.secureStorage.getSecret(VEK_STORAGE_KEY)).toBeNull();
    expect(await adapter.secureStorage.getSecret(WRAPPED_VEK_STORAGE_KEY)).not.toBeNull();
    expect(adapter.mockControls.getSessionSecret(SESSION_VEK_STORAGE_KEY)).not.toBeNull();

    // 4. Lock Now clears sessionStorage and renders passphrase AppLockScreen
    await user.click(screen.getByTestId('security-lock-now'));
    await screen.findByTestId('app-lock-screen');
    expect(adapter.mockControls.getSessionSecret(SESSION_VEK_STORAGE_KEY)).toBeNull();

    // 5. Wrong passphrase triggers error & 3rd failure engages lockout backoff
    for (let i = 0; i < 3; i++) {
      await user.type(screen.getByTestId('unlock-pin-input'), 'wrong-passphrase');
      await user.click(screen.getByTestId('unlock-pin-submit'));
      await screen.findByTestId('unlock-error');
    }
    expect(screen.getByTestId('unlock-error')).toHaveTextContent('Too many attempts');

    // Advance past 2s backoff and unlock with correct passphrase
    act(() => {
      harness.advance(3_000);
    });
    await waitFor(() => {
      expect(screen.getByTestId('unlock-pin-submit')).toBeDisabled(); // disabled only because input empty
    });
    await user.type(screen.getByTestId('unlock-pin-input'), 'correct-horse-battery');
    await user.click(screen.getByTestId('unlock-pin-submit'));
    await screen.findByTestId('account-grid');
    expect(screen.getByText('GitHub Work')).toBeInTheDocument();
    expect(unwrapSpy).toHaveBeenCalled();

    // 6. External session clear (e.g. background alarm) immediately locks UI
    act(() => {
      adapter.mockControls.clearSessionAndNotify();
    });
    await screen.findByTestId('app-lock-screen');

    // Unlock again and disable passphrase protection
    await user.type(screen.getByTestId('unlock-pin-input'), 'correct-horse-battery');
    await user.click(screen.getByTestId('unlock-pin-submit'));
    await screen.findByTestId('account-grid');

    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-security'));
    await screen.findByTestId('remove-pin-input');

    // Wrong current passphrase rejected
    await user.type(screen.getByTestId('remove-pin-input'), 'not-the-passphrase');
    await user.click(screen.getByTestId('remove-pin-button'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Current passphrase is incorrect');

    // Correct current passphrase restores raw VEK, deletes wrapped VEK, and clears session
    await user.type(screen.getByTestId('remove-pin-input'), 'correct-horse-battery');
    await user.click(screen.getByTestId('remove-pin-button'));
    await screen.findByTestId('enable-pin-button');

    expect(await adapter.secureStorage.getSecret(VEK_STORAGE_KEY)).not.toBeNull();
    expect(await adapter.secureStorage.getSecret(WRAPPED_VEK_STORAGE_KEY)).toBeNull();
    expect(adapter.mockControls.getSessionSecret(SESSION_VEK_STORAGE_KEY)).toBeNull();

    view2.unmount();
  });

  it('fails closed into error state when ewa_wrapped_vek_v1 is corrupted', async () => {
    const adapter = createMockPlatformAdapter({
      capabilities: {
        platform: 'chrome-extension',
        supportsPassphraseVekWrap: true,
      },
    });
    await adapter.secureStorage.setSecret(WRAPPED_VEK_STORAGE_KEY, '{"corrupt":true}');

    render(
      <PlatformProvider adapter={adapter}>
        <App />
      </PlatformProvider>
    );

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Vault passphrase metadata is corrupted');
  });
});
