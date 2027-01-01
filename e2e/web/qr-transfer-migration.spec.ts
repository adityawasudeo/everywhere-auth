import { expect, test, type Page } from '@playwright/test';

const SECRET_A = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const SECRET_B = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

function encodeVarint(value: number): number[] {
  let n = BigInt.asUintN(64, BigInt(value));
  const out: number[] = [];
  while (n >= 0x80n) {
    out.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  out.push(Number(n));
  return out;
}

function fieldBytes(fieldNum: number, data: number[]): number[] {
  return [...encodeVarint((fieldNum << 3) | 2), ...encodeVarint(data.length), ...data];
}

function fieldVarint(fieldNum: number, val: number): number[] {
  return [...encodeVarint((fieldNum << 3) | 0), ...encodeVarint(val)];
}

function base32Decode(input: string): number[] {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = input.replace(/=+$/, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of cleaned) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) throw new Error(`Invalid base32 char: ${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return out;
}

function buildMigrationUri(
  entries: Array<{ issuer: string; accountId: string; secret: string }>,
  batchSize = 1,
  batchIndex = 0,
  batchId = 4242
): string {
  const encoder = new TextEncoder();
  const outer: number[] = [];
  for (const entry of entries) {
    const nameBytes = Array.from(encoder.encode(`${entry.issuer}:${entry.accountId}`));
    const issuerBytes = Array.from(encoder.encode(entry.issuer));
    const inner = [
      ...fieldBytes(1, base32Decode(entry.secret)),
      ...fieldBytes(2, nameBytes),
      ...fieldBytes(3, issuerBytes),
      ...fieldVarint(4, 1), // SHA-1
      ...fieldVarint(5, 1), // 6 digits
      ...fieldVarint(6, 2), // TOTP
    ];
    outer.push(...fieldBytes(1, inner));
  }
  outer.push(...fieldVarint(2, 1));
  outer.push(...fieldVarint(3, batchSize));
  outer.push(...fieldVarint(4, batchIndex));
  outer.push(...fieldVarint(5, batchId));
  const b64 = Buffer.from(outer).toString('base64');
  return `otpauth-migration://offline?data=${encodeURIComponent(b64)}`;
}

async function addManualAccount(
  page: Page,
  displayName: string,
  issuer: string,
  accountId: string,
  secret: string,
  isMobileMode = false
) {
  await page.getByTestId('add-account-button').click();
  if (isMobileMode) {
    await page.getByTestId('enter-manually-button').click();
  }
  await page.getByTestId('input-display-name').fill(displayName);
  await page.getByTestId('input-issuer').fill(issuer);
  await page.getByTestId('input-account-id').fill(accountId);
  await page.getByTestId('input-secret').fill(secret);
  await page.getByTestId('submit-add-account').click();
}

test('device-to-device single static QR transfer round-trip with conflict resolution and zero network', async ({
  page,
}) => {
  const externalRequests: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (
      !url.startsWith('http://127.0.0.1') &&
      !url.startsWith('data:') &&
      !url.startsWith('blob:')
    ) {
      externalRequests.push(url);
    }
  });

  await page.goto('/?mode=desktop&clock=1700000000000');
  await expect(page.getByTestId('empty-state')).toBeVisible();

  await addManualAccount(page, 'Work GitHub', 'GitHub', 'alice@acme.io', SECRET_A);
  await addManualAccount(page, 'Gmail', 'Gmail', 'alice@gmail.com', SECRET_B);
  await expect(page.getByTestId('account-tile')).toHaveCount(2);

  // Open Send Vault QR Transfer
  await page.getByTestId('menu-button').click();
  await page.getByTestId('menu-qr-transfer').click();
  await expect(page.getByTestId('qr-transfer-modal')).toBeVisible();
  await expect(page.getByTestId('qr-transfer-svg')).toHaveCount(0);

  await page.getByTestId('qr-generate-button').click();
  await expect(page.getByTestId('qr-transfer-svg')).toBeVisible();
  await expect(page.getByTestId('qr-frame-counter')).toHaveText('QR 1 of 1');
  await expect(page.getByTestId('qr-prev-frame')).toHaveCount(0);
  await expect(page.getByTestId('qr-next-frame')).toHaveCount(0);

  // Copy single otpauth-migration:// QR URI
  await page.getByTestId('qr-copy-frame').click();
  const qrUri = await page.evaluate(() => window.__EWA_TEST__?.getLastCopiedText());
  expect(qrUri).toBeTruthy();
  expect(qrUri!.startsWith('otpauth-migration://offline?data=')).toBe(true);

  // Switch to Receive tab and paste URI
  await page.getByTestId('qr-tab-receive').click();
  await page.getByTestId('qr-receive-input').fill(qrUri!);
  await page.getByTestId('qr-receive-submit').click();

  // ConflictDialog: Overwrite first (Gmail), Keep Both on second (Work GitHub -> Work GitHub (2))
  await expect(page.getByTestId('conflict-dialog')).toBeVisible();
  await page.getByTestId('conflict-0-overwrite').click();
  await page.getByTestId('confirm-import').click();

  await expect(page.getByTestId('account-tile')).toHaveCount(3);
  await expect(page.getByText('Work GitHub (2)')).toBeVisible();

  // Open imported account and verify live deterministic TOTP code at clock=1700000000000
  await page.getByText('Work GitHub (2)').click();
  await expect(page.getByTestId('code-detail-modal')).toBeVisible();
  await expect(page.getByTestId('otp-code')).toHaveText(/^\d{3}\s\d{3}$/);
  await page.getByTestId('close-code-detail').click();

  expect(externalRequests).toEqual([]);
});

