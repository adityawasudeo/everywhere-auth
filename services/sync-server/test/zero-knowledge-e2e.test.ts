import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import { SyncAuthError, SyncService, VaultService } from '@everywhere-auth/core';
import {
  ControllableTestClock,
  createMockPlatformAdapter,
  type SyncHttpRequest,
  type SyncHttpResponse,
  type SyncTransport,
} from '@everywhere-auth/platform';
import { createSyncServerApp } from '../src/app.js';
import type { SyncServerConfig } from '../src/config.js';
import { SqliteSyncRepository } from '../src/sqlite-repository.js';

function createRealHttpTransport(): SyncTransport {
  return {
    async checkPermission() {
      return 'granted';
    },
    async requestPermission() {
      return true;
    },
    async request(req: SyncHttpRequest): Promise<SyncHttpResponse> {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        ...(req.body !== undefined ? { body: req.body } : {}),
      });
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => {
        headers[k] = v;
      });
      return {
        status: res.status,
        headers,
        body: await res.text(),
      };
    },
  };
}

describe('zero-knowledge end-to-end sync (real HTTP + real SQLite WAL)', () => {
  let tempDir: string | null = null;

  afterEach(() => {
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  });

  it('pairs 2 devices, syncs add/edit/HOTP/delete/conflict/rotate, and leaks ZERO plaintext to SQLite', async () => {
    tempDir = mkdtempSync(join(tmpdir(), 'ewa-sync-zk-'));
    const dbPath = join(tempDir, 'sync.db');
    const clock = new ControllableTestClock(Date.parse('2026-06-01T12:00:00.000Z'));

    const repo = new SqliteSyncRepository(dbPath);
    const config: SyncServerConfig = {
      port: 0,
      host: '127.0.0.1',
      dbPath,
      maxVaults: 100,
      maxVaultRecords: 1000,
      maxBlobBytes: 16_384,
      maxRequestBodyBytes: 2 * 1024 * 1024,
      maxActivePairingsPerVault: 5,
      rateLimitPerMin: 1000,
      pairingTtlMs: 60_000,
      clockSkewMs: 5 * 60 * 1000,
      trustProxy: false,
    };
    const app = createSyncServerApp({
      repository: repo,
      config,
      now: () => clock.now(),
    });

    const server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((resolve) => {
      server.once('listening', () => resolve());
    });
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP address');
    }
    const serverUrl = `http://127.0.0.1:${address.port}`;

    try {
      const secrets = {
        totpName: 'SuperSecretGitHubProd',
        totpIssuer: 'GitHubEnterpriseZK',
        totpEmail: 'founder-zk@secretcorp.example',
        totpSecret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
        hotpName: 'HardwareBackupTokenZK',
        hotpSecret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
      };

      // Device 1 setup (deterministic clock)
      const p1 = createMockPlatformAdapter({
        clock,
        syncTransport: createRealHttpTransport(),
      });
      const v1 = new VaultService(p1);
      await v1.initialize();
      const s1 = new SyncService(p1, v1);

      const totpAcc = await v1.addAccount({
        displayName: secrets.totpName,
        issuer: secrets.totpIssuer,
        accountId: secrets.totpEmail,
        secret: secrets.totpSecret,
      });
      const hotpAcc = await v1.addAccount({
        displayName: secrets.hotpName,
        issuer: 'YubicoZK',
        accountId: 'ops-zk@secretcorp.example',
        secret: secrets.hotpSecret,
        type: 'hotp',
        counter: 1,
      });

      await s1.enableSync(serverUrl);
      clock.advanceBy(1_000);

      // Device 2 ephemeral ECDH pairing (6-digit ECDH-derived SAS)
      const p2 = createMockPlatformAdapter({
        clock,
        syncTransport: createRealHttpTransport(),
      });
      const v2 = new VaultService(p2);
      await v2.initialize();
      const s2 = new SyncService(p2, v2);

      const hostSession = await s1.startHostingPairing();
      const joinSession = await s2.joinPairing(hostSession.pairingUri, 'Phone-ZK');
      const status = await s1.pollPairingJoin(hostSession);
      expect(status.status).toBe('joined');
      expect(status.sasCode).toMatch(/^\d{6}$/);
      expect(status.sasCode).toBe(joinSession.sasCode);
      await s1.approvePairing(hostSession, status.pk2Raw!);

      const blobRes = await s2.pollPairingBlob(joinSession);
      expect(blobRes.status).toBe('completed');
      expect(
        v2
          .listAccounts()
          .map((a) => a.displayName)
          .sort()
      ).toEqual([secrets.hotpName, secrets.totpName].sort());

      // Offline concurrent HOTP increments + edit (advance clock deterministically)
      clock.advanceBy(5_000);
      await v1.incrementHotpCounter(hotpAcc.id);
      clock.advanceBy(1_000);
      await v1.incrementHotpCounter(hotpAcc.id); // counter = 3
      await s1.markRecordsDirty([hotpAcc.id]);

      clock.advanceBy(2_000);
      await v2.incrementHotpCounter(hotpAcc.id); // counter = 2
      await v2.updateAccount(totpAcc.id, { displayName: 'RenamedByDevice2ZK' });
      await s2.markRecordsDirty([hotpAcc.id, totpAcc.id]);

      await s1.syncNow();
      await s2.syncNow(); // hits 409 conflict on hotpAcc -> auto-merges max(counter)=3!
      await s1.syncNow(); // pulls rename from device 2

      expect(v1.getAccount(totpAcc.id)?.displayName).toBe('RenamedByDevice2ZK');
      expect(v2.getAccount(hotpAcc.id)?.counter).toBe(3);

      // Delete on Device 1 -> propagates tombstone to Device 2
      clock.advanceBy(5_000);
      await v1.deleteAccount(totpAcc.id);
      await s1.markRecordsDirty([totpAcc.id]);
      await s1.syncNow();
      await s2.syncNow();
      expect(v2.getAccount(totpAcc.id)).toBeNull();

      // Key rotation on Device 1 -> revokes Device 2
      clock.advanceBy(5_000);
      const rotated = await s1.rotateSyncKey();
      expect(rotated.currentSeq).toBeGreaterThan(0);
      await expect(s2.syncNow()).rejects.toThrow(SyncAuthError);

      // Verify SQLite actually holds persisted encrypted rows (> 0) before scanning raw files
      const inspectDb = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const recCount = inspectDb.prepare('SELECT COUNT(*) AS cnt FROM sync_records').get() as {
          cnt: number;
        };
        expect(recCount.cnt).toBe(2); // 1 active HOTP + 1 tombstoned TOTP
      } finally {
        inspectDb.close();
      }

      // Inspect raw SQLite DB and WAL bytes on disk (both UTF-8 and raw Buffer.includes) for ZERO plaintext leakage
      const filesToScan = [dbPath, `${dbPath}-wal`].filter((f) => existsSync(f));
      expect(filesToScan.length).toBeGreaterThan(0);

      const forbiddenStrings = [
        ...Object.values(secrets),
        'RenamedByDevice2ZK',
        'ops-zk@secretcorp.example',
        'YubicoZK',
      ];
      for (const file of filesToScan) {
        const rawBuf = readFileSync(file);
        const rawText = rawBuf.toString('utf8');
        for (const forbidden of forbiddenStrings) {
          expect(rawBuf.includes(Buffer.from(forbidden, 'utf8'))).toBe(false);
          expect(rawText).not.toContain(forbidden);
        }
      }
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      repo.close();
    }
  });
});
