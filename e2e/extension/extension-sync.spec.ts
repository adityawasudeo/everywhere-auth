import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium, expect, test, type BrowserContext } from '@playwright/test';

const EXTENSION_DIST = path.resolve(process.cwd(), 'apps/extension/dist-e2e');
const SYNC_SERVER_ENTRY = path.resolve(process.cwd(), 'services/sync-server/dist/server.mjs');
const SECRET_A = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed to get free port'));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(url: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/health`);
      if (res.ok) {
        return;
      }
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Sync server did not become healthy at ${url}`);
}

async function startLocalSyncServer(dbPath: string): Promise<{
  url: string;
  stop: () => Promise<void>;
}> {
  const port = await getFreePort();
  const url = `http://127.0.0.1:${port}`;
  const proc: ChildProcess = spawn(process.execPath, [SYNC_SERVER_ENTRY], {
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DB_PATH: dbPath,
      RATE_LIMIT_PER_MIN: '1000',
    },
    stdio: 'pipe',
  });

  const stop = async () => {
    if (proc.exitCode === null) {
      proc.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          if (proc.exitCode === null) proc.kill('SIGKILL');
          resolve();
        }, 3_000);
        proc.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
      });
    }
  };

  try {
    await waitForHealth(url);
  } catch (err) {
    await stop();
    throw err;
  }

  return { url, stop };
}