test('multi-batch static QR transfer for >10 accounts (12 accounts across 2 QRs)', async ({
  page,
}) => {
  const externalRequests: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (
      !url.startsWith('http://127.0.0.1') &&
      !url.startsWith('data:') &&
      !url.startsWith('blob:')
    ) {
      externalRequests.push(url);
    }
  });

  // Seed 12 accounts via migration paste
  await page.goto('/?mode=desktop&clock=1700000000000');
  await expect(page.getByTestId('empty-state')).toBeVisible();

  const seedUri = buildMigrationUri(
    Array.from({ length: 12 }, (_, i) => ({
      issuer: `Service${i + 1}`,
      accountId: `user${i + 1}@example.com`,
      secret: i % 2 === 0 ? SECRET_A : SECRET_B,
    })),
    1,
    0,
    1200
  );

  await page.getByTestId('menu-button').click();
  await page.getByTestId('menu-qr-transfer').click();
  await page.getByTestId('qr-tab-receive').click();
  await page.getByTestId('qr-receive-input').fill(seedUri);
  await page.getByTestId('qr-receive-submit').click();
  await page.getByTestId('confirm-import').click();
  await expect(page.getByTestId('account-tile')).toHaveCount(12);

  // Send Vault -> 2 static QR batches (10 + 2)
  await page.getByTestId('menu-button').click();
  await page.getByTestId('menu-qr-transfer').click();
  await page.getByTestId('qr-generate-button').click();

  await expect(page.getByTestId('qr-frame-counter')).toHaveText('QR 1 of 2');
  await expect(page.getByTestId('qr-batch-range')).toHaveText('Accounts 1–10 of 12');
  await page.getByTestId('qr-copy-frame').click();
  const uri0 = await page.evaluate(() => window.__EWA_TEST__?.getLastCopiedText());
  expect(uri0!.startsWith('otpauth-migration://offline?data=')).toBe(true);

  await page.getByTestId('qr-next-frame').click();
  await expect(page.getByTestId('qr-frame-counter')).toHaveText('QR 2 of 2');
  await expect(page.getByTestId('qr-batch-range')).toHaveText('Accounts 11–12 of 12');
  await page.getByTestId('qr-copy-frame').click();
  const uri1 = await page.evaluate(() => window.__EWA_TEST__?.getLastCopiedText());
  expect(uri1!.startsWith('otpauth-migration://offline?data=')).toBe(true);

  // Import both URIs out of order into a fresh vault
  await page.goto('/?mode=desktop&clock=1700000000000');
  await expect(page.getByTestId('empty-state')).toBeVisible();

  await page.getByTestId('menu-button').click();
  await page.getByTestId('menu-qr-transfer').click();
  await page.getByTestId('qr-tab-receive').click();

  await page.getByTestId('qr-receive-input').fill(uri1!);
  await page.getByTestId('qr-receive-submit').click();
  await page.getByTestId('qr-receive-input').fill(uri0!);
  await page.getByTestId('qr-receive-submit').click();

  await page.getByTestId('confirm-import').click();
  await expect(page.getByTestId('account-tile')).toHaveCount(12);
  await expect(page.getByText('Service1', { exact: true })).toBeVisible();
  await expect(page.getByText('Service12', { exact: true })).toBeVisible();
  expect(externalRequests).toEqual([]);
});

