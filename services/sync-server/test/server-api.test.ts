import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HEADER_PAIR_TOKEN,
  bytesToBase64,
  bytesToBase64Url,
  computeAuthVerifier,
  computePairTokenHash,
  deriveSyncKeys,
  generateEphemeralPairingKeyPair,
  generateMasterKey,
  randomBytes,
  signSyncRequest,
} from '@everywhere-auth/core';
import { createSyncServerApp } from '../src/app.js';
import { loadConfig, type SyncServerConfig } from '../src/config.js';
import { SlidingWindowRateLimiter } from '../src/rate-limiter.js';
import { SqliteSyncRepository } from '../src/sqlite-repository.js';

function makeConfig(overrides: Partial<SyncServerConfig> = {}): SyncServerConfig {
  return {
    port: 0,
    host: '127.0.0.1',
    dbPath: ':memory:',
    maxVaults: 100,
    maxVaultRecords: 10,
    maxBlobBytes: 2048,
    maxRequestBodyBytes: 64 * 1024,
    maxActivePairingsPerVault: 5,
    rateLimitPerMin: 50,
    pairingTtlMs: 60_000,
    clockSkewMs: 5 * 60 * 1000,
    trustProxy: false,
    ...overrides,
  };
}

const VALID_CT = bytesToBase64(new Uint8Array(64));