test('Chrome MV3 extension sync E2E: service worker transport, zero plaintext in SQLite, Side Panel CSP blocked', async () => {
  if (!fs.existsSync(path.join(EXTENSION_DIST, 'manifest.json'))) {
    throw new Error(
      `Extension E2E build not found at ${EXTENSION_DIST}. Run pnpm --filter @everywhere-auth/extension build:e2e first.`
    );
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ewa-ext-sync-e2e-'));
  const userDataDir = path.join(tempDir, 'profile');
  const dbPath = path.join(tempDir, 'sync.db');
  fs.mkdirSync(userDataDir, { recursive: true });

  let server: { url: string; stop: () => Promise<void> } | null = null;
  let context: BrowserContext | null = null;

  try {
    server = await startLocalSyncServer(dbPath);
    context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium',
      headless: true,
      args: [
        `--disable-extensions-except=${EXTENSION_DIST}`,
        `--load-extension=${EXTENSION_DIST}`,
        '--no-sandbox',
      ],
    });

    let [serviceWorker] = context.serviceWorkers();
    if (!serviceWorker) {
      serviceWorker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
    }
    const extensionId = new URL(serviceWorker.url()).hostname;

    const page = await context.newPage();
    await page.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(page.getByTestId('empty-state')).toBeVisible({ timeout: 15_000 });

    // Side Panel HTML remains strictly blocked from direct network calls (connect-src 'none')
    const sidepanelFetchBlocked = await page.evaluate(async (target) => {
      try {
        await window.fetch(`${target}/health`);
        return false;
      } catch {
        return true;
      }
    }, server.url);
    expect(sidepanelFetchBlocked).toBe(true);

    // Stub chrome.permissions.contains/request for headless Chromium E2E so we can test the real
    // MV3 service worker executeExtensionSyncRequest path deterministically without an interactive
    // Chrome native permission dialog.
    await serviceWorker.evaluate((allowedOrigin) => {
      const pattern = `${allowedOrigin}/*`;
      const origContains = chrome.permissions.contains.bind(chrome.permissions);
      chrome.permissions.contains = async (perms) => {
        if (perms.origins?.length === 1 && perms.origins[0] === pattern) {
          return true;
        }
        return origContains(perms);
      };
    }, server.url);
    await page.evaluate((allowedOrigin) => {
      const pattern = `${allowedOrigin}/*`;
      chrome.permissions.request = async (perms) =>
        Boolean(perms.origins?.length === 1 && perms.origins[0] === pattern);
      chrome.permissions.contains = async (perms) =>
        Boolean(perms.origins?.length === 1 && perms.origins[0] === pattern);
      chrome.permissions.remove = async () => true;
    }, server.url);

    // Bridge CORS preflight/response in headless Chromium (which cannot click Chrome's native
    // optional_host_permissions dialog to exempt the service worker from CORS) while still
    // forwarding every real service-worker HTTP request to the real local sync-server.
    const seenSyncRequests: string[] = [];
    await context.route(`${server.url}/**`, async (route) => {
      const req = route.request();
      if (req.method() === 'OPTIONS') {
        await route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': `chrome-extension://${extensionId}`,
            'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
            'access-control-allow-headers':
              'content-type, accept, x-ewa-auth-key, x-ewa-timestamp, x-ewa-nonce, x-ewa-signature, x-ewa-pair-token',
          },
        });
        return;
      }
      seenSyncRequests.push(`${req.method()} ${new URL(req.url()).pathname}`);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers())) {
        if (k.startsWith('x-ewa-') || k === 'content-type' || k === 'accept') {
          headers[k] = v;
        }
      }
      const upstream = await fetch(req.url(), {
        method: req.method(),
        headers,
        body: req.postData() ?? undefined,
      });
      const body = await upstream.text();
      await route.fulfill({
        status: upstream.status,
        contentType: upstream.headers.get('content-type') ?? 'application/json',
        headers: {
          'access-control-allow-origin': `chrome-extension://${extensionId}`,
        },
        body,
      });
    });

    // Add account
    await page.getByTestId('add-account-button').click();
    await page.getByTestId('input-issuer').fill('GitHub');
    await page.getByTestId('input-account-id').fill('alice@ext.io');
    await page.getByTestId('input-secret').fill(SECRET_A);
    await page.getByTestId('submit-add-account').click();
    await expect(page.getByTestId('account-tile')).toHaveCount(1);

    // Enable sync against real local sync-server through MV3 service worker
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-sync').click();
    await page.getByTestId('sync-server-url-input').fill(server.url);
    await page.getByTestId('enable-sync-button').click();

    await expect(page.getByTestId('recovery-key-modal')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('recovery-key-confirm-checkbox').check();
    await page.getByTestId('recovery-key-done').click();

    await expect(page.getByTestId('sync-status-pill')).toHaveAttribute(
      'data-sync-status',
      'synced',
      { timeout: 15_000 }
    );
    expect(seenSyncRequests.length).toBeGreaterThan(0);

    // Verify service worker rejects requests to disallowed/unpinned origins
    const crossOriginBlocked = await page.evaluate(async () => {
      const res = (await chrome.runtime.sendMessage({
        type: 'EWA_SYNC_REQUEST',
        request: {
          method: 'GET',
          url: 'https://disallowed.example.com/health',
          headers: {},
        },
      })) as { ok?: boolean; error?: string };
      return res?.ok === false && /pinned/i.test(res.error ?? '');
    });
    expect(crossOriginBlocked).toBe(true);

    // Verify encrypted record arrived in SQLite with ZERO plaintext (incl. WAL & ciphertext column)
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare('SELECT ciphertext FROM sync_records').all() as Array<{
      ciphertext: string;
    }>;
    db.close();
    expect(rows.length).toBe(1);
    for (const sensitive of [SECRET_A, 'alice@ext.io', 'GitHub']) {
      expect(rows[0]!.ciphertext.includes(sensitive)).toBe(false);
    }

    for (const filePath of [dbPath, `${dbPath}-wal`]) {
      if (fs.existsSync(filePath)) {
        const bytes = fs.readFileSync(filePath);
        for (const sensitive of [SECRET_A, 'alice@ext.io', 'GitHub']) {
          expect(bytes.includes(Buffer.from(sensitive, 'utf8'))).toBe(false);
        }
      }
    }
  } finally {
    if (context) {
      await context.close().catch(() => undefined);
    }
    if (server) {
      await server.stop();
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
