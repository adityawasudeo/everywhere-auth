import { encodeMigrationBatches } from '@everywhere-auth/core';
import { ControllableTestClock, createMockPlatformAdapter } from '@everywhere-auth/platform';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App.js';
import { PlatformProvider } from '../src/context/PlatformContext.js';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('Chrome Extension activeTab Domain Sorting & Browser QR Capture', () => {
  it('groups matching accounts under Suggested for <hostname> and hides grouping during search', async () => {
    const user = userEvent.setup();
    const clock = new ControllableTestClock(59_000);
    const adapter = createMockPlatformAdapter({
      clock,
      capabilities: {
        platform: 'chrome-extension',
        supportsPassphraseVekWrap: true,
        hasTabQrScanner: true,
      },
    });

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );
    await screen.findByTestId('empty-state');

    // Add GitHub & Cloudflare accounts
    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-display-name'), 'GitHub Work');
    await user.type(screen.getByTestId('input-issuer'), 'GitHub');
    await user.type(screen.getByTestId('input-account-id'), 'alice@example.com');
    await user.type(screen.getByTestId('input-secret'), RFC_SECRET);
    await user.click(screen.getByTestId('submit-add-account'));

    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-display-name'), 'Cloudflare DNS');
    await user.type(screen.getByTestId('input-issuer'), 'Cloudflare');
    await user.type(screen.getByTestId('input-account-id'), 'ops@example.com');
    await user.type(screen.getByTestId('input-secret'), RFC_SECRET);
    await user.click(screen.getByTestId('submit-add-account'));

    await screen.findByTestId('account-grid');
    expect(screen.queryByTestId('suggested-accounts-section')).not.toBeInTheDocument();

    // Active tab changes to github.com -> Suggested & Other sections appear
    act(() => {
      adapter.mockControls.setActiveTabHostname('github.com');
    });

    const suggested = await screen.findByTestId('suggested-accounts-section');
    const other = await screen.findByTestId('other-accounts-section');
    expect(suggested).toHaveTextContent('Suggested for github.com');
    expect(within(suggested).getByText('GitHub Work')).toBeInTheDocument();
    expect(within(other).getByText('Cloudflare DNS')).toBeInTheDocument();

    // Searching hides suggested grouping and filters flat grid
    await user.type(screen.getByTestId('search-input'), 'Cloudflare');
    expect(screen.queryByTestId('suggested-accounts-section')).not.toBeInTheDocument();
    expect(screen.getByText('Cloudflare DNS')).toBeInTheDocument();
  });

  it('supports Scan Current Tab, Scan QR Image, ActiveTabPermissionError guidance, and otpauth-migration:// handoff', async () => {
    const user = userEvent.setup();
    const clock = new ControllableTestClock(59_000);
    const adapter = createMockPlatformAdapter({
      clock,
      capabilities: {
        platform: 'chrome-extension',
        supportsPassphraseVekWrap: true,
        hasTabQrScanner: true,
      },
    });

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );
    await screen.findByTestId('empty-state');

    await user.click(screen.getByTestId('add-account-button'));
    await screen.findByTestId('scan-active-tab-qr');

    // 1. ActiveTabPermissionError renders actionable toolbar guidance
    const permErr = new Error('activeTab required');
    permErr.name = 'ActiveTabPermissionError';
    adapter.mockControls.setNextTabQrResult(permErr);
    await user.click(screen.getByTestId('scan-active-tab-qr'));
    expect(await screen.findByTestId('tab-qr-error')).toHaveTextContent(
      'Click the Everywhere Auth toolbar icon once on this tab'
    );

    // 2. Scan Current Tab with valid otpauth:// pre-fills form and renders live preview
    adapter.mockControls.setNextTabQrResult(
      `otpauth://totp/GitHub:dev@example.com?secret=${RFC_SECRET}&issuer=GitHub`
    );
    await user.click(screen.getByTestId('scan-active-tab-qr'));
    expect(screen.getByTestId('input-issuer')).toHaveValue('GitHub');
    expect(screen.getByTestId('input-account-id')).toHaveValue('dev@example.com');
    expect(await screen.findByTestId('live-code-preview')).toBeInTheDocument();

    // 3. Scan QR Image with otpauth:// pre-fills form cleanly
    adapter.mockControls.setNextQrImageResult(
      `otpauth://totp/Cloudflare:ops@example.com?secret=${RFC_SECRET}&issuer=Cloudflare`
    );
    await user.click(screen.getByTestId('scan-qr-image'));
    expect(screen.getByTestId('input-issuer')).toHaveValue('Cloudflare');
    expect(screen.getByTestId('input-account-id')).toHaveValue('ops@example.com');

    // 4. Scan Current Tab with otpauth-migration:// hands off to Bulk QR Transfer Receive modal
    const migrationBatch = encodeMigrationBatches([
      {
        displayName: 'Migrated Stripe',
        issuer: 'Stripe',
        accountId: 'billing@example.com',
        secret: RFC_SECRET,
        type: 'totp',
        algorithm: 'SHA-1',
        digits: 6,
        period: 30,
      },
    ]);
    adapter.mockControls.setNextTabQrResult(migrationBatch[0]!.uri);
    await user.click(screen.getByTestId('scan-active-tab-qr'));

    const qrModal = await screen.findByTestId('qr-transfer-modal');
    expect(qrModal).toBeInTheDocument();
    await user.click(await screen.findByTestId('confirm-import'));
    const grid = await screen.findByTestId('account-grid');
    expect(grid).toHaveTextContent('billing@example.com');

    // 5. Receive Vault in QrTransferModal also exposes Scan Current Tab & Scan QR Image
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-qr-transfer'));
    await user.click(screen.getByTestId('qr-tab-receive'));
    expect(screen.getByTestId('qr-receive-scan-tab')).toBeInTheDocument();
    expect(screen.getByTestId('qr-receive-scan-image')).toBeInTheDocument();
  });

  it('shows Auto-Suggest home banner, persists dismissal, and never re-shows once enabled even after disabling', async () => {
    const user = userEvent.setup();

    // Case 1: Dismissing hides banner permanently across remount
    const adapterDismiss = createMockPlatformAdapter({
      capabilities: {
        platform: 'chrome-extension',
        hasAutofillOverlay: true,
      },
    });
    const viewA = render(
      <PlatformProvider adapter={adapterDismiss}>
        <App />
      </PlatformProvider>
    );
    await screen.findByTestId('extension-autofill-banner');
    await user.click(screen.getByTestId('autofill-banner-dismiss'));
    expect(screen.queryByTestId('extension-autofill-banner')).not.toBeInTheDocument();
    viewA.unmount();

    const viewB = render(
      <PlatformProvider adapter={adapterDismiss}>
        <App />
      </PlatformProvider>
    );
    await screen.findByTestId('empty-state');
    expect(screen.queryByTestId('extension-autofill-banner')).not.toBeInTheDocument();
    viewB.unmount();

    // Case 2: Enabling from banner hides it permanently — even after disabling later in Security Settings
    const adapterEnable = createMockPlatformAdapter({
      capabilities: {
        platform: 'chrome-extension',
        hasAutofillOverlay: true,
      },
    });
    adapterEnable.mockControls.setAutofillOverlayGrantResult(true);

    const viewC = render(
      <PlatformProvider adapter={adapterEnable}>
        <App />
      </PlatformProvider>
    );
    await screen.findByTestId('extension-autofill-banner');
    await user.click(screen.getByTestId('autofill-banner-enable'));
    expect(screen.queryByTestId('extension-autofill-banner')).not.toBeInTheDocument();

    // Disable it in Security Settings
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-security'));
    const toggle = await screen.findByTestId('autofill-overlay-toggle');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await user.keyboard('{Escape}');

    // Banner must NOT reappear after disabling or after remount
    expect(screen.queryByTestId('extension-autofill-banner')).not.toBeInTheDocument();
    viewC.unmount();

    const viewD = render(
      <PlatformProvider adapter={adapterEnable}>
        <App />
      </PlatformProvider>
    );
    await screen.findByTestId('empty-state');
    expect(screen.queryByTestId('extension-autofill-banner')).not.toBeInTheDocument();
    viewD.unmount();
  });
});
