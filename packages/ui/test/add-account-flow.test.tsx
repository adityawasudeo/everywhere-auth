import { generateTotp } from '@everywhere-auth/core';
import { ControllableTestClock, createMockPlatformAdapter } from '@everywhere-auth/platform';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App.js';
import { PlatformProvider } from '../src/context/PlatformContext.js';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('AddAccountFlow', () => {
  it('opens manual entry directly on desktop, parses otpauth URI, shows live preview, and adds account', async () => {
    const user = userEvent.setup();
    const clock = new ControllableTestClock(59_000);
    const adapter = createMockPlatformAdapter({
      clock,
      capabilities: { platform: 'macos', hasLiveQrScanner: false },
    });

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );

    await screen.findByTestId('empty-state');
    await user.click(screen.getByTestId('add-account-button'));

    expect(screen.getByTestId('manual-entry-form')).toBeInTheDocument();
    expect(screen.queryByTestId('qr-scanner-view')).not.toBeInTheDocument();

    const secretInput = screen.getByTestId('input-secret');
    await user.type(
      secretInput,
      `otpauth://totp/GitHub:alice@acme.io?secret=${RFC_SECRET}&issuer=GitHub`
    );

    expect(screen.getByTestId('input-issuer')).toHaveValue('GitHub');
    expect(screen.getByTestId('input-account-id')).toHaveValue('alice@acme.io');
    expect(screen.getByTestId('input-display-name')).toHaveValue('GitHub');

    const expected = await generateTotp({ secret: RFC_SECRET, nowMs: 59_000 });
    const formatted = `${expected.code.slice(0, 3)} ${expected.code.slice(3)}`;

    await waitFor(() => {
      expect(screen.getByTestId('preview-otp-code')).toHaveTextContent(formatted);
    });

    await user.click(screen.getByTestId('submit-add-account'));
    await waitFor(() => {
      expect(screen.getByTestId('account-grid')).toBeInTheDocument();
    });
    expect(screen.getByText('GitHub')).toBeInTheDocument();
    expect(screen.getByText('alice@acme.io')).toBeInTheDocument();
  });

  it('parses otpauth://hotp URI and supports clean numeric editing of period in advanced settings', async () => {
    const user = userEvent.setup();
    const clock = new ControllableTestClock(59_000);
    const adapter = createMockPlatformAdapter({
      clock,
      capabilities: { platform: 'macos', hasLiveQrScanner: false },
    });

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );

    await screen.findByTestId('empty-state');
    await user.click(screen.getByTestId('add-account-button'));

    await user.click(screen.getByTestId('toggle-advanced'));
    const periodInput = screen.getByLabelText('Period (sec)');
    await user.clear(periodInput);
    await user.type(periodInput, '60');
    expect(periodInput).toHaveValue(60);

    // Paste HOTP URI -> switches type to hotp and populates counter=1 (RFC 4226 -> 287 082)
    await user.type(
      screen.getByTestId('input-secret'),
      `otpauth://hotp/Legacy:ops@acme.io?secret=${RFC_SECRET}&issuer=Legacy&counter=1`
    );
    expect(screen.getByTestId('select-otp-type')).toHaveValue('hotp');
    expect(screen.getByTestId('input-hotp-counter')).toHaveValue(1);
    await waitFor(() => {
      expect(screen.getByTestId('preview-otp-code')).toHaveTextContent('287 082');
    });
  });

  it('falls back optional displayName to issuer, accountId, or Account', async () => {
    const user = userEvent.setup();
    const clock = new ControllableTestClock(59_000);
    const adapter = createMockPlatformAdapter({
      clock,
      capabilities: { platform: 'macos', hasLiveQrScanner: false },
    });

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );

    await screen.findByTestId('empty-state');

    // Case 1: blank displayName + issuer "GitLab" -> "GitLab"
    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-issuer'), 'GitLab');
    await user.type(screen.getByTestId('input-account-id'), 'dev@gitlab.com');
    await user.type(screen.getByTestId('input-secret'), RFC_SECRET);
    await user.click(screen.getByTestId('submit-add-account'));

    await waitFor(() => expect(screen.getByText('GitLab')).toBeInTheDocument());

    // Case 2: blank displayName + blank issuer + accountId -> accountId
    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-account-id'), 'solo@example.org');
    await user.type(screen.getByTestId('input-secret'), RFC_SECRET);
    await user.click(screen.getByTestId('submit-add-account'));

    await waitFor(() =>
      expect(screen.getAllByText('solo@example.org').length).toBeGreaterThanOrEqual(1)
    );

    // Case 3: all optional fields blank -> "Account"
    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-secret'), RFC_SECRET);
    await user.click(screen.getByTestId('submit-add-account'));

    await waitFor(() => expect(screen.getByText('Account')).toBeInTheDocument());
  });

  it('opens QR scanner first on mobile, shows invalid QR error, supports scan + manual fallback + permission denied', async () => {
    const user = userEvent.setup();
    const clock = new ControllableTestClock(59_000);
    const adapter = createMockPlatformAdapter({
      clock,
      capabilities: { platform: 'ios', hasLiveQrScanner: true },
    });

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );

    await screen.findByTestId('empty-state');
    await user.click(screen.getByTestId('add-account-button'));

    expect(screen.getByTestId('qr-scanner-view')).toBeInTheDocument();

    // Invalid QR payload shows inline error banner
    adapter.mockControls.setNextQrScanResult('https://not-an-otpauth-uri.example');
    await user.click(screen.getByTestId('scan-qr-button'));
    await screen.findByTestId('qr-scan-error');

    // Valid QR scan transitions to pre-filled review form
    adapter.mockControls.setNextQrScanResult(
      `otpauth://totp/Gmail:alice@gmail.com?secret=${RFC_SECRET}&issuer=Gmail`
    );
    await user.click(screen.getByTestId('scan-qr-button'));

    await waitFor(() => {
      expect(screen.getByTestId('manual-entry-form')).toBeInTheDocument();
    });
    expect(screen.getByTestId('input-issuer')).toHaveValue('Gmail');
    await user.click(screen.getByTestId('submit-add-account'));

    await waitFor(() => {
      expect(screen.getByTestId('account-grid')).toBeInTheDocument();
    });

    // Test permission denied and manual fallback
    adapter.mockControls.setCameraPermission('denied');
    await user.click(screen.getByTestId('add-account-button'));
    await waitFor(() => {
      expect(screen.getByTestId('camera-permission-denied')).toBeInTheDocument();
    });
    await user.click(screen.getByTestId('enter-manually-button'));
    expect(screen.getByTestId('manual-entry-form')).toBeInTheDocument();
  });

  it('shows weak secret advisory and invalid Base32 error naming the bad character', async () => {
    const user = userEvent.setup();
    const clock = new ControllableTestClock(59_000);
    const adapter = createMockPlatformAdapter({
      clock,
      capabilities: { platform: 'macos', hasLiveQrScanner: false },
    });

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );

    await screen.findByTestId('empty-state');
    await user.click(screen.getByTestId('add-account-button'));

    const secretInput = screen.getByTestId('input-secret');
    await user.type(secretInput, 'JBSWY3DP'); // 5 bytes (<10 bytes)
    expect(screen.getByTestId('weak-secret-warning')).toBeInTheDocument();

    await user.clear(secretInput);
    await user.type(secretInput, 'JBSWY3DP0'); // invalid '0'
    fireEvent.blur(secretInput);
    expect(screen.getByTestId('secret-error')).toHaveTextContent('"0"');
  });
});
