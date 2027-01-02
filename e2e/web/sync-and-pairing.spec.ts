import { expect, test } from '@playwright/test';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const SERVER_URL = 'https://sync.example.test';

test.describe('Zero-Knowledge Sync & Ephemeral Pairing (M6.2)', () => {
  test('standalone mode hides SyncStatusPill and makes zero network requests when sync is disabled', async ({
    page,
  }) => {
    const externalRequests: string[] = [];
    page.on('request', (req) => {
      const origin = new URL(req.url()).origin;
      if (origin !== 'http://127.0.0.1:4173') {
        externalRequests.push(req.url());
      }
    });

    await page.goto('/?mode=desktop&clock=1700000000000');
    await expect(page.getByTestId('empty-state')).toBeVisible();
    await expect(page.getByTestId('sync-status-pill')).toHaveAttribute(
      'data-sync-status',
      'disabled'
    );

    const syncReqCount = await page.evaluate(() => window.__EWA_TEST__?.sync.getSyncRequestCount());
    expect(syncReqCount).toBe(0);
    expect(externalRequests).toEqual([]);
  });

  test('enable sync, 60s QR regeneration, Host 6-digit SAS approval + auto-close, offline recovery, and key rotation', async ({
    page,
  }) => {
    await page.goto('/?mode=desktop&clock=1700000000000');
    await expect(page.getByTestId('empty-state')).toBeVisible();

    // Add an account first
    await page.getByTestId('add-account-button').click();
    await page.getByTestId('input-issuer').fill('GitHub');
    await page.getByTestId('input-account-id').fill('alice@github.io');
    await page.getByTestId('input-secret').fill(RFC_SECRET);
    await page.getByTestId('submit-add-account').click();
    await expect(page.getByTestId('account-tile')).toHaveCount(1);

    // Enable sync & save recovery key
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-sync').click();
    await page.getByTestId('sync-server-url-input').fill(SERVER_URL);
    await page.getByTestId('enable-sync-button').click();

    await expect(page.getByTestId('recovery-key-modal')).toBeVisible();
    await expect(page.getByTestId('recovery-key-done')).toBeDisabled();
    await page.getByTestId('recovery-key-confirm-checkbox').check();
    await page.getByTestId('recovery-key-done').click();
    await expect(page.getByTestId('sync-status-pill')).toBeVisible();

    // Host Pairing QR + 60s auto-regeneration
    await page.getByTestId('open-pair-host-button').click();
    const qrWrapper = page.getByTestId('pairing-qr-wrapper');
    await expect(qrWrapper).toBeVisible();
    const firstPairId = await qrWrapper.getAttribute('data-pair-id');
    expect(firstPairId).toBeTruthy();

    await page.evaluate(() => window.__EWA_TEST__?.advanceClock(60_000));
    await expect.poll(async () => qrWrapper.getAttribute('data-pair-id')).not.toBe(firstPairId);

    // Simulate Device 2 join -> 6-digit SAS matches -> Approve auto-closes
    const expectedSas = await page.evaluate(() =>
      window.__EWA_TEST__?.sync.simulateRemoteJoin('Work Phone')
    );
    await expect(page.getByTestId('pairing-approval-card')).toBeVisible();
    const displayedSas = await page.getByTestId('pairing-sas-code').innerText();
    expect(displayedSas.replace(/\s+/g, '')).toBe(expectedSas);
    await expect(page.getByTestId('pairing-device-name')).toHaveText('Work Phone');

    await page.getByTestId('pairing-approve-button').click();
    await expect(page.getByTestId('pair-device-modal')).toHaveCount(0);

    // Offline error state & recovery
    await page.evaluate(() => window.__EWA_TEST__?.sync.setSyncOffline(true));
    await page.getByTestId('sync-status-pill').click();
    await page.getByTestId('sync-now-button').click();
    await expect(page.getByTestId('sync-settings-error')).toBeVisible();
    await expect(page.getByTestId('sync-status-pill')).toHaveAttribute(
      'data-sync-status',
      'offline'
    );

    await page.evaluate(() => window.__EWA_TEST__?.sync.setSyncOffline(false));
    await page.getByTestId('sync-now-button').click();
    await expect(page.getByTestId('sync-status-pill')).toHaveAttribute(
      'data-sync-status',
      'synced'
    );

    // Rotate Sync Key (double confirmation)
    await page.getByTestId('rotate-sync-key-button').click();
    await expect(page.getByTestId('confirm-rotate-sync-key')).toBeDisabled();
    await page.getByTestId('rotate-confirm-checkbox').check();
    await page.getByTestId('confirm-rotate-sync-key').click();
    await expect(page.getByTestId('recovery-key-modal')).toBeVisible();
    await page.getByTestId('recovery-key-confirm-checkbox').check();
    await page.getByTestId('recovery-key-done').click();

    // 401 Auth Error handling ("Action Required")
    await page.evaluate(() => window.__EWA_TEST__?.sync.setSyncAuthError(true));
    await page.getByTestId('sync-now-button').click();
    await expect(page.getByTestId('sync-status-pill')).toHaveAttribute(
      'data-sync-status',
      'auth_error'
    );
    await page.evaluate(() => window.__EWA_TEST__?.sync.setSyncAuthError(false));
  });

  test('Joiner pastes ewapair1:, verifies 6-digit SAS, receives remote account & auto-closes', async ({
    page,
  }) => {
    await page.goto('/?mode=desktop&clock=1700000000000');
    await expect(page.getByTestId('empty-state')).toBeVisible();

    const pairingUri = await page.evaluate(() =>
      window.__EWA_TEST__?.sync.createRemotePairingSession()
    );
    expect(pairingUri).toMatch(/^ewapair1:/);

    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-sync').click();
    await page.getByTestId('open-pair-join-button').click();

    await page.getByTestId('pairing-uri-input').fill(pairingUri!);
    await expect(page.getByTestId('pairing-uri-server-preview')).toContainText(SERVER_URL);
    await page.getByTestId('pairing-join-submit').click();

    const sas = await page.getByTestId('pairing-join-sas-code').innerText();
    expect(sas.replace(/\s+/g, '')).toMatch(/^\d{6}$/);
    await expect(page.getByTestId('pairing-join-server-url')).toContainText(SERVER_URL);

    await page.evaluate(() => window.__EWA_TEST__?.sync.simulateRemoteApprove());

    await expect(page.getByTestId('pair-device-modal')).toHaveCount(0, { timeout: 5_000 });
    await expect(page.getByText('Remote GitHub')).toBeVisible();
    await expect(page.getByTestId('sync-status-pill')).toBeVisible();
  });

  test('restores remote vault from Recovery Key after disconnecting', async ({ page }) => {
    await page.goto('/?mode=desktop&clock=1700000000000');
    await expect(page.getByTestId('empty-state')).toBeVisible();

    // Enable sync, capture recovery key, push a remote account, then disconnect locally
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-sync').click();
    await page.getByTestId('sync-server-url-input').fill(SERVER_URL);
    await page.getByTestId('enable-sync-button').click();
    const recoveryKey = await page.getByTestId('recovery-key-value').inputValue();
    expect(recoveryKey).toMatch(/^ewa-sync-v1:/);
    await page.getByTestId('recovery-key-confirm-checkbox').check();
    await page.getByTestId('recovery-key-done').click();

    await page.evaluate(() =>
      window.__EWA_TEST__?.sync.simulateRemoteAccount({
        issuer: 'GitLab',
        accountId: 'recovered@gitlab.com',
        secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
      })
    );

    // Disconnect locally without deleting remote vault
    await page.getByTestId('disable-sync-button').click();
    await page.getByTestId('confirm-disable-local').click();
    await expect(page.getByTestId('sync-status-pill')).toHaveAttribute(
      'data-sync-status',
      'disabled'
    );

    // Restore via Pair -> Recovery Key tab
    await page.getByTestId('open-pair-join-button').click();
    await page.getByTestId('pair-tab-recovery').click();
    await page.getByTestId('recovery-key-input').fill(recoveryKey);
    await page.getByTestId('recovery-key-submit').click();

    await expect(page.getByTestId('pair-device-modal')).toHaveCount(0, { timeout: 5_000 });
    await expect(page.getByText('GitLab', { exact: true })).toBeVisible();
    await expect(page.getByTestId('sync-status-pill')).toBeVisible();
  });

  test('event-driven sync triggers on account add and delete', async ({ page }) => {
    await page.goto('/?mode=desktop&clock=1700000000000');
    await expect(page.getByTestId('empty-state')).toBeVisible();

    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-sync').click();
    await page.getByTestId('sync-server-url-input').fill(SERVER_URL);
    await page.getByTestId('enable-sync-button').click();
    await page.getByTestId('recovery-key-confirm-checkbox').check();
    await page.getByTestId('recovery-key-done').click();
    await page.getByTestId('sync-settings-close').click();

    await page.evaluate(() => window.__EWA_TEST__?.sync.resetSyncRequestCount());

    await page.getByTestId('add-account-button').click();
    await page.getByTestId('input-issuer').fill('Outlook');
    await page.getByTestId('input-account-id').fill('bob@outlook.com');
    await page.getByTestId('input-secret').fill(RFC_SECRET);
    await page.getByTestId('submit-add-account').click();

    await expect
      .poll(async () => page.evaluate(() => window.__EWA_TEST__?.sync.getSyncRequestCount() ?? 0), {
        timeout: 4_000,
      })
      .toBeGreaterThan(0);

    await page.evaluate(() => window.__EWA_TEST__?.sync.resetSyncRequestCount());

    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-delete').click();
    await page.locator('[data-testid^="select-delete-"]').first().click();
    await page.getByTestId('delete-continue-1').click();
    await page.getByTestId('delete-confirm-checkbox').check();
    await page.getByTestId('delete-confirm-final').click();

    await expect
      .poll(async () => page.evaluate(() => window.__EWA_TEST__?.sync.getSyncRequestCount() ?? 0), {
        timeout: 4_000,
      })
      .toBeGreaterThan(0);
  });
});
