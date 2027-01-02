import {
  ControllableTestClock,
  createMockPlatformAdapter,
  createMockSyncTransport,
  type SyncHttpRequest,
  type SyncHttpResponse,
} from '@everywhere-auth/platform';
import { describe, expect, it } from 'vitest';
import {
  InvalidAccountError,
  SYNC_PENDING_ROTATION_STORAGE_KEY,
  SyncAuthError,
  SyncConflictError,
  SyncError,
  SyncNetworkError,
  SyncService,
  VaultService,
  type SyncPushItem,
} from '../src/index.js';

interface FakeVaultState {
  authVerifier: string;
  currentSeq: number;
  records: Map<
    string,
    { recordId: string; serverSeq: number; clientRevision: number; ciphertext: string }
  >;
}

function createFakeSyncServer() {
  const vaults = new Map<string, FakeVaultState>();
  const pairings = new Map<
    string,
    {
      vaultId: string;
      pk1: string;
      pk2?: string;
      deviceLabel?: string;
      ciphertext?: string;
      status: 'waiting' | 'joined' | 'completed';
      expiresAt: string;
    }
  >();
  let forceSyncStatus: { status: number; body?: unknown; count: number } | null = null;
  let injectBeforeSync: (() => Promise<void> | void) | null = null;
  let injectBeforeRotate: (() => Promise<void> | void) | null = null;
  let syncCallCount = 0;

  const handler = async (req: SyncHttpRequest): Promise<SyncHttpResponse> => {
    const url = new URL(req.url);
    const path = url.pathname;
    const json = (status: number, data: unknown): SyncHttpResponse => ({
      status,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    });

    if (req.method === 'POST' && path === '/v1/vaults') {
      const body = JSON.parse(req.body ?? '{}') as { vaultId: string; authVerifier: string };
      if (vaults.has(body.vaultId)) {
        return json(409, { error: 'VAULT_EXISTS' });
      }
      vaults.set(body.vaultId, {
        authVerifier: body.authVerifier,
        currentSeq: 0,
        records: new Map(),
      });
      return json(201, { vaultId: body.vaultId, currentSeq: 0 });
    }

    const syncMatch = /^\/v1\/vaults\/([^/]+)\/sync$/.exec(path);
    if (req.method === 'POST' && syncMatch) {
      syncCallCount += 1;
      if (forceSyncStatus !== null && forceSyncStatus.count > 0) {
        forceSyncStatus.count -= 1;
        const { status, body } = forceSyncStatus;
        if (forceSyncStatus.count === 0) {
          forceSyncStatus = null;
        }
        return json(
          status,
          body ?? {
            error: 'CONFLICT',
            currentSeq: 0,
            conflicts: ['11111111-1111-4111-8111-111111111111'],
            pull: [],
          }
        );
      }
      if (injectBeforeSync) {
        const fn = injectBeforeSync;
        injectBeforeSync = null;
        await fn();
      }
      const vault = vaults.get(syncMatch[1]!);
      if (!vault) return json(404, { error: 'NOT_FOUND' });
      const body = JSON.parse(req.body ?? '{}') as { lastKnownSeq: number; push: SyncPushItem[] };
      const conflicts: string[] = [];
      for (const item of body.push) {
        const existingSeq = vault.records.get(item.recordId)?.serverSeq ?? 0;
        if (existingSeq !== item.baseSeq) {
          conflicts.push(item.recordId);
        }
      }
      if (conflicts.length > 0) {
        const pull = Array.from(vault.records.values()).filter(
          (r) => r.serverSeq > body.lastKnownSeq || conflicts.includes(r.recordId)
        );
        return json(409, { error: 'CONFLICT', currentSeq: vault.currentSeq, conflicts, pull });
      }
      const accepted: Array<{ recordId: string; serverSeq: number }> = [];
      const pushedIds = new Set<string>();
      for (const item of body.push) {
        vault.currentSeq += 1;
        vault.records.set(item.recordId, {
          recordId: item.recordId,
          serverSeq: vault.currentSeq,
          clientRevision: item.clientRevision,
          ciphertext: item.ciphertext,
        });
        accepted.push({ recordId: item.recordId, serverSeq: vault.currentSeq });
        pushedIds.add(item.recordId);
      }
      const pull = Array.from(vault.records.values()).filter(
        (r) => r.serverSeq > body.lastKnownSeq && !pushedIds.has(r.recordId)
      );
      return json(200, { currentSeq: vault.currentSeq, accepted, pull });
    }

    const rotateMatch = /^\/v1\/vaults\/([^/]+)\/rotate$/.exec(path);
    if (req.method === 'POST' && rotateMatch) {
      if (injectBeforeRotate) {
        const fn = injectBeforeRotate;
        injectBeforeRotate = null;
        await fn();
      }
      const vault = vaults.get(rotateMatch[1]!);
      if (!vault) return json(404, { error: 'NOT_FOUND' });
      const body = JSON.parse(req.body ?? '{}') as {
        newAuthVerifier: string;
        expectedSeq: number;
        records: Array<{ recordId: string; clientRevision: number; ciphertext: string }>;
      };
      if (body.expectedSeq !== vault.currentSeq) {
        return json(409, { error: 'CONFLICT' });
      }
      vault.currentSeq += 1;
      vault.authVerifier = body.newAuthVerifier;
      vault.records.clear();
      for (const r of body.records) {
        vault.records.set(r.recordId, { ...r, serverSeq: vault.currentSeq });
      }
      return json(200, { currentSeq: vault.currentSeq });
    }

    const deleteVaultMatch = /^\/v1\/vaults\/([^/]+)$/.exec(path);
    if (req.method === 'DELETE' && deleteVaultMatch) {
      vaults.delete(deleteVaultMatch[1]!);
      return { status: 204, headers: {}, body: '' };
    }

    if (req.method === 'POST' && path === '/v1/pair') {
      const body = JSON.parse(req.body ?? '{}') as { pairId: string; pk1: string };
      const expiresAt = '2026-01-01T00:01:00.000Z';
      pairings.set(body.pairId, {
        vaultId: Array.from(vaults.keys())[0]!,
        pk1: body.pk1,
        status: 'waiting',
        expiresAt,
      });
      return json(201, { pairId: body.pairId, expiresAt });
    }

    const joinMatch = /^\/v1\/pair\/([^/]+)\/join$/.exec(path);
    if (req.method === 'POST' && joinMatch) {
      const slot = pairings.get(joinMatch[1]!);
      if (!slot) return json(404, { error: 'NOT_FOUND' });
      const body = JSON.parse(req.body ?? '{}') as { pk2: string; deviceLabel: string };
      slot.pk2 = body.pk2;
      slot.deviceLabel = body.deviceLabel;
      slot.status = 'joined';
      return json(200, { status: 'joined', expiresAt: slot.expiresAt });
    }

    const statusMatch = /^\/v1\/pair\/([^/]+)\/status$/.exec(path);
    if (req.method === 'GET' && statusMatch) {
      const slot = pairings.get(statusMatch[1]!);
      if (!slot) return json(404, { error: 'NOT_FOUND' });
      return json(200, {
        status: slot.status,
        ...(slot.status === 'joined' ? { pk2: slot.pk2, deviceLabel: slot.deviceLabel } : {}),
        expiresAt: slot.expiresAt,
      });
    }

    const completeMatch = /^\/v1\/pair\/([^/]+)\/complete$/.exec(path);
    if (req.method === 'POST' && completeMatch) {
      const slot = pairings.get(completeMatch[1]!);
      if (!slot) return json(404, { error: 'NOT_FOUND' });
      const body = JSON.parse(req.body ?? '{}') as { ciphertext: string };
      slot.ciphertext = body.ciphertext;
      slot.status = 'completed';
      return json(200, { status: 'completed' });
    }

    const blobMatch = /^\/v1\/pair\/([^/]+)\/blob$/.exec(path);
    if (req.method === 'GET' && blobMatch) {
      const slot = pairings.get(blobMatch[1]!);
      if (!slot) return json(404, { error: 'NOT_FOUND' });
      if (slot.status !== 'completed') {
        return json(202, { status: 'waiting_approval' });
      }
      pairings.delete(blobMatch[1]!);
      return json(200, { status: 'completed', ciphertext: slot.ciphertext });
    }

    const delPairMatch = /^\/v1\/pair\/([^/]+)$/.exec(path);
    if (req.method === 'DELETE' && delPairMatch) {
      pairings.delete(delPairMatch[1]!);
      return { status: 204, headers: {}, body: '' };
    }

    return json(404, { error: 'UNHANDLED' });
  };

  return {
    handler,
    vaults,
    getSyncCallCount: () => syncCallCount,
    setForceSyncStatus(status: number | null, count = 1, body?: unknown) {
      forceSyncStatus = status === null ? null : { status, body, count };
    },
    setInjectBeforeSync(fn: (() => Promise<void> | void) | null) {
      injectBeforeSync = fn;
    },
    setInjectBeforeRotate(fn: (() => Promise<void> | void) | null) {
      injectBeforeRotate = fn;
    },
  };
}