test('Google Authenticator otpauth-migration:// bulk import (Desktop paste & Mobile scanner handoff)', async ({
  page,
}) => {
  const externalRequests: string[] = [];
  page.on('request', (req) => {
    const url = req.url();
    if (
      !url.startsWith('http://127.0.0.1') &&
      !url.startsWith('data:') &&
      !url.startsWith('blob:')
    ) {
      externalRequests.push(url);
    }
  });

  // Desktop paste multi-batch migration
  await page.goto('/?mode=desktop&clock=1700000000000');
  await expect(page.getByTestId('empty-state')).toBeVisible();

  const batch0 = buildMigrationUri(
    [{ issuer: 'Stripe', accountId: 'billing@acme.io', secret: SECRET_A }],
    2,
    0,
    9911
  );
  const batch1 = buildMigrationUri(
    [{ issuer: 'Linear', accountId: 'dev@acme.io', secret: SECRET_B }],
    2,
    1,
    9911
  );

  await page.getByTestId('menu-button').click();
  await page.getByTestId('menu-qr-transfer').click();
  await page.getByTestId('qr-tab-receive').click();

  await page.getByTestId('qr-receive-input').fill(batch1);
  await page.getByTestId('qr-receive-submit').click();
  await page.getByTestId('qr-receive-input').fill(batch0);
  await page.getByTestId('qr-receive-submit').click();

  await page.getByTestId('confirm-import').click();
  await expect(page.getByTestId('account-tile')).toHaveCount(2);
  await expect(page.getByText('Stripe')).toBeVisible();
  await expect(page.getByText('Linear')).toBeVisible();

  // Mobile scanner handoff via __EWA_TEST__.setQrScanQueue (full 2-batch migration)
  await page.goto('/?mode=mobile&clock=1700000000000');
  await expect(page.getByTestId('empty-state')).toBeVisible();
  await page.evaluate(
    ([u0, u1]) => window.__EWA_TEST__?.setQrScanQueue([u0, u1]),
    [batch0, batch1]
  );

  await page.getByTestId('add-account-button').click();
  await expect(page.getByTestId('qr-scanner-view')).toBeVisible();
  await page.getByTestId('scan-qr-button').click();

  await expect(page.getByTestId('qr-transfer-modal')).toBeVisible();
  await expect(page.getByText(/1 of 2 Google Authenticator QR codes scanned/i)).toBeVisible();
  await expect(page.getByTestId('qr-receive-scan')).toHaveText('Scan Next QR (2 of 2)');

  // Scan second batch via QrTransferModal camera button and complete import
  await page.getByTestId('qr-receive-scan').click();
  await page.getByTestId('confirm-import').click();
  await expect(page.getByTestId('account-tile')).toHaveCount(2);
  await expect(page.getByText('Stripe')).toBeVisible();
  await expect(page.getByText('Linear')).toBeVisible();
  expect(externalRequests).toEqual([]);
});
