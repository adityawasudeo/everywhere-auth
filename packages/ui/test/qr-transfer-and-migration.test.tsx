import {
  bytesToBase64,
  decodeBase32,
  encodeQrTransferFrames,
  exportVaultToEwa,
  generateTransferCode,
  isOtpAuthMigrationUri,
  normalizeTransferCode,
  parseOtpAuthMigrationUri,
  serializeOtpAuthMigrationUri,
  utf8ToBytes,
} from '@everywhere-auth/core';
import { ControllableTestClock, createMockPlatformAdapter } from '@everywhere-auth/platform';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App.js';
import { PlatformProvider } from '../src/context/PlatformContext.js';

const SECRET_A = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const SECRET_B = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

function encodeVarint(v: number): Uint8Array {
  let n = BigInt.asUintN(64, BigInt(v));
  const out: number[] = [];
  while (n >= 0x80n) {
    out.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  out.push(Number(n));
  return Uint8Array.from(out);
}

function fieldBytes(num: number, data: Uint8Array): Uint8Array {
  const tag = encodeVarint((num << 3) | 2);
  const len = encodeVarint(data.byteLength);
  const out = new Uint8Array(tag.byteLength + len.byteLength + data.byteLength);
  out.set(tag, 0);
  out.set(len, tag.byteLength);
  out.set(data, tag.byteLength + len.byteLength);
  return out;
}

function fieldVarint(num: number, val: number): Uint8Array {
  const tag = encodeVarint((num << 3) | 0);
  const v = encodeVarint(val);
  const out = new Uint8Array(tag.byteLength + v.byteLength);
  out.set(tag, 0);
  out.set(v, tag.byteLength);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.byteLength, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

describe('QR Transfer Modal & Google Migration UI', () => {
  it('shows a single static otpauth-migration QR for <=10 accounts, copies URI, and clears state on hide/close', async () => {
    const user = userEvent.setup();
    const clock = new ControllableTestClock(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({ clock });

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );

    await screen.findByTestId('empty-state');

    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-display-name'), 'Work GitHub');
    await user.type(screen.getByTestId('input-issuer'), 'GitHub');
    await user.type(screen.getByTestId('input-account-id'), 'alice@acme.io');
    await user.type(screen.getByTestId('input-secret'), SECRET_A);
    await user.click(screen.getByTestId('submit-add-account'));

    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-display-name'), 'Gmail');
    await user.type(screen.getByTestId('input-issuer'), 'Gmail');
    await user.type(screen.getByTestId('input-account-id'), 'alice@gmail.com');
    await user.type(screen.getByTestId('input-secret'), SECRET_B);
    await user.click(screen.getByTestId('submit-add-account'));
    await waitFor(() => expect(screen.getAllByTestId('account-tile')).toHaveLength(2));

    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-qr-transfer'));

    // Unencrypted QR is not flashed immediately on modal open
    expect(screen.queryByTestId('qr-transfer-svg')).not.toBeInTheDocument();
    expect(screen.getByText(/unencrypted for instant scanning/i)).toBeInTheDocument();
    expect(screen.getByText(/1 QR code/i)).toBeInTheDocument();

    await user.click(screen.getByTestId('qr-generate-button'));
    expect(await screen.findByTestId('qr-transfer-svg')).toBeInTheDocument();
    expect(screen.getByTestId('qr-frame-counter')).toHaveTextContent('QR 1 of 1');
    expect(screen.getByText('2 account(s)')).toBeInTheDocument();

    // No pagination, auto-cycle, or transfer code controls for single QR
    expect(screen.queryByTestId('qr-prev-frame')).not.toBeInTheDocument();
    expect(screen.queryByTestId('qr-next-frame')).not.toBeInTheDocument();
    expect(screen.queryByTestId('qr-toggle-play')).not.toBeInTheDocument();
    expect(screen.queryByTestId('qr-transfer-code')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('qr-copy-frame'));
    const copied = adapter.mockControls.getLastCopiedText();
    expect(copied).toBeTruthy();
    expect(isOtpAuthMigrationUri(copied!)).toBe(true);
    const parsed = parseOtpAuthMigrationUri(copied!);
    expect(parsed.accounts.map((a) => a.issuer)).toEqual(['Gmail', 'GitHub']);
    expect(parsed.accounts.map((a) => a.displayName)).toEqual(['Gmail', 'Work GitHub']);

    // Verify custom displayName survives Send -> Receive QR transfer round-trip in UI
    await user.click(screen.getByTestId('qr-tab-receive'));
    fireEvent.change(screen.getByTestId('qr-receive-input'), { target: { value: copied! } });
    await user.click(screen.getByTestId('qr-receive-submit'));
    await user.click(screen.getByTestId('confirm-import'));
    await waitFor(() => expect(screen.getAllByTestId('account-tile')).toHaveLength(4));
    expect(screen.getByText('Work GitHub (2)')).toBeInTheDocument();

    // Reopen Send tab to verify hide/close reset behavior
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-qr-transfer'));
    await user.click(screen.getByTestId('qr-generate-button'));
    expect(await screen.findByTestId('qr-transfer-svg')).toBeInTheDocument();

    // Hide QR clears back to setup view
    await user.click(screen.getByTestId('qr-hide-button'));
    expect(screen.queryByTestId('qr-transfer-svg')).not.toBeInTheDocument();
    expect(screen.getByTestId('qr-generate-button')).toBeInTheDocument();

    // Re-show and close modal -> reopening starts fresh
    await user.click(screen.getByTestId('qr-generate-button'));
    expect(await screen.findByTestId('qr-transfer-svg')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close QR transfer dialog' }));
    expect(screen.queryByTestId('qr-transfer-modal')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-qr-transfer'));
    expect(screen.queryByTestId('qr-transfer-svg')).not.toBeInTheDocument();
    expect(screen.getByTestId('qr-generate-button')).toBeInTheDocument();
  });

  it('paginates 12 accounts across 2 static QR batches with Previous/Next controls', async () => {
    const user = userEvent.setup();
    const clock = new ControllableTestClock(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({ clock });

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );

    await screen.findByTestId('empty-state');

    // Bulk-seed 12 accounts via a single migration URI paste
    const seedAccounts = Array.from({ length: 12 }, (_, i) => ({
      displayName: `Svc ${i + 1}`,
      issuer: `Svc ${i + 1}`,
      accountId: `u${i + 1}@example.com`,
      secret: i % 2 === 0 ? SECRET_A : SECRET_B,
      type: 'totp' as const,
      algorithm: 'SHA-1' as const,
      digits: 6 as const,
      period: 30,
    }));
    const seedUri = serializeOtpAuthMigrationUri({ accounts: seedAccounts, batchId: 123 });

    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-qr-transfer'));
    await user.click(screen.getByTestId('qr-tab-receive'));
    fireEvent.change(screen.getByTestId('qr-receive-input'), { target: { value: seedUri } });
    await user.click(screen.getByTestId('qr-receive-submit'));
    await user.click(screen.getByTestId('confirm-import'));
    await waitFor(() => expect(screen.getAllByTestId('account-tile')).toHaveLength(12));

    // Open Send Vault tab
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-qr-transfer'));
    expect(screen.getByText(/2 static QR codes for 12 account\(s\)/i)).toBeInTheDocument();

    await user.click(screen.getByTestId('qr-generate-button'));
    expect(screen.getByTestId('qr-frame-counter')).toHaveTextContent('QR 1 of 2');
    expect(screen.getByTestId('qr-batch-range')).toHaveTextContent('Accounts 1–10 of 12');
    expect(screen.getByTestId('qr-prev-frame')).toBeDisabled();
    expect(screen.getByTestId('qr-next-frame')).toBeEnabled();

    await user.click(screen.getByTestId('qr-next-frame'));
    expect(screen.getByTestId('qr-frame-counter')).toHaveTextContent('QR 2 of 2');
    expect(screen.getByTestId('qr-batch-range')).toHaveTextContent('Accounts 11–12 of 12');
    expect(screen.getByTestId('qr-prev-frame')).toBeEnabled();
    expect(screen.getByTestId('qr-next-frame')).toBeDisabled();

    await user.click(screen.getByTestId('qr-prev-frame'));
    expect(screen.getByTestId('qr-frame-counter')).toHaveTextContent('QR 1 of 2');
    expect(screen.getByTestId('qr-batch-range')).toHaveTextContent('Accounts 1–10 of 12');
  }, 15_000);

  it('receives EWA1 frames out of order via camera queue, handles tampered frame & wrong code, and resolves conflicts', async () => {
    const user = userEvent.setup();
    const clock = new ControllableTestClock(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({
      clock,
      capabilities: { platform: 'ios', hasLiveQrScanner: true },
    });

    const code = generateTransferCode();
    const ewaBytes = await exportVaultToEwa(
      [
        {
          id: 'imp-1',
          displayName: 'GitHub',
          issuer: 'GitHub',
          accountId: 'alice@acme.io',
          secret: SECRET_A,
          type: 'totp',
          algorithm: 'SHA-1',
          digits: 6,
          period: 30,
          createdAt: '2026-12-31T00:00:00.000Z',
          updatedAt: '2026-12-31T00:00:00.000Z',
          deletedAt: null,
          revision: 1,
        },
        {
          id: 'imp-2',
          displayName: 'Gmail',
          issuer: 'Gmail',
          accountId: 'alice@gmail.com',
          secret: SECRET_B,
          type: 'totp',
          algorithm: 'SHA-1',
          digits: 6,
          period: 30,
          createdAt: '2026-12-31T00:00:00.000Z',
          updatedAt: '2026-12-31T00:00:00.000Z',
          deletedAt: null,
          revision: 1,
        },
      ],
      normalizeTransferCode(code, true),
      clock
    );
    const frames = encodeQrTransferFrames(ewaBytes, { chunkByteSize: 280 });
    expect(frames.length).toBeGreaterThanOrEqual(2);

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );

    await screen.findByTestId('empty-state');

    // Add existing GitHub account to trigger ConflictDialog on import
    await user.click(screen.getByTestId('add-account-button'));
    await user.click(screen.getByTestId('enter-manually-button'));
    await user.type(screen.getByTestId('input-display-name'), 'GitHub');
    await user.type(screen.getByTestId('input-issuer'), 'GitHub');
    await user.type(screen.getByTestId('input-account-id'), 'alice@acme.io');
    await user.type(screen.getByTestId('input-secret'), SECRET_A);
    await user.click(screen.getByTestId('submit-add-account'));
    await waitFor(() => expect(screen.getAllByTestId('account-tile')).toHaveLength(1));

    // Open QR Transfer -> Receive tab
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-qr-transfer'));
    await user.click(screen.getByTestId('qr-tab-receive'));

    // Feed tampered frame first, then valid frames in reverse order
    const tamperedFrame = frames[0]!.raw.replace(frames[0]!.checksum, '00000000');
    adapter.mockControls.setQrScanQueue([tamperedFrame, ...frames.map((f) => f.raw).reverse()]);

    await user.click(screen.getByTestId('qr-receive-scan'));
    expect(await screen.findByTestId('qr-receive-error')).toBeInTheDocument();

    for (let i = 0; i < frames.length; i += 1) {
      await user.click(screen.getByTestId('qr-receive-scan'));
    }

    // Should now be on unlock step
    const codeInput = await screen.findByTestId('qr-receive-code');
    await user.type(codeInput, 'ZZZZ-ZZZZ-ZZZZ');
    await user.click(screen.getByTestId('qr-decrypt-button'));
    expect(
      await screen.findByTestId('qr-receive-error', {}, { timeout: 10_000 })
    ).toBeInTheDocument();

    await user.type(screen.getByTestId('qr-receive-code'), code);
    await user.click(screen.getByTestId('qr-decrypt-button'));

    // ConflictDialog appears -> Keep Both -> Confirm Import
    expect(
      await screen.findByTestId('conflict-dialog', {}, { timeout: 10_000 })
    ).toBeInTheDocument();
    await user.click(screen.getByTestId('confirm-import'));

    await waitFor(() => expect(screen.getAllByTestId('account-tile')).toHaveLength(3));
    expect(screen.getByText('GitHub (2)')).toBeInTheDocument();
    expect(screen.getByText('Gmail')).toBeInTheDocument();
  }, 25_000);

  it('hands off otpauth-migration:// from QrScannerView, warns on skipped MD5, and imports via ConflictDialog', async () => {
    const user = userEvent.setup();
    const clock = new ControllableTestClock(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({
      clock,
      capabilities: { platform: 'ios', hasLiveQrScanner: true },
    });

    const validEntry = concat([
      fieldBytes(1, decodeBase32(SECRET_A)),
      fieldBytes(2, utf8ToBytes('GitHub:alice@acme.io')),
      fieldBytes(3, utf8ToBytes('GitHub')),
      fieldVarint(4, 1),
      fieldVarint(5, 1),
      fieldVarint(6, 2),
    ]);
    const md5Entry = concat([
      fieldBytes(1, decodeBase32(SECRET_B)),
      fieldBytes(2, utf8ToBytes('LegacyMD5:old@example.com')),
      fieldBytes(3, utf8ToBytes('LegacyMD5')),
      fieldVarint(4, 4), // MD5
      fieldVarint(5, 1),
      fieldVarint(6, 2),
    ]);
    const payload = concat([
      fieldBytes(1, validEntry),
      fieldBytes(1, md5Entry),
      fieldVarint(2, 1),
      fieldVarint(3, 1),
      fieldVarint(4, 0),
    ]);
    const migrationUri = `otpauth-migration://offline?data=${encodeURIComponent(bytesToBase64(payload))}`;

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );

    await screen.findByTestId('empty-state');

    // Add account to trigger conflict
    await user.click(screen.getByTestId('add-account-button'));
    await user.click(screen.getByTestId('enter-manually-button'));
    await user.type(screen.getByTestId('input-display-name'), 'GitHub');
    await user.type(screen.getByTestId('input-issuer'), 'GitHub');
    await user.type(screen.getByTestId('input-account-id'), 'alice@acme.io');
    await user.type(screen.getByTestId('input-secret'), SECRET_A);
    await user.click(screen.getByTestId('submit-add-account'));
    await waitFor(() => expect(screen.getAllByTestId('account-tile')).toHaveLength(1));

    // Scan migration QR from + Add Account flow -> automatic handoff to QrTransferModal
    adapter.mockControls.setQrScanQueue([migrationUri]);
    await user.click(screen.getByTestId('add-account-button'));
    await user.click(screen.getByTestId('scan-qr-button'));

    expect(await screen.findByTestId('qr-transfer-modal')).toBeInTheDocument();
    expect(screen.getByText(/Skipped 1 unsupported entry/i)).toBeInTheDocument();
    expect(screen.getByTestId('conflict-dialog')).toBeInTheDocument();

    await user.click(screen.getByTestId('confirm-import'));
    await waitFor(() => expect(screen.getAllByTestId('account-tile')).toHaveLength(2));
    expect(screen.getByText('GitHub (2)')).toBeInTheDocument();
  });

  it('supports desktop paste EWA1 receive, all-skipped recovery, and batch_mismatch preserving partial import', async () => {
    const user = userEvent.setup();
    const clock = new ControllableTestClock(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({ clock });

    const md5Only = concat([
      fieldBytes(1, decodeBase32(SECRET_B)),
      fieldBytes(2, utf8ToBytes('OldMD5:old@example.com')),
      fieldBytes(3, utf8ToBytes('OldMD5')),
      fieldVarint(4, 4),
      fieldVarint(5, 1),
      fieldVarint(6, 2),
    ]);
    const allSkippedUri = `otpauth-migration://offline?data=${encodeURIComponent(
      bytesToBase64(
        concat([fieldBytes(1, md5Only), fieldVarint(2, 1), fieldVarint(3, 1), fieldVarint(4, 0)])
      )
    )}`;

    const batch0 = serializeOtpAuthMigrationUri({
      accounts: [
        {
          displayName: 'Stripe',
          issuer: 'Stripe',
          accountId: 'billing@acme.io',
          secret: SECRET_A,
          type: 'totp',
          algorithm: 'SHA-1',
          digits: 6,
          period: 30,
        },
      ],
      batchSize: 2,
      batchIndex: 0,
      batchId: 500,
    });
    const unrelatedBatch = serializeOtpAuthMigrationUri({
      accounts: [
        {
          displayName: 'Other',
          issuer: 'Other',
          accountId: 'other@acme.io',
          secret: SECRET_B,
          type: 'totp',
          algorithm: 'SHA-1',
          digits: 6,
          period: 30,
        },
      ],
      batchSize: 1,
      batchIndex: 0,
      batchId: 999,
    });

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );

    await screen.findByTestId('empty-state');
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-qr-transfer'));
    await user.click(screen.getByTestId('qr-tab-receive'));

    // 1. All-skipped single-batch migration reports error without locking assembler
    fireEvent.change(screen.getByTestId('qr-receive-input'), { target: { value: allSkippedUri } });
    await user.click(screen.getByTestId('qr-receive-submit'));
    expect(screen.getByTestId('qr-receive-error')).toHaveTextContent(/No supported accounts/i);

    // 2. Subsequent valid multi-batch migration works cleanly (assembler was reset)
    await user.clear(screen.getByTestId('qr-receive-input'));
    fireEvent.change(screen.getByTestId('qr-receive-input'), { target: { value: batch0 } });
    await user.click(screen.getByTestId('qr-receive-submit'));
    expect(screen.getByText(/1 of 2 Google Authenticator QR codes scanned/i)).toBeInTheDocument();

    // 3. Unrelated 1-of-1 migration triggers batch_mismatch WITHOUT overwriting batchSize=2 or hiding partial import
    fireEvent.change(screen.getByTestId('qr-receive-input'), { target: { value: unrelatedBatch } });
    await user.click(screen.getByTestId('qr-receive-submit'));
    expect(screen.getByTestId('qr-receive-error')).toHaveTextContent(/different export batch/i);
    expect(screen.getByText(/1 of 2 Google Authenticator QR codes scanned/i)).toBeInTheDocument();
    expect(screen.getByTestId('qr-import-partial-migration')).toBeInTheDocument();

    await user.click(screen.getByTestId('qr-import-partial-migration'));
    await user.click(screen.getByTestId('confirm-import'));
    await waitFor(() => expect(screen.getAllByTestId('account-tile')).toHaveLength(1));
    expect(screen.getByText('Stripe')).toBeInTheDocument();
  });

  it('shows dynamic Scan Next QR (2 of 2) label on mobile during multi-batch migration', async () => {
    const user = userEvent.setup();
    const clock = new ControllableTestClock(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({
      clock,
      capabilities: { platform: 'ios', hasLiveQrScanner: true },
    });

    const batch0 = serializeOtpAuthMigrationUri({
      accounts: [
        {
          displayName: 'Alpha',
          issuer: 'Alpha',
          accountId: 'a@example.com',
          secret: SECRET_A,
          type: 'totp',
          algorithm: 'SHA-1',
          digits: 6,
          period: 30,
        },
      ],
      batchSize: 2,
      batchIndex: 0,
      batchId: 777,
    });
    const batch1 = serializeOtpAuthMigrationUri({
      accounts: [
        {
          displayName: 'Beta',
          issuer: 'Beta',
          accountId: 'b@example.com',
          secret: SECRET_B,
          type: 'totp',
          algorithm: 'SHA-1',
          digits: 6,
          period: 30,
        },
      ],
      batchSize: 2,
      batchIndex: 1,
      batchId: 777,
    });

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );

    await screen.findByTestId('empty-state');
    adapter.mockControls.setQrScanQueue([batch0, batch1]);

    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-qr-transfer'));
    await user.click(screen.getByTestId('qr-tab-receive'));

    expect(screen.getByTestId('qr-receive-scan')).toHaveTextContent('Scan QR Code');
    await user.click(screen.getByTestId('qr-receive-scan'));
    expect(screen.getByTestId('qr-receive-scan')).toHaveTextContent('Scan Next QR (2 of 2)');

    await user.click(screen.getByTestId('qr-receive-scan'));
    await user.click(screen.getByTestId('confirm-import'));
    await waitFor(() => expect(screen.getAllByTestId('account-tile')).toHaveLength(2));
    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByText('Beta')).toBeInTheDocument();
  });
});