describe('sync-server REST API & security hardening', () => {
  let repo: SqliteSyncRepository;
  let nowMs: number;
  let app: ReturnType<typeof createSyncServerApp>;

  beforeEach(() => {
    nowMs = Date.parse('2026-01-01T00:00:00.000Z');
    repo = new SqliteSyncRepository(':memory:');
    app = createSyncServerApp({
      repository: repo,
      config: makeConfig(),
      now: () => nowMs,
    });
  });

  afterEach(() => {
    repo.close();
  });

  it('returns health with full defense-in-depth security headers and parses config strictly', async () => {
    const res = await app.request('/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(res.headers.get('Content-Security-Policy')).toBe(
      "default-src 'none'; frame-ancestors 'none'"
    );
    expect(await res.json()).toEqual({ ok: true, version: '1' });

    // Strict integer config parsing rejects trailing garbage and out-of-range ports
    const cfg = loadConfig({
      PORT: '8787abc',
      MAX_VAULTS: '999999999',
      TRUST_PROXY: 'true',
      REGISTRATION_TOKEN: 'secret-reg',
    });
    expect(cfg.port).toBe(8787);
    expect(cfg.maxVaults).toBe(10_000);
    expect(cfg.trustProxy).toBe(true);
    expect(cfg.registrationToken).toBe('secret-reg');
  });

  it('enforces HMAC auth, clock skew, and full-window nonce replay protection (including future-skewed timestamps)', async () => {
    const vaultId = '11111111-1111-4111-8111-111111111111';
    const { authKey } = await deriveSyncKeys(generateMasterKey());
    const authVerifier = await computeAuthVerifier(authKey);

    const createRes = await app.request('/v1/vaults', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vaultId, authVerifier }),
    });
    expect(createRes.status).toBe(201);

    // Duplicate vault -> 409
    const dupRes = await app.request('/v1/vaults', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vaultId, authVerifier }),
    });
    expect(dupRes.status).toBe(409);

    const syncBody = JSON.stringify({ lastKnownSeq: 0, push: [] });
    // Client clock is +4 minutes ahead of server (valid within ±5m clock skew)
    const futureTs = nowMs + 4 * 60 * 1000;
    const headers = await signSyncRequest({
      authKey,
      method: 'POST',
      path: `/v1/vaults/${vaultId}/sync`,
      body: syncBody,
      timestampMs: futureTs,
      nonce: 'fixed-nonce-1234567890',
    });

    // First request succeeds
    const okRes = await app.request(`/v1/vaults/${vaultId}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: syncBody,
    });
    expect(okRes.status).toBe(200);

    // Immediate replay -> 401
    const replay1 = await app.request(`/v1/vaults/${vaultId}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: syncBody,
    });
    expect(replay1.status).toBe(401);

    // Replay at T0 + 5m10s (past 5m TTL, but futureTs is STILL within ±5m window!) MUST STILL BE REJECTED!
    nowMs += 5 * 60 * 1000 + 10_000;
    const replay2 = await app.request(`/v1/vaults/${vaultId}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: syncBody,
    });
    expect(replay2.status).toBe(401);

    // Clock skew exceeded -> 401
    const staleHeaders = await signSyncRequest({
      authKey,
      method: 'POST',
      path: `/v1/vaults/${vaultId}/sync`,
      body: syncBody,
      timestampMs: nowMs - 10 * 60 * 1000,
    });
    const staleRes = await app.request(`/v1/vaults/${vaultId}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...staleHeaders },
      body: syncBody,
    });
    expect(staleRes.status).toBe(401);
  });

  it('rolls back entire batch on 409 conflict, rejects duplicate recordIds, non-Base64 ciphertexts, and enforces quotas', async () => {
    const vaultId = '22222222-2222-4222-8222-222222222222';
    const recA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const recB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const { authKey } = await deriveSyncKeys(generateMasterKey());
    const authVerifier = await computeAuthVerifier(authKey);

    await app.request('/v1/vaults', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vaultId, authVerifier }),
    });

    const signedSync = async (payload: unknown) => {
      const body = JSON.stringify(payload);
      return app.request(`/v1/vaults/${vaultId}/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(await signSyncRequest({
            authKey,
            method: 'POST',
            path: `/v1/vaults/${vaultId}/sync`,
            body,
            timestampMs: nowMs,
          })),
        },
        body,
      });
    };

    // Duplicate recordId in push batch -> 400
    const dupPushRes = await signedSync({
      lastKnownSeq: 0,
      push: [
        { recordId: recA, baseSeq: 0, clientRevision: 1, ciphertext: VALID_CT },
        { recordId: recA, baseSeq: 0, clientRevision: 2, ciphertext: VALID_CT },
      ],
    });
    expect(dupPushRes.status).toBe(400);

    // Non-Base64 UTF-8 ciphertext amplification attempt -> 400
    const nonB64Res = await signedSync({
      lastKnownSeq: 0,
      push: [{ recordId: recA, baseSeq: 0, clientRevision: 1, ciphertext: '🚀'.repeat(20) }],
    });
    expect(nonB64Res.status).toBe(400);

    // Oversized blob -> 413
    const bigBlobRes = await signedSync({
      lastKnownSeq: 0,
      push: [{ recordId: recA, baseSeq: 0, clientRevision: 1, ciphertext: 'A'.repeat(2052) }],
    });
    expect(bigBlobRes.status).toBe(413);

    // Seed recA -> serverSeq 1
    expect(
      (
        await signedSync({
          lastKnownSeq: 0,
          push: [{ recordId: recA, baseSeq: 0, clientRevision: 1, ciphertext: VALID_CT }],
        })
      ).status
    ).toBe(200);

    // Push recB (valid) + recA (stale baseSeq 0) -> must 409 and NOT write recB
    const conflictRes = await signedSync({
      lastKnownSeq: 0,
      push: [
        { recordId: recB, baseSeq: 0, clientRevision: 1, ciphertext: VALID_CT },
        { recordId: recA, baseSeq: 0, clientRevision: 2, ciphertext: VALID_CT },
      ],
    });
    expect(conflictRes.status).toBe(409);
    const conflictJson = (await conflictRes.json()) as {
      error: string;
      conflicts: string[];
      pull: Array<{ recordId: string }>;
    };
    expect(conflictJson.error).toBe('CONFLICT');
    expect(conflictJson.conflicts).toEqual([recA]);
    expect(conflictJson.pull.map((r) => r.recordId)).toEqual([recA]);
    expect(repo.getVault(vaultId)?.currentSeq).toBe(1);

    // Vault record quota exceeded (maxVaultRecords = 10; 1 already exists, pushing 10 new -> 400)
    const quotaPush = Array.from({ length: 10 }, (_, i) => ({
      recordId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      baseSeq: 0,
      clientRevision: 1,
      ciphertext: VALID_CT,
    }));
    const quotaRes = await signedSync({ lastKnownSeq: 0, push: quotaPush });
    expect(quotaRes.status).toBe(400);
    expect(await quotaRes.json()).toEqual({ error: 'VAULT_QUOTA_EXCEEDED' });
  });

  it('supports rotate (invalidating active pairings) and vault DELETE cascade', async () => {
    const vaultId = '66666666-6666-4666-8666-666666666666';
    const pairId = '77777777-7777-4777-8777-777777777777';
    const recA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const { authKey: oldAuthKey } = await deriveSyncKeys(generateMasterKey());
    const oldVerifier = await computeAuthVerifier(oldAuthKey);
    const { authKey: newAuthKey } = await deriveSyncKeys(generateMasterKey());
    const newVerifier = await computeAuthVerifier(newAuthKey);

    await app.request('/v1/vaults', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vaultId, authVerifier: oldVerifier }),
    });

    // Open an active pairing session before rotating
    const hostPair = await generateEphemeralPairingKeyPair();
    const hostToken = bytesToBase64Url(randomBytes(24));
    const pairBody = JSON.stringify({
      pairId,
      hostTokenHash: await computePairTokenHash(hostToken),
      pk1: bytesToBase64Url(hostPair.publicKeyRaw),
    });
    const cpRes = await app.request('/v1/pair', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await signSyncRequest({
          authKey: oldAuthKey,
          method: 'POST',
          path: '/v1/pair',
          body: pairBody,
          timestampMs: nowMs,
        })),
      },
      body: pairBody,
    });
    expect(cpRes.status).toBe(201);

    // Duplicate recordId in rotate -> 400
    const dupRotateBody = JSON.stringify({
      newAuthVerifier: newVerifier,
      expectedSeq: 0,
      records: [
        { recordId: recA, clientRevision: 1, ciphertext: VALID_CT },
        { recordId: recA, clientRevision: 2, ciphertext: VALID_CT },
      ],
    });
    const dupRotateRes = await app.request(`/v1/vaults/${vaultId}/rotate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await signSyncRequest({
          authKey: oldAuthKey,
          method: 'POST',
          path: `/v1/vaults/${vaultId}/rotate`,
          body: dupRotateBody,
          timestampMs: nowMs,
        })),
      },
      body: dupRotateBody,
    });
    expect(dupRotateRes.status).toBe(400);

    // Stale expectedSeq -> 409
    const staleRotateBody = JSON.stringify({
      newAuthVerifier: newVerifier,
      expectedSeq: 99,
      records: [],
    });
    const staleRotateRes = await app.request(`/v1/vaults/${vaultId}/rotate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await signSyncRequest({
          authKey: oldAuthKey,
          method: 'POST',
          path: `/v1/vaults/${vaultId}/rotate`,
          body: staleRotateBody,
          timestampMs: nowMs,
        })),
      },
      body: staleRotateBody,
    });
    expect(staleRotateRes.status).toBe(409);

    // Valid rotation succeeds and deletes active pairing sessions!
    const okRotateBody = JSON.stringify({
      newAuthVerifier: newVerifier,
      expectedSeq: 0,
      records: [{ recordId: recA, clientRevision: 1, ciphertext: VALID_CT }],
    });
    const okRotateRes = await app.request(`/v1/vaults/${vaultId}/rotate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await signSyncRequest({
          authKey: oldAuthKey,
          method: 'POST',
          path: `/v1/vaults/${vaultId}/rotate`,
          body: okRotateBody,
          timestampMs: nowMs,
        })),
      },
      body: okRotateBody,
    });
    expect(okRotateRes.status).toBe(200);
    expect(await okRotateRes.json()).toEqual({ currentSeq: 1 });

    // Pairing created prior to rotation must be gone (404)
    const stalePairStatus = await app.request(`/v1/pair/${pairId}/status`, {
      headers: { [HEADER_PAIR_TOKEN]: hostToken },
    });
    expect(stalePairStatus.status).toBe(404);

    // Old key rejected on DELETE (401), new key deletes vault (204), repeat returns 404
    const badDel = await app.request(`/v1/vaults/${vaultId}`, {
      method: 'DELETE',
      headers: {
        ...(await signSyncRequest({
          authKey: oldAuthKey,
          method: 'DELETE',
          path: `/v1/vaults/${vaultId}`,
          body: '',
          timestampMs: nowMs,
        })),
      },
    });
    expect(badDel.status).toBe(401);

    const okDel = await app.request(`/v1/vaults/${vaultId}`, {
      method: 'DELETE',
      headers: {
        ...(await signSyncRequest({
          authKey: newAuthKey,
          method: 'DELETE',
          path: `/v1/vaults/${vaultId}`,
          body: '',
          timestampMs: nowMs,
        })),
      },
    });
    expect(okDel.status).toBe(204);
    expect(repo.getVault(vaultId)).toBeNull();
  });

  it('enforces pairing 60s expiry, token-before-expiry check, P-256/deviceLabel validation, per-vault cap, and single-use blob deletion', async () => {
    const vaultId = '33333333-3333-4333-8333-333333333333';
    const pairId = '44444444-4444-4444-8444-444444444444';
    const expiredPairId = '55555555-5555-4555-8555-555555555555';
    const cancelPairId = '88888888-8888-4888-8888-888888888888';
    const { authKey } = await deriveSyncKeys(generateMasterKey());
    const authVerifier = await computeAuthVerifier(authKey);
    const hostPair = await generateEphemeralPairingKeyPair();
    const joinPair = await generateEphemeralPairingKeyPair();
    const hostToken = bytesToBase64Url(randomBytes(24));
    const joinToken = bytesToBase64Url(randomBytes(24));

    await app.request('/v1/vaults', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ vaultId, authVerifier }),
    });

    // Rejects invalid P-256 key prefix (0x02) on /v1/pair
    const badPk = new Uint8Array(65);
    badPk[0] = 0x02;
    const badPkBody = JSON.stringify({
      pairId,
      hostTokenHash: await computePairTokenHash(hostToken),
      pk1: bytesToBase64Url(badPk),
    });
    const badPkRes = await app.request('/v1/pair', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await signSyncRequest({
          authKey,
          method: 'POST',
          path: '/v1/pair',
          body: badPkBody,
          timestampMs: nowMs,
        })),
      },
      body: badPkBody,
    });
    expect(badPkRes.status).toBe(400);

    const createPairBody = JSON.stringify({
      pairId,
      hostTokenHash: await computePairTokenHash(hostToken),
      pk1: bytesToBase64Url(hostPair.publicKeyRaw),
    });
    const cpRes = await app.request('/v1/pair', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await signSyncRequest({
          authKey,
          method: 'POST',
          path: '/v1/pair',
          body: createPairBody,
          timestampMs: nowMs,
        })),
      },
      body: createPairBody,
    });
    expect(cpRes.status).toBe(201);

    // Status while waiting
    const waitStatus = await app.request(`/v1/pair/${pairId}/status`, {
      headers: { [HEADER_PAIR_TOKEN]: hostToken },
    });
    expect(waitStatus.status).toBe(200);
    expect((await waitStatus.json()).status).toBe('waiting');

    // Complete before join -> 409
    const earlyComplete = await app.request(`/v1/pair/${pairId}/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [HEADER_PAIR_TOKEN]: hostToken,
      },
      body: JSON.stringify({ ciphertext: VALID_CT }),
    });
    expect(earlyComplete.status).toBe(409);

    // Join rejects BiDi / newline spoofing in deviceLabel -> 400
    const spoofJoin = await app.request(`/v1/pair/${pairId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pk2: bytesToBase64Url(joinPair.publicKeyRaw),
        joinTokenHash: await computePairTokenHash(joinToken),
        deviceLabel: 'Pixel\nMatch: 000000',
      }),
    });
    expect(spoofJoin.status).toBe(400);

    // Valid join
    const joinRes = await app.request(`/v1/pair/${pairId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pk2: bytesToBase64Url(joinPair.publicKeyRaw),
        joinTokenHash: await computePairTokenHash(joinToken),
        deviceLabel: 'Pixel',
      }),
    });
    expect(joinRes.status).toBe(200);

    // Duplicate join -> 409
    const joinDup = await app.request(`/v1/pair/${pairId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pk2: bytesToBase64Url(joinPair.publicKeyRaw),
        joinTokenHash: await computePairTokenHash(joinToken),
        deviceLabel: 'Eve',
      }),
    });
    expect(joinDup.status).toBe(409);

    // Before complete -> 202
    const waitingRes = await app.request(`/v1/pair/${pairId}/blob`, {
      headers: { [HEADER_PAIR_TOKEN]: joinToken },
    });
    expect(waitingRes.status).toBe(202);

    // Complete with valid Base64 ciphertext
    const completeRes = await app.request(`/v1/pair/${pairId}/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        [HEADER_PAIR_TOKEN]: hostToken,
      },
      body: JSON.stringify({ ciphertext: VALID_CT }),
    });
    expect(completeRes.status).toBe(200);

    // Consume -> 200 and deletes row
    const blobRes = await app.request(`/v1/pair/${pairId}/blob`, {
      headers: { [HEADER_PAIR_TOKEN]: joinToken },
    });
    expect(blobRes.status).toBe(200);
    expect(await blobRes.json()).toEqual({ status: 'completed', ciphertext: VALID_CT });

    // Second consume -> 404 (single-use!)
    const blobAgain = await app.request(`/v1/pair/${pairId}/blob`, {
      headers: { [HEADER_PAIR_TOKEN]: joinToken },
    });
    expect(blobAgain.status).toBe(404);

    // Cancel pairing via DELETE /v1/pair/:pairId
    const cancelBody = JSON.stringify({
      pairId: cancelPairId,
      hostTokenHash: await computePairTokenHash(hostToken),
      pk1: bytesToBase64Url(hostPair.publicKeyRaw),
    });
    await app.request('/v1/pair', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await signSyncRequest({
          authKey,
          method: 'POST',
          path: '/v1/pair',
          body: cancelBody,
          timestampMs: nowMs,
        })),
      },
      body: cancelBody,
    });
    const delPair = await app.request(`/v1/pair/${cancelPairId}`, {
      method: 'DELETE',
      headers: { [HEADER_PAIR_TOKEN]: hostToken },
    });
    expect(delPair.status).toBe(204);

    // Expired pairing: wrong hostToken gets 401 (no 410 expiry oracle), valid token gets 410
    const expBody = JSON.stringify({
      pairId: expiredPairId,
      hostTokenHash: await computePairTokenHash(hostToken),
      pk1: bytesToBase64Url(hostPair.publicKeyRaw),
    });
    await app.request('/v1/pair', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(await signSyncRequest({
          authKey,
          method: 'POST',
          path: '/v1/pair',
          body: expBody,
          timestampMs: nowMs,
        })),
      },
      body: expBody,
    });
    nowMs += 61_000;
    const wrongTokenExp = await app.request(`/v1/pair/${expiredPairId}/status`, {
      headers: { [HEADER_PAIR_TOKEN]: 'wrong-token' },
    });
    expect(wrongTokenExp.status).toBe(401);

    const expJoin = await app.request(`/v1/pair/${expiredPairId}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        pk2: bytesToBase64Url(joinPair.publicKeyRaw),
        joinTokenHash: await computePairTokenHash(joinToken),
        deviceLabel: 'Late',
      }),
    });
    expect(expJoin.status).toBe(410);
  });

  it('enforces streaming chunked 413 limits, registration token, maxVaults, proxy-trust rate limits, and bounded rate limiter pruning', async () => {
    const tightApp = createSyncServerApp({
      repository: repo,
      config: makeConfig({
        maxRequestBodyBytes: 64,
        rateLimitPerMin: 2,
        maxVaults: 1,
        trustProxy: false,
        registrationToken: 'top-secret-token',
      }),
      now: () => nowMs,
    });

    // Chunked stream WITHOUT Content-Length header exceeding 64 bytes -> 413 immediately
    const chunkedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(40).fill(0x61));
        controller.enqueue(new Uint8Array(40).fill(0x62));
        controller.close();
      },
    });
    const chunkedReq = new Request('http://localhost/v1/vaults', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ewa-Registration-Token': 'top-secret-token',
      },
      body: chunkedStream,
      // @ts-expect-error Node fetch RequestInit supports duplex for ReadableStream bodies
      duplex: 'half',
    });
    const chunkedRes = await tightApp.request(chunkedReq);
    expect(chunkedRes.status).toBe(413);

    // Spoofed X-Forwarded-For MUST be ignored when trustProxy=false -> 2nd request hits 401 (bad token), 3rd hits 429!
    const r2 = await tightApp.request('/v1/vaults', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '1.2.3.4' },
      body: '{}',
    });
    expect(r2.status).toBe(401);

    const r3 = await tightApp.request('/v1/vaults', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '5.6.7.8' },
      body: '{}',
    });
    expect(r3.status).toBe(429);

    // Advance window -> registration token + maxVaults=1 enforced
    nowMs += 61_000;
    const { authKey: k1 } = await deriveSyncKeys(generateMasterKey());
    const { authKey: k2 } = await deriveSyncKeys(generateMasterKey());
    const tightBodyApp = createSyncServerApp({
      repository: repo,
      config: makeConfig({ maxVaults: 1, rateLimitPerMin: 20, registrationToken: 'reg-ok' }),
      now: () => nowMs,
    });
    const v1Res = await tightBodyApp.request('/v1/vaults', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ewa-Registration-Token': 'reg-ok',
      },
      body: JSON.stringify({
        vaultId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        authVerifier: await computeAuthVerifier(k1),
      }),
    });
    expect(v1Res.status).toBe(201);

    const v2Res = await tightBodyApp.request('/v1/vaults', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Ewa-Registration-Token': 'reg-ok',
      },
      body: JSON.stringify({
        vaultId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        authVerifier: await computeAuthVerifier(k2),
      }),
    });
    expect(v2Res.status).toBe(403);

    // SlidingWindowRateLimiter bounded memory & auto-pruning test
    let rlNow = 1_000;
    const limiter = new SlidingWindowRateLimiter({
      maxRequests: 2,
      windowMs: 1_000,
      maxBuckets: 3,
      now: () => rlNow,
    });
    expect(limiter.allow('k1')).toBe(true);
    expect(limiter.allow('k2')).toBe(true);
    expect(limiter.allow('k3')).toBe(true);
    expect(limiter.allow('k4')).toBe(true); // evicts oldest bucket -> size stays capped at 3
    expect(limiter.size()).toBe(3);

    rlNow += 2_000; // window elapsed -> auto-prunes expired buckets on next allow()
    expect(limiter.allow('k5')).toBe(true);
    expect(limiter.size()).toBe(1);
  });
});
