import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test';

const SECRET_A = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const MAIN_ENTRY = path.resolve('apps/desktop/dist/main.mjs');
const SYNC_SERVER_ENTRY = path.resolve('services/sync-server/dist/server.mjs');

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

async function startRedirectServer(): Promise<{ url: string; stop: () => Promise<void> }> {
  const server = http.createServer((_req, res) => {
    res.writeHead(302, { Location: 'https://evil.example.com/health' });
    res.end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to start redirect server');
  }
  return {
    url: `http://127.0.0.1:${addr.port}`,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

test('Electron desktop sync E2E: real sync-server, zero plaintext in SQLite, origin pinning & redirect block', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ewa-electron-sync-e2e-'));
  const userDataDir = path.join(tempDir, 'user-data');
  const dbPath = path.join(tempDir, 'sync.db');
  await fs.mkdir(userDataDir, { recursive: true });

  let server: { url: string; stop: () => Promise<void> } | null = null;
  let redirectServer: { url: string; stop: () => Promise<void> } | null = null;
  let app: ElectronApplication | null = null;

  try {
    server = await startLocalSyncServer(dbPath);
    redirectServer = await startRedirectServer();

    app = await electron.launch({
      args: [MAIN_ENTRY],
      env: {
        ...process.env,
        EWA_USER_DATA_DIR: userDataDir,
        EWA_ELECTRON_E2E: '1',
      },
    });
    const page = await app.firstWindow();
    await expect(page.getByTestId('empty-state')).toBeVisible({ timeout: 15_000 });

    // Standalone renderer remains strictly blocked from direct network calls (connect-src 'none')
    const directFetchBlocked = await page.evaluate(async (target) => {
      try {
        await window.fetch(`${target}/health`);
        return false;
      } catch {
        return true;
      }
    }, server.url);
    expect(directFetchBlocked).toBe(true);

    // Main process fails closed when no sync origin is pinned yet
    const unpinnedRejected = await page.evaluate(async (target) => {
      try {
        await window.everywhereAuth?.syncRequest?.({
          method: 'GET',
          url: `${target}/health`,
          headers: {},
        });
        return false;
      } catch (err) {
        return err instanceof Error && /not pinned/i.test(err.message);
      }
    }, server.url);
    expect(unpinnedRejected).toBe(true);

    // Verify 302 redirects are blocked even on an authorized loopback origin
    const redirectBlocked = await page.evaluate(async (redirectTarget) => {
      await window.everywhereAuth?.syncAuthorizeOrigin?.(redirectTarget);
      try {
        await window.everywhereAuth?.syncRequest?.({
          method: 'GET',
          url: `${redirectTarget}/health`,
          headers: {},
        });
        return false;
      } catch (err) {
        return err instanceof Error && /redirect|network error/i.test(err.message);
      } finally {
        await window.everywhereAuth?.syncRevokeOrigin?.();
      }
    }, redirectServer.url);
    expect(redirectBlocked).toBe(true);

    // Add an account before enabling sync
    await page.getByTestId('add-account-button').click();
    await page.getByTestId('input-issuer').fill('GitHub');
    await page.getByTestId('input-account-id').fill('alice@acme.io');
    await page.getByTestId('input-secret').fill(SECRET_A);
    await page.getByTestId('submit-add-account').click();
    await expect(page.getByTestId('account-tile')).toHaveCount(1);

    // Enable sync pointing at real local sync-server
    await page.getByTestId('menu-button').click();
    await page.getByTestId('menu-sync').click();
    await page.getByTestId('sync-server-url-input').fill(server.url);
    await page.getByTestId('enable-sync-button').click();

    await expect(page.getByTestId('recovery-key-modal')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('recovery-key-confirm-checkbox').check();
    await page.getByTestId('recovery-key-done').click();

    await expect(page.getByTestId('sync-status-pill')).toBeVisible();
    await expect(page.getByTestId('sync-status-pill')).toHaveAttribute(
      'data-sync-status',
      'synced',
      { timeout: 15_000 }
    );

    // Verify encrypted record arrived in real SQLite DB with ZERO plaintext (incl. WAL & ciphertext column)
    const db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db.prepare('SELECT ciphertext FROM sync_records').all() as Array<{
      ciphertext: string;
    }>;
    db.close();
    expect(rows.length).toBe(1);
    for (const sensitive of [SECRET_A, 'alice@acme.io', 'GitHub']) {
      expect(rows[0]!.ciphertext.includes(sensitive)).toBe(false);
    }

    for (const filePath of [dbPath, `${dbPath}-wal`]) {
      const bytes = await fs.readFile(filePath).catch(() => null);
      if (bytes) {
        for (const sensitive of [SECRET_A, 'alice@acme.io', 'GitHub']) {
          expect(bytes.includes(Buffer.from(sensitive, 'utf8'))).toBe(false);
        }
      }
    }

    // Verify main-process origin pinning rejects requests to a different origin via IPC bridge
    const crossOriginRejected = await page.evaluate(async () => {
      try {
        await window.everywhereAuth?.syncRequest?.({
          method: 'GET',
          url: 'https://disallowed.example.com/health',
          headers: {},
        });
        return false;
      } catch (err) {
        return err instanceof Error && /pinned/i.test(err.message);
      }
    });
    expect(crossOriginRejected).toBe(true);

    // Verify non-loopback HTTP is rejected
    const httpRejected = await page.evaluate(async () => {
      try {
        await window.everywhereAuth?.syncRequest?.({
          method: 'GET',
          url: 'http://disallowed.example.com/health',
          headers: {},
        });
        return false;
      } catch {
        return true;
      }
    });
    expect(httpRejected).toBe(true);
  } finally {
    if (app) {
      await app.close().catch(() => undefined);
    }
    if (redirectServer) {
      await redirectServer.stop();
    }
    if (server) {
      await server.stop();
    }
    await fs.rm(tempDir, { recursive: true, force: true });
  }
});