describe('SyncService', () => {
  it('throws when PlatformAdapter has no syncTransport and auto-sets supportsSync when provided', () => {
    const clock = new ControllableTestClock(Date.parse('2026-01-01T00:00:00.000Z'));
    const platform = createMockPlatformAdapter({ clock });
    const vault = new VaultService(platform);
    expect(() => new SyncService(platform, vault)).toThrow(SyncError);

    const withSync = createMockPlatformAdapter({
      clock,
      syncTransport: createMockSyncTransport(),
    });
    expect(withSync.capabilities.supportsSync).toBe(true);
  });

  it('enables sync, restores via Recovery Key, pairs (pushing pre-existing local records), rotates, and disables', async () => {
    const clock = new ControllableTestClock(Date.parse('2026-01-01T00:00:00.000Z'));
    const server = createFakeSyncServer();

    const p1 = createMockPlatformAdapter({
      clock,
      syncTransport: createMockSyncTransport({ handler: server.handler }),
    });
    const v1 = new VaultService(p1);
    await v1.initialize();
    const acc = await v1.addAccount({
      displayName: 'GitHub',
      issuer: 'GitHub',
      accountId: 'alice@example.com',
      secret: 'JBSWY3DPEHPK3PXP',
    });

    const s1 = new SyncService(p1, v1);
    const { recoveryKey, syncResult } = await s1.enableSync('https://sync.example.com');
    expect(syncResult.pushed).toBe(1);
    expect(await s1.exportRecoveryKey()).toBe(recoveryKey);

    // Restore on Device 2
    const p2 = createMockPlatformAdapter({
      clock,
      syncTransport: createMockSyncTransport({ handler: server.handler }),
    });
    const v2 = new VaultService(p2);
    await v2.initialize();
    const s2 = new SyncService(p2, v2);
    const restored = await s2.restoreFromRecoveryKey(recoveryKey);
    expect(restored.pulled).toBe(1);
    expect(v2.listAccounts().map((a) => a.displayName)).toEqual(['GitHub']);

    // Rotate key on Device 1
    const rotated = await s1.rotateSyncKey();
    expect(rotated.currentSeq).toBe(2);
    expect(rotated.recoveryKey).not.toBe(recoveryKey);

    // 401 handling
    server.setForceSyncStatus(401, 1, { error: 'UNAUTHORIZED' });
    await expect(s2.syncNow()).rejects.toThrow(SyncAuthError);

    // Device 3 already has a pre-existing local account before pairing via QR
    const p3 = createMockPlatformAdapter({
      clock,
      syncTransport: createMockSyncTransport({ handler: server.handler }),
    });
    const v3 = new VaultService(p3);
    await v3.initialize();
    await v3.addAccount({
      displayName: 'Device3LocalOnly',
      issuer: 'GitLab',
      accountId: 'd3@example.com',
      secret: 'GEZDGNBVGY3TQOJQ',
    });
    const s3 = new SyncService(p3, v3);

    const hostSession = await s1.startHostingPairing();
    const joinSession = await s3.joinPairing(hostSession.pairingUri, 'Laptop\u202E');
    expect((await s3.pollPairingBlob(joinSession)).status).toBe('waiting_approval');
    const joinedInfo = await s1.pollPairingJoin(hostSession);
    expect(joinedInfo.status).toBe('joined');
    expect(joinedInfo.deviceLabel).toBe('Laptop');
    expect(joinedInfo.sasCode).toMatch(/^\d{6}$/);
    expect(joinedInfo.sasCode).toBe(joinSession.sasCode);
    await s1.approvePairing(hostSession, joinedInfo.pk2Raw!);
    const blobRes = await s3.pollPairingBlob(joinSession);
    expect(blobRes.status).toBe('completed');

    // Device 3 pushed its pre-existing local account so Device 1 receives it on next sync!
    await s1.syncNow();
    expect(
      v1
        .listAccounts()
        .map((a) => a.displayName)
        .sort()
    ).toEqual(['Device3LocalOnly', 'GitHub']);

    // cancelPairing alias
    const hostSession2 = await s1.startHostingPairing();
    await s1.cancelPairing(hostSession2);

    // Disable locally (without deleting remote) and re-enable cleanly on same server
    await s1.disableSync({ deleteRemote: false });
    expect(await s1.getConfig()).toBeNull();
    const reenabled = await s1.enableSync('https://sync.example.com');
    expect(reenabled.syncResult.pushed).toBe(2);

    // Disable with deleteRemote
    await s1.disableSync({ deleteRemote: true });
    expect(await s1.getConfig()).toBeNull();
    expect(acc.id).toBeTruthy();
  });

  it('preserves concurrent local mutations during in-flight syncNow() and coalesces follow-up syncs', async () => {
    const clock = new ControllableTestClock(Date.parse('2026-01-01T00:00:00.000Z'));
    const server = createFakeSyncServer();

    const p1 = createMockPlatformAdapter({
      clock,
      syncTransport: createMockSyncTransport({ handler: server.handler }),
    });
    const v1 = new VaultService(p1);
    await v1.initialize();
    const accA = await v1.addAccount({
      displayName: 'AccountA',
      secret: 'JBSWY3DPEHPK3PXP',
    });
    const s1 = new SyncService(p1, v1);
    const { recoveryKey } = await s1.enableSync('https://sync.example.com');

    // Device 2 pushes a new remote record B
    const p2 = createMockPlatformAdapter({
      clock,
      syncTransport: createMockSyncTransport({ handler: server.handler }),
    });
    const v2 = new VaultService(p2);
    await v2.initialize();
    const s2 = new SyncService(p2, v2);
    await s2.restoreFromRecoveryKey(recoveryKey);
    const accB = await v2.addAccount({
      displayName: 'RemoteB',
      secret: 'GEZDGNBVGY3TQOJQ',
    });
    await s2.markRecordsDirty([accB.id]);
    await s2.syncNow();

    // While Device 1 is pulling RemoteB, user concurrently adds LocalC AND edits AccountA!
    let accCId = '';
    server.setInjectBeforeSync(async () => {
      clock.advanceBy(1000);
      await v1.updateAccount(accA.id, { displayName: 'AccountA-EditedMidFlight' });
      const accC = await v1.addAccount({
        displayName: 'LocalC-AddedMidFlight',
        secret: 'MFRGGZDFMZTWQ2LK',
      });
      accCId = accC.id;
      await s1.markRecordsDirty([accA.id, accC.id]);
    });

    // Launch two concurrent syncNow() calls; second should trigger follow-up pass
    const [r1, r2] = await Promise.all([s1.syncNow(), s1.syncNow()]);
    expect(r1.pulled).toBe(1);
    expect(r2.currentSeq).toBeGreaterThanOrEqual(r1.currentSeq);

    // Neither AccountA's edit nor LocalC was overwritten, and both were pushed to Device 2!
    expect(v1.getAccount(accA.id)?.displayName).toBe('AccountA-EditedMidFlight');
    expect(v1.getAccount(accCId)?.displayName).toBe('LocalC-AddedMidFlight');
    expect(v1.getAccount(accB.id)?.displayName).toBe('RemoteB');
    expect((await s1.getState()).dirtyRecordIds).toEqual([]);

    await s2.syncNow();
    expect(v2.getAccount(accA.id)?.displayName).toBe('AccountA-EditedMidFlight');
    expect(v2.getAccount(accCId)?.displayName).toBe('LocalC-AddedMidFlight');
  });

  it('auto-merges on 409 Conflict, resets missing server baseSeq, and paginates >2000 dirty records', async () => {
    const clock = new ControllableTestClock(Date.parse('2026-01-01T00:00:00.000Z'));
    const server = createFakeSyncServer();

    const p1 = createMockPlatformAdapter({
      clock,
      syncTransport: createMockSyncTransport({ handler: server.handler }),
    });
    const v1 = new VaultService(p1);
    await v1.initialize();
    const acc = await v1.addAccount({
      displayName: 'Original',
      secret: 'JBSWY3DPEHPK3PXP',
    });
    const s1 = new SyncService(p1, v1);
    await s1.enableSync('https://sync.example.com');

    // Edit locally on device 1 and mark dirty
    await v1.updateAccount(acc.id, { displayName: 'Local Edit' });
    await s1.markRecordsDirty([acc.id]);

    // Simulate concurrent server bump so first sync returns 409
    server.setInjectBeforeSync(() => {
      const vault = server.vaults.get(v1.getVaultId())!;
      const existing = vault.records.get(acc.id)!;
      vault.currentSeq += 1;
      vault.records.set(acc.id, { ...existing, serverSeq: vault.currentSeq });
    });

    const result = await s1.syncNow();
    expect(result.pushed).toBe(1);
    expect(v1.getAccount(acc.id)?.displayName).toBe('Local Edit');

    // Simulate server losing a record while client still holds stale recordServerSeqs[acc.id] > 0
    server.vaults.get(v1.getVaultId())!.records.delete(acc.id);
    await v1.updateAccount(acc.id, { displayName: 'Re-pushed After Reset' });
    await s1.markRecordsDirty([acc.id]);
    const resetRes = await s1.syncNow();
    expect(resetRes.pushed).toBe(1);
    expect(server.vaults.get(v1.getVaultId())!.records.has(acc.id)).toBe(true);

    // Persistent 409 fails after max retries
    server.setForceSyncStatus(409, 10, {
      error: 'CONFLICT',
      currentSeq: 0,
      conflicts: [acc.id],
      pull: [],
    });
    await expect(s1.syncNow()).rejects.toThrow(SyncConflictError);
    server.setForceSyncStatus(null);

    // Multi-batch pagination > 2,000 records (5 batches of 500 = 2,100 records)
    const manyRecords = Array.from({ length: 2_100 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      displayName: `Acct ${i}`,
      issuer: 'Test',
      accountId: `u${i}@example.com`,
      secret: 'JBSWY3DPEHPK3PXP',
      type: 'totp' as const,
      algorithm: 'SHA-1' as const,
      digits: 6 as const,
      period: 30,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
      revision: 1,
    }));
    await v1.applySyncedRecords(manyRecords);
    await s1.markRecordsDirty(manyRecords.map((r) => r.id));
    const batchRes = await s1.syncNow();
    expect(batchRes.pushed).toBe(2_100);
    expect((await s1.getState()).dirtyRecordIds).toEqual([]);
  }, 30_000);

  it('rolls back restoreFromRecoveryKey on 401 and recovers interrupted rotateSyncKey via pending backup', async () => {
    const clock = new ControllableTestClock(Date.parse('2026-01-01T00:00:00.000Z'));
    const server = createFakeSyncServer();

    const p1 = createMockPlatformAdapter({
      clock,
      syncTransport: createMockSyncTransport({ handler: server.handler }),
    });
    const v1 = new VaultService(p1);
    await v1.initialize();
    const acc = await v1.addAccount({ displayName: 'GitHub', secret: 'JBSWY3DPEHPK3PXP' });
    const s1 = new SyncService(p1, v1);
    const { recoveryKey } = await s1.enableSync('https://sync.example.com');

    // Failed restoreFromRecoveryKey must NOT persist broken sync config
    const p2 = createMockPlatformAdapter({
      clock,
      syncTransport: createMockSyncTransport({ handler: server.handler }),
    });
    const v2 = new VaultService(p2);
    await v2.initialize();
    const s2 = new SyncService(p2, v2);
    server.setForceSyncStatus(401, 1, { error: 'UNAUTHORIZED' });
    await expect(s2.restoreFromRecoveryKey(recoveryKey)).rejects.toThrow(SyncAuthError);
    expect(await s2.getConfig()).toBeNull();

    // Mid-flight local edit during rotateSyncKey stays dirty instead of being wiped
    server.setInjectBeforeRotate(async () => {
      clock.advanceBy(1000);
      await v1.updateAccount(acc.id, { displayName: 'EditedDuringRotate' });
      await s1.markRecordsDirty([acc.id]);
    });
    await s1.rotateSyncKey();
    expect((await s1.getState()).dirtyRecordIds).toContain(acc.id);
    expect(await p1.secureStorage.getSecret(SYNC_PENDING_ROTATION_STORAGE_KEY)).toBeNull();

    // Simulate crash-recovery: pending rotation config left in secureStorage while current config gets 401
    const currentCfg = (await s1.getConfig())!;
    await p1.secureStorage.setSecret(SYNC_PENDING_ROTATION_STORAGE_KEY, JSON.stringify(currentCfg));
    server.setForceSyncStatus(401, 1, { error: 'UNAUTHORIZED' });
    const recovered = await s1.syncNow();
    expect(recovered.pushed).toBeGreaterThanOrEqual(1);
    expect(await p1.secureStorage.getSecret(SYNC_PENDING_ROTATION_STORAGE_KEY)).toBeNull();
  });

  it('validates VaultService.applySyncedRecords invariants (duplicate IDs & invalid schema)', async () => {
    const clock = new ControllableTestClock(Date.parse('2026-01-01T00:00:00.000Z'));
    const p = createMockPlatformAdapter({ clock });
    const v = new VaultService(p);
    await v.initialize();
    const acc = await v.addAccount({ displayName: 'A', secret: 'JBSWY3DPEHPK3PXP' });

    await expect(v.applySyncedRecords([acc, acc])).rejects.toThrow(InvalidAccountError);
    await expect(v.applySyncedRecords([{ ...acc, displayName: '' }])).rejects.toThrow(
      InvalidAccountError
    );
  });

  it('handles SyncClient error responses, invalid response schemas, transport errors, and denied permissions', async () => {
    const clock = new ControllableTestClock(Date.parse('2026-01-01T00:00:00.000Z'));
    const { SyncClient, SyncPairingError, deriveSyncKeys, generateMasterKey } =
      await import('../src/index.js');
    const { authKey } = await deriveSyncKeys(generateMasterKey());
    const serverUrl = 'https://sync.example.com';
    const vaultId = '11111111-1111-4111-8111-111111111111';
    const pairId = '22222222-2222-4222-8222-222222222222';

    const transport = createMockSyncTransport();
    const client = new SyncClient(transport, clock);

    // Transport throws
    transport.setHandler(() => {
      throw new Error('offline');
    });
    await expect(client.createVault(serverUrl, vaultId, 'v')).rejects.toThrow(SyncNetworkError);

    // Invalid JSON
    transport.setHandler(() => ({ status: 200, headers: {}, body: 'not-json' }));
    await expect(client.createVault(serverUrl, vaultId, 'v')).rejects.toThrow(SyncNetworkError);

    // Valid JSON but invalid schema (protects against malicious/corrupted server responses)
    transport.setHandler(() => ({ status: 200, headers: {}, body: '{"unexpected":true}' }));
    await expect(client.createVault(serverUrl, vaultId, 'v')).rejects.toThrow(SyncNetworkError);
    await expect(
      client.sync({ serverUrl, vaultId, authKey, lastKnownSeq: 0, push: [] })
    ).rejects.toThrow(SyncNetworkError);
    await expect(client.getPairingStatus(serverUrl, pairId, 't')).rejects.toThrow(SyncPairingError);

    // createVault 409 & 500
    transport.setHandler(() => ({ status: 409, headers: {}, body: '{}' }));
    await expect(client.createVault(serverUrl, vaultId, 'v')).rejects.toThrow(SyncConflictError);
    transport.setHandler(() => ({ status: 500, headers: {}, body: '{}' }));
    await expect(client.createVault(serverUrl, vaultId, 'v')).rejects.toThrow(SyncNetworkError);

    // sync 500
    await expect(
      client.sync({ serverUrl, vaultId, authKey, lastKnownSeq: 0, push: [] })
    ).rejects.toThrow(SyncNetworkError);

    // rotateVaultKey 401, 409, 500
    transport.setHandler(() => ({ status: 401, headers: {}, body: '{}' }));
    await expect(
      client.rotateVaultKey({
        serverUrl,
        vaultId,
        oldAuthKey: authKey,
        newAuthVerifier: 'v',
        expectedSeq: 0,
        records: [],
      })
    ).rejects.toThrow(SyncAuthError);
    transport.setHandler(() => ({ status: 409, headers: {}, body: '{}' }));
    await expect(
      client.rotateVaultKey({
        serverUrl,
        vaultId,
        oldAuthKey: authKey,
        newAuthVerifier: 'v',
        expectedSeq: 0,
        records: [],
      })
    ).rejects.toThrow(SyncConflictError);
    transport.setHandler(() => ({ status: 500, headers: {}, body: '{}' }));
    await expect(
      client.rotateVaultKey({
        serverUrl,
        vaultId,
        oldAuthKey: authKey,
        newAuthVerifier: 'v',
        expectedSeq: 0,
        records: [],
      })
    ).rejects.toThrow(SyncNetworkError);

    // deleteVault 401, 404, 500
    transport.setHandler(() => ({ status: 401, headers: {}, body: '{}' }));
    await expect(client.deleteVault(serverUrl, vaultId, authKey)).rejects.toThrow(SyncAuthError);
    transport.setHandler(() => ({ status: 404, headers: {}, body: '{}' }));
    await expect(client.deleteVault(serverUrl, vaultId, authKey)).resolves.toBeUndefined();
    transport.setHandler(() => ({ status: 500, headers: {}, body: '{}' }));
    await expect(client.deleteVault(serverUrl, vaultId, authKey)).rejects.toThrow(SyncNetworkError);

    // pairing errors
    transport.setHandler(() => ({ status: 401, headers: {}, body: '{}' }));
    await expect(
      client.createPairing({ serverUrl, authKey, pairId, hostTokenHash: 'h', pk1: 'k' })
    ).rejects.toThrow(SyncAuthError);
    await expect(client.getPairingStatus(serverUrl, pairId, 't')).rejects.toThrow(SyncPairingError);
    await expect(client.getPairingBlob(serverUrl, pairId, 't')).rejects.toThrow(SyncPairingError);
    await expect(client.deletePairing(serverUrl, pairId, 't')).rejects.toThrow(SyncPairingError);

    transport.setHandler(() => ({ status: 410, headers: {}, body: '{}' }));
    await expect(
      client.joinPairing({ serverUrl, pairId, pk2: 'k', joinTokenHash: 'h', deviceLabel: 'd' })
    ).rejects.toThrow(SyncPairingError);
    await expect(client.getPairingStatus(serverUrl, pairId, 't')).rejects.toThrow(SyncPairingError);
    await expect(
      client.completePairing({ serverUrl, pairId, hostToken: 't', ciphertext: 'c' })
    ).rejects.toThrow(SyncPairingError);
    await expect(client.getPairingBlob(serverUrl, pairId, 't')).rejects.toThrow(SyncPairingError);

    transport.setHandler(() => ({ status: 409, headers: {}, body: '{}' }));
    await expect(
      client.joinPairing({ serverUrl, pairId, pk2: 'k', joinTokenHash: 'h', deviceLabel: 'd' })
    ).rejects.toThrow(SyncPairingError);

    transport.setHandler(() => ({ status: 500, headers: {}, body: '{}' }));
    await expect(
      client.createPairing({ serverUrl, authKey, pairId, hostTokenHash: 'h', pk1: 'k' })
    ).rejects.toThrow(SyncPairingError);
    await expect(
      client.joinPairing({ serverUrl, pairId, pk2: 'k', joinTokenHash: 'h', deviceLabel: 'd' })
    ).rejects.toThrow(SyncPairingError);
    await expect(client.getPairingStatus(serverUrl, pairId, 't')).rejects.toThrow(SyncPairingError);
    await expect(
      client.completePairing({ serverUrl, pairId, hostToken: 't', ciphertext: 'c' })
    ).rejects.toThrow(SyncPairingError);
    await expect(client.getPairingBlob(serverUrl, pairId, 't')).rejects.toThrow(SyncPairingError);
    await expect(client.deletePairing(serverUrl, pairId, 't')).rejects.toThrow(SyncPairingError);

    // Permission denied on enableSync & restoreFromRecoveryKey
    const deniedTransport = createMockSyncTransport({ grantPermissionResult: false });
    const p = createMockPlatformAdapter({ clock, syncTransport: deniedTransport });
    const v = new VaultService(p);
    await v.initialize();
    const s = new SyncService(p, v);
    await expect(s.enableSync(serverUrl)).rejects.toThrow(SyncError);
    await expect(s.markRecordsDirty(['x'])).resolves.toBeUndefined();
    await expect(s.markRecordsDirty([])).resolves.toBeUndefined();
    await expect(s.syncNow()).rejects.toThrow(SyncError);

    // Corrupted stored config/state falls back cleanly
    await p.secureStorage.setSecret('ewa_sync_config_v1', '{bad-json');
    await p.secureStorage.setSecret('ewa_sync_state_v1', '{bad-json');
    expect(await s.getConfig()).toBeNull();
    expect((await s.getState()).lastKnownSeq).toBe(0);
  });

  it('prunes pre-sync standalone tombstones on pairing so initial sync merges the live superset without deleting host accounts', async () => {
    const clock = new ControllableTestClock(Date.parse('2026-01-01T00:00:00.000Z'));
    const server = createFakeSyncServer();

    // Device 1 (Host, e.g. Chrome) has 2 accounts and enables sync
    const p1 = createMockPlatformAdapter({
      clock,
      syncTransport: createMockSyncTransport({ handler: server.handler }),
    });
    const v1 = new VaultService(p1);
    await v1.initialize();
    const acc1 = await v1.addAccount({
      displayName: 'GitHub',
      issuer: 'GitHub',
      accountId: 'alice@example.com',
      secret: 'JBSWY3DPEHPK3PXP',
    });
    const acc2 = await v1.addAccount({
      displayName: 'AWS',
      issuer: 'AWS',
      accountId: 'root@example.com',
      secret: 'GEZDGNBVGY3TQOJQ',
    });
    const s1 = new SyncService(p1, v1);
    await s1.enableSync('https://sync.example.com');

    // Device 2 (Standalone, e.g. Mobile) starts with the exact same 2 accounts (same IDs, e.g. from prior transfer)
    const p2 = createMockPlatformAdapter({
      clock,
      syncTransport: createMockSyncTransport({ handler: server.handler }),
    });
    const v2 = new VaultService(p2);
    await v2.initialize();
    await v2.applySyncedRecords([acc1, acc2]);

    // While still standalone (not paired yet), Device 2 deletes AWS at a newer timestamp and adds Stripe
    clock.advanceBy(60_000);
    await v2.deleteAccount(acc2.id);
    const acc3 = await v2.addAccount({
      displayName: 'Stripe',
      issuer: 'Stripe',
      accountId: 'billing@example.com',
      secret: 'MFRGGZDFMZTWQ2LK',
    });
    expect(v2.listAccounts().map((a) => a.displayName)).toEqual(['GitHub', 'Stripe']);

    // Now pair Device 2 with Device 1
    const s2 = new SyncService(p2, v2);
    const hostSession = await s1.startHostingPairing();
    const joinSession = await s2.joinPairing(hostSession.pairingUri, 'Mobile');
    const joined = await s1.pollPairingJoin(hostSession);
    expect(joined.status).toBe('joined');
    await s1.approvePairing(hostSession, joined.pk2Raw!);
    const paired = await s2.pollPairingBlob(joinSession);
    expect(paired.status).toBe('completed');

    // Both devices must have the full live superset (GitHub, AWS, Stripe) — AWS was NOT deleted on Host!
    await s1.syncNow();
    expect(
      v2
        .listAccounts()
        .map((a) => a.displayName)
        .sort()
    ).toEqual(['AWS', 'GitHub', 'Stripe']);
    expect(
      v1
        .listAccounts()
        .map((a) => a.displayName)
        .sort()
    ).toEqual(['AWS', 'GitHub', 'Stripe']);

    // Post-pairing deletions MUST still propagate normally across synced devices
    clock.advanceBy(5_000);
    await v2.deleteAccount(acc3.id);
    await s2.markRecordsDirty([acc3.id]);
    await s2.syncNow();
    await s1.syncNow();
    expect(
      v1
        .listAccounts()
        .map((a) => a.displayName)
        .sort()
    ).toEqual(['AWS', 'GitHub']);
    expect(
      v2
        .listAccounts()
        .map((a) => a.displayName)
        .sort()
    ).toEqual(['AWS', 'GitHub']);
  });
});
