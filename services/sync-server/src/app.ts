import { getConnInfo } from '@hono/node-server/conninfo';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import {
  HEADER_AUTH_KEY,
  HEADER_NONCE,
  HEADER_PAIR_TOKEN,
  HEADER_SIGNATURE,
  HEADER_TIMESTAMP,
  STRICT_BASE64_RE,
  SYNC_MASTER_KEY_BYTES,
  SYNC_MAX_PUSH_BATCH,
  base64UrlToBytes,
  bytesToBase64Url,
  isValidDeviceLabel,
  isValidP256PublicKeyBytes,
  sha256Bytes,
  zeroize,
} from '@everywhere-auth/core/sync-server';
import {
  NonceReplayCache,
  verifyPairToken,
  verifyRegistrationToken,
  verifyVaultAuth,
} from './auth.js';
import type { SyncServerConfig } from './config.js';
import { SlidingWindowRateLimiter } from './rate-limiter.js';
import type { SyncRepository } from './repository.js';

const HEADER_REGISTRATION_TOKEN = 'X-Ewa-Registration-Token';
const UuidSchema = z.string().uuid();

const Base64Url32Schema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/, 'Expected 32-byte base64url')
  .refine((val) => {
    try {
      const bytes = base64UrlToBytes(val);
      const ok = bytes.byteLength === SYNC_MASTER_KEY_BYTES;
      zeroize(bytes);
      return ok;
    } catch {
      return false;
    }
  }, 'Non-canonical 32-byte base64url');

const P256PublicKeySchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{87}$/, 'Expected 65-byte base64url')
  .refine((val) => {
    try {
      const bytes = base64UrlToBytes(val);
      return isValidP256PublicKeyBytes(bytes);
    } catch {
      return false;
    }
  }, 'Expected uncompressed P-256 public key');

const StrictCiphertextSchema = z
  .string()
  .min(4)
  .refine((val) => val.length % 4 === 0 && STRICT_BASE64_RE.test(val), 'Expected valid Base64');

const DeviceLabelSchema = z
  .string()
  .trim()
  .refine(isValidDeviceLabel, 'Invalid deviceLabel (1-40 printable chars, no control/BiDi chars)');

function hasUniqueRecordIds(items: ReadonlyArray<{ recordId: string }>): boolean {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.recordId)) {
      return false;
    }
    seen.add(item.recordId);
  }
  return true;
}

const CreateVaultBodySchema = z
  .object({
    vaultId: UuidSchema,
    authVerifier: Base64Url32Schema,
  })
  .strict();

const SyncPushItemSchema = z
  .object({
    recordId: UuidSchema,
    baseSeq: z.number().int().safe().nonnegative(),
    clientRevision: z.number().int().safe().min(1),
    ciphertext: StrictCiphertextSchema,
  })
  .strict();

const SyncBodySchema = z
  .object({
    lastKnownSeq: z.number().int().safe().nonnegative(),
    push: z
      .array(SyncPushItemSchema)
      .max(SYNC_MAX_PUSH_BATCH)
      .refine(hasUniqueRecordIds, 'Duplicate recordId in push batch'),
  })
  .strict();

const RotateItemSchema = z
  .object({
    recordId: UuidSchema,
    clientRevision: z.number().int().safe().min(1),
    ciphertext: StrictCiphertextSchema,
  })
  .strict();

const RotateBodySchema = z
  .object({
    newAuthVerifier: Base64Url32Schema,
    expectedSeq: z.number().int().safe().nonnegative(),
    records: z
      .array(RotateItemSchema)
      .refine(hasUniqueRecordIds, 'Duplicate recordId in rotate payload'),
  })
  .strict();

const CreatePairingBodySchema = z
  .object({
    pairId: UuidSchema,
    hostTokenHash: Base64Url32Schema,
    pk1: P256PublicKeySchema,
  })
  .strict();

const JoinPairingBodySchema = z
  .object({
    pk2: P256PublicKeySchema,
    joinTokenHash: Base64Url32Schema,
    deviceLabel: DeviceLabelSchema,
  })
  .strict();

const CompletePairingBodySchema = z
  .object({
    ciphertext: StrictCiphertextSchema,
  })
  .strict();

export interface CreateSyncServerAppOptions {
  repository: SyncRepository;
  config: SyncServerConfig;
  now?: () => number;
}

function applySecurityHeaders(c: Context): void {
  c.header('Cache-Control', 'no-store');
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
}

function getSocketRemoteIp(c: Context): string | null {
  try {
    const info = getConnInfo(c);
    return info.remote.address ?? null;
  } catch {
    return null;
  }
}

function getClientIp(c: Context, trustProxy: boolean): string {
  if (trustProxy) {
    const realIp = c.req.header('x-real-ip')?.trim();
    if (realIp) {
      return realIp;
    }
    const forwarded = c.req.header('x-forwarded-for');
    if (forwarded) {
      const parts = forwarded
        .split(',')
        .map((p) => p.trim())
        .filter(Boolean);
      const rightmost = parts[parts.length - 1];
      if (rightmost) {
        return rightmost;
      }
    }
  }
  return getSocketRemoteIp(c) ?? 'direct';
}

function hasVaultAuthHeaders(headers: Headers): boolean {
  return (
    (headers.get(HEADER_AUTH_KEY)?.length ?? 0) === 43 &&
    Boolean(headers.get(HEADER_TIMESTAMP)) &&
    Boolean(headers.get(HEADER_NONCE)) &&
    Boolean(headers.get(HEADER_SIGNATURE))
  );
}

/**
 * Stream the request body with an immediate byte ceiling so chunked requests
 * without `Content-Length` cannot exhaust server memory before being rejected.
 */
async function readBoundedBody(
  c: Context,
  maxBytes: number
): Promise<{ ok: true; bytes: Uint8Array; text: string } | { ok: false; response: Response }> {
  const contentLengthHeader = c.req.header('content-length');
  if (contentLengthHeader) {
    const trimmed = contentLengthHeader.trim();
    if (!/^\d+$/.test(trimmed)) {
      return { ok: false, response: c.json({ error: 'INVALID_CONTENT_LENGTH' }, 400) };
    }
    const contentLength = Number(trimmed);
    if (!Number.isSafeInteger(contentLength) || contentLength > maxBytes) {
      return {
        ok: false,
        response: c.json({ error: 'PAYLOAD_TOO_LARGE' }, 413),
      };
    }
  }

  const stream = c.req.raw.body;
  let bytes: Uint8Array;
  if (!stream) {
    bytes = new Uint8Array(0);
  } else {
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => undefined);
            return {
              ok: false,
              response: c.json({ error: 'PAYLOAD_TOO_LARGE' }, 413),
            };
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }

    bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
  }

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return { ok: false, response: c.json({ error: 'INVALID_UTF8' }, 400) };
  }

  return { ok: true, bytes, text };
}

/**
 * Create the Hono zero-knowledge sync server app.
 * NEVER logs request bodies, secrets, or ciphertexts.
 */
export function createSyncServerApp(options: CreateSyncServerAppOptions): Hono {
  const { repository, config } = options;
  const now = options.now ?? (() => Date.now());

  const rateLimiter = new SlidingWindowRateLimiter({
    maxRequests: config.rateLimitPerMin,
    windowMs: 60_000,
    now,
  });
  const nonceCache = new NonceReplayCache(config.clockSkewMs);

  const app = new Hono();

  // Security headers on every response
  app.use('*', async (c, next) => {
    await next();
    applySecurityHeaders(c);
  });

  // Never leak stack traces, SQLite internals, or secrets on unexpected failures
  app.onError((_err, c) => {
    applySecurityHeaders(c);
    return c.json({ error: 'INTERNAL_ERROR' }, 500);
  });

  // Health check
  app.get('/health', (c) => {
    return c.json({ ok: true, version: '1' }, 200);
  });

  // Create remote vault
  app.post('/v1/vaults', async (c) => {
    if (!rateLimiter.allow(`ip:${getClientIp(c, config.trustProxy)}`)) {
      return c.json({ error: 'RATE_LIMITED' }, 429);
    }

    if (
      !verifyRegistrationToken(c.req.header(HEADER_REGISTRATION_TOKEN), config.registrationToken)
    ) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }

    const bodyRes = await readBoundedBody(c, config.maxRequestBodyBytes);
    if (!bodyRes.ok) {
      return bodyRes.response;
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(bodyRes.text);
    } catch {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }

    const parsed = CreateVaultBodySchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_BODY' }, 400);
    }

    const created = await repository.createVault(
      parsed.data.vaultId,
      parsed.data.authVerifier,
      config.maxVaults,
      now()
    );
    if (created === 'exists') {
      return c.json({ error: 'VAULT_EXISTS' }, 409);
    }
    if (created === 'quota_exceeded') {
      return c.json({ error: 'VAULT_LIMIT_REACHED' }, 403);
    }
    return c.json({ vaultId: parsed.data.vaultId, currentSeq: 0 }, 201);
  });

  // Incremental delta sync (push + pull with optimistic concurrency 409 rollback)
  app.post('/v1/vaults/:vaultId/sync', async (c) => {
    const vaultId = c.req.param('vaultId');
    if (!UuidSchema.safeParse(vaultId).success) {
      return c.json({ error: 'INVALID_VAULT_ID' }, 400);
    }
    if (!rateLimiter.allow(`ip:${getClientIp(c, config.trustProxy)}`)) {
      return c.json({ error: 'RATE_LIMITED' }, 429);
    }
    if (!hasVaultAuthHeaders(c.req.raw.headers)) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }

    const vault = await repository.getVault(vaultId);
    if (!vault) {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }

    const bodyRes = await readBoundedBody(c, config.maxRequestBodyBytes);
    if (!bodyRes.ok) {
      return bodyRes.response;
    }

    const nowMs = now();
    const authed = await verifyVaultAuth({
      headers: c.req.raw.headers,
      method: 'POST',
      path: `/v1/vaults/${vaultId}/sync`,
      bodyBytes: bodyRes.bytes,
      vaultId,
      storedAuthVerifier: vault.authVerifier,
      clockSkewMs: config.clockSkewMs,
      nowMs,
      nonceCache,
    });
    if (!authed) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }

    // Apply per-vault rate limit ONLY after authentication succeeds to prevent unauthenticated lockout DoS
    if (!rateLimiter.allow(`vault:${vaultId}`)) {
      return c.json({ error: 'RATE_LIMITED' }, 429);
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(bodyRes.text);
    } catch {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }

    const parsed = SyncBodySchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_BODY' }, 400);
    }

    for (const item of parsed.data.push) {
      if (item.ciphertext.length > config.maxBlobBytes) {
        return c.json({ error: 'BLOB_TOO_LARGE' }, 413);
      }
    }

    const result = await repository.syncBatch({
      vaultId,
      lastKnownSeq: parsed.data.lastKnownSeq,
      push: parsed.data.push,
      maxVaultRecords: config.maxVaultRecords,
      nowMs,
    });

    if (!result.ok) {
      if (result.reason === 'not_found') {
        return c.json({ error: 'NOT_FOUND' }, 404);
      }
      if (result.reason === 'quota_exceeded') {
        return c.json({ error: 'VAULT_QUOTA_EXCEEDED' }, 400);
      }
      return c.json(
        {
          error: 'CONFLICT',
          currentSeq: result.currentSeq,
          conflicts: result.conflicts,
          pull: result.pull,
        },
        409
      );
    }

    return c.json(
      {
        currentSeq: result.currentSeq,
        accepted: result.accepted,
        pull: result.pull,
      },
      200
    );
  });

  // Rotate vault MasterKey atomically
  app.post('/v1/vaults/:vaultId/rotate', async (c) => {
    const vaultId = c.req.param('vaultId');
    if (!UuidSchema.safeParse(vaultId).success) {
      return c.json({ error: 'INVALID_VAULT_ID' }, 400);
    }
    if (!rateLimiter.allow(`ip:${getClientIp(c, config.trustProxy)}`)) {
      return c.json({ error: 'RATE_LIMITED' }, 429);
    }
    if (!hasVaultAuthHeaders(c.req.raw.headers)) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }

    const vault = await repository.getVault(vaultId);
    if (!vault) {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }

    const bodyRes = await readBoundedBody(c, config.maxRequestBodyBytes);
    if (!bodyRes.ok) {
      return bodyRes.response;
    }

    const nowMs = now();
    const authed = await verifyVaultAuth({
      headers: c.req.raw.headers,
      method: 'POST',
      path: `/v1/vaults/${vaultId}/rotate`,
      bodyBytes: bodyRes.bytes,
      vaultId,
      storedAuthVerifier: vault.authVerifier,
      clockSkewMs: config.clockSkewMs,
      nowMs,
      nonceCache,
    });
    if (!authed) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }

    if (!rateLimiter.allow(`vault:${vaultId}`)) {
      return c.json({ error: 'RATE_LIMITED' }, 429);
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(bodyRes.text);
    } catch {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }

    const parsed = RotateBodySchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_BODY' }, 400);
    }
    if (parsed.data.records.length > config.maxVaultRecords) {
      return c.json({ error: 'VAULT_QUOTA_EXCEEDED' }, 400);
    }
    for (const item of parsed.data.records) {
      if (item.ciphertext.length > config.maxBlobBytes) {
        return c.json({ error: 'BLOB_TOO_LARGE' }, 413);
      }
    }

    const result = await repository.rotateVault({
      vaultId,
      newAuthVerifier: parsed.data.newAuthVerifier,
      expectedSeq: parsed.data.expectedSeq,
      records: parsed.data.records,
      nowMs,
    });
    if (!result.ok) {
      return result.reason === 'conflict'
        ? c.json({ error: 'CONFLICT' }, 409)
        : c.json({ error: 'NOT_FOUND' }, 404);
    }

    return c.json({ currentSeq: result.currentSeq }, 200);
  });

  // Delete vault + records + active pairing slots
  app.delete('/v1/vaults/:vaultId', async (c) => {
    const vaultId = c.req.param('vaultId');
    if (!UuidSchema.safeParse(vaultId).success) {
      return c.json({ error: 'INVALID_VAULT_ID' }, 400);
    }
    if (!rateLimiter.allow(`ip:${getClientIp(c, config.trustProxy)}`)) {
      return c.json({ error: 'RATE_LIMITED' }, 429);
    }
    if (!hasVaultAuthHeaders(c.req.raw.headers)) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }

    const vault = await repository.getVault(vaultId);
    if (!vault) {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }

    const nowMs = now();
    const authed = await verifyVaultAuth({
      headers: c.req.raw.headers,
      method: 'DELETE',
      path: `/v1/vaults/${vaultId}`,
      bodyBytes: new Uint8Array(0),
      vaultId,
      storedAuthVerifier: vault.authVerifier,
      clockSkewMs: config.clockSkewMs,
      nowMs,
      nonceCache,
    });
    if (!authed) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }

    if (!rateLimiter.allow(`vault:${vaultId}`)) {
      return c.json({ error: 'RATE_LIMITED' }, 429);
    }

    await repository.deleteVault(vaultId);
    return c.body(null, 204);
  });

  // --- Ephemeral ECDH P-256 Pairing Endpoints ---

  // Create pairing slot (authenticated by vault authKey; server looks up vaultId by indexed unique authVerifier)
  app.post('/v1/pair', async (c) => {
    if (!rateLimiter.allow(`ip:${getClientIp(c, config.trustProxy)}`)) {
      return c.json({ error: 'RATE_LIMITED' }, 429);
    }
    if (!hasVaultAuthHeaders(c.req.raw.headers)) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }

    const bodyRes = await readBoundedBody(c, config.maxRequestBodyBytes);
    if (!bodyRes.ok) {
      return bodyRes.response;
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(bodyRes.text);
    } catch {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }

    const parsed = CreatePairingBodySchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_BODY' }, 400);
    }

    const authKeyHeader = c.req.header(HEADER_AUTH_KEY) ?? '';
    let authKeyBytes: Uint8Array;
    try {
      authKeyBytes = base64UrlToBytes(authKeyHeader);
    } catch {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }
    if (authKeyBytes.byteLength !== SYNC_MASTER_KEY_BYTES) {
      zeroize(authKeyBytes);
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }

    let verifierB64: string;
    let verifierDigest: Uint8Array | null = null;
    try {
      verifierDigest = await sha256Bytes(authKeyBytes);
      verifierB64 = bytesToBase64Url(verifierDigest);
    } finally {
      zeroize(authKeyBytes);
      if (verifierDigest) zeroize(verifierDigest);
    }

    const matchedVault = await repository.getVaultByAuthVerifier(verifierB64);
    if (!matchedVault) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }
    const vaultId = matchedVault.vaultId;

    const nowMs = now();
    const authed = await verifyVaultAuth({
      headers: c.req.raw.headers,
      method: 'POST',
      path: '/v1/pair',
      bodyBytes: bodyRes.bytes,
      vaultId,
      storedAuthVerifier: matchedVault.authVerifier,
      clockSkewMs: config.clockSkewMs,
      nowMs,
      nonceCache,
    });
    if (!authed) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }

    if (!rateLimiter.allow(`vault:${vaultId}`)) {
      return c.json({ error: 'RATE_LIMITED' }, 429);
    }

    const expiresAt = nowMs + config.pairingTtlMs;
    const created = await repository.createPairingSession({
      pairId: parsed.data.pairId,
      vaultId,
      hostTokenHash: parsed.data.hostTokenHash,
      pk1: parsed.data.pk1,
      expiresAt,
      maxActivePerVault: config.maxActivePairingsPerVault,
      nowMs,
    });
    if (created === 'exists') {
      return c.json({ error: 'PAIRING_EXISTS' }, 409);
    }
    if (created === 'quota_exceeded') {
      return c.json({ error: 'PAIRING_LIMIT_EXCEEDED' }, 429);
    }

    return c.json(
      {
        pairId: parsed.data.pairId,
        expiresAt: new Date(expiresAt).toISOString(),
      },
      201
    );
  });

  // Join pairing slot (unauthenticated, rate-limited, write-once)
  app.post('/v1/pair/:pairId/join', async (c) => {
    const pairId = c.req.param('pairId');
    if (!UuidSchema.safeParse(pairId).success) {
      return c.json({ error: 'INVALID_PAIR_ID' }, 400);
    }
    if (!rateLimiter.allow(`ip:${getClientIp(c, config.trustProxy)}`)) {
      return c.json({ error: 'RATE_LIMITED' }, 429);
    }

    const bodyRes = await readBoundedBody(c, config.maxRequestBodyBytes);
    if (!bodyRes.ok) {
      return bodyRes.response;
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(bodyRes.text);
    } catch {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }

    const parsed = JoinPairingBodySchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_BODY' }, 400);
    }

    const result = await repository.joinPairingSession({
      pairId,
      pk2: parsed.data.pk2,
      joinTokenHash: parsed.data.joinTokenHash,
      deviceLabel: parsed.data.deviceLabel,
      nowMs: now(),
    });
    if (result.status === 'not_found') {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }
    if (result.status === 'expired') {
      return c.json({ error: 'EXPIRED' }, 410);
    }
    if (result.status === 'conflict') {
      return c.json({ error: 'ALREADY_JOINED' }, 409);
    }

    return c.json(
      {
        status: 'joined',
        expiresAt: new Date(result.expiresAt).toISOString(),
      },
      200
    );
  });

  // Poll pairing status (hostToken)
  app.get('/v1/pair/:pairId/status', async (c) => {
    const pairId = c.req.param('pairId');
    if (!UuidSchema.safeParse(pairId).success) {
      return c.json({ error: 'INVALID_PAIR_ID' }, 400);
    }
    if (!rateLimiter.allow(`ip:${getClientIp(c, config.trustProxy)}`)) {
      return c.json({ error: 'RATE_LIMITED' }, 429);
    }
    const pairToken = c.req.header(HEADER_PAIR_TOKEN) ?? null;
    if (!pairToken) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }

    const session = await repository.getPairingSession(pairId);
    if (!session) {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }
    // Verify hostToken BEFORE revealing expiry or deleting expired rows
    const tokenOk = await verifyPairToken(pairToken, session.hostTokenHash);
    if (!tokenOk) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }
    if (session.expiresAt <= now()) {
      await repository.deletePairingSession(pairId);
      return c.json({ error: 'EXPIRED' }, 410);
    }

    return c.json(
      {
        status: session.status,
        ...(session.status === 'joined' && session.pk2
          ? { pk2: session.pk2, deviceLabel: session.deviceLabel ?? undefined }
          : {}),
        expiresAt: new Date(session.expiresAt).toISOString(),
      },
      200
    );
  });

  // Complete pairing with ECDH-encrypted { vaultId, masterKey } blob (hostToken)
  app.post('/v1/pair/:pairId/complete', async (c) => {
    const pairId = c.req.param('pairId');
    if (!UuidSchema.safeParse(pairId).success) {
      return c.json({ error: 'INVALID_PAIR_ID' }, 400);
    }
    if (!rateLimiter.allow(`ip:${getClientIp(c, config.trustProxy)}`)) {
      return c.json({ error: 'RATE_LIMITED' }, 429);
    }
    const pairToken = c.req.header(HEADER_PAIR_TOKEN) ?? null;
    if (!pairToken) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }

    const session = await repository.getPairingSession(pairId);
    if (!session) {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }
    const tokenOk = await verifyPairToken(pairToken, session.hostTokenHash);
    if (!tokenOk) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }
    if (session.expiresAt <= now()) {
      await repository.deletePairingSession(pairId);
      return c.json({ error: 'EXPIRED' }, 410);
    }

    const bodyRes = await readBoundedBody(c, config.maxRequestBodyBytes);
    if (!bodyRes.ok) {
      return bodyRes.response;
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(bodyRes.text);
    } catch {
      return c.json({ error: 'INVALID_JSON' }, 400);
    }

    const parsed = CompletePairingBodySchema.safeParse(rawJson);
    if (!parsed.success) {
      return c.json({ error: 'INVALID_BODY' }, 400);
    }
    if (parsed.data.ciphertext.length > config.maxBlobBytes) {
      return c.json({ error: 'BLOB_TOO_LARGE' }, 413);
    }

    const result = await repository.completePairingSession({
      pairId,
      ciphertext: parsed.data.ciphertext,
      nowMs: now(),
    });
    if (result === 'not_found') {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }
    if (result === 'expired') {
      return c.json({ error: 'EXPIRED' }, 410);
    }
    if (result === 'conflict') {
      return c.json({ error: 'NOT_JOINED' }, 409);
    }
    return c.json({ status: 'completed' }, 200);
  });

  // Consume pairing blob (joinToken) — single-use, deletes row on 200!
  app.get('/v1/pair/:pairId/blob', async (c) => {
    const pairId = c.req.param('pairId');
    if (!UuidSchema.safeParse(pairId).success) {
      return c.json({ error: 'INVALID_PAIR_ID' }, 400);
    }
    if (!rateLimiter.allow(`ip:${getClientIp(c, config.trustProxy)}`)) {
      return c.json({ error: 'RATE_LIMITED' }, 429);
    }
    const pairToken = c.req.header(HEADER_PAIR_TOKEN) ?? null;
    if (!pairToken) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }

    const session = await repository.getPairingSession(pairId);
    if (!session) {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }
    const tokenOk = await verifyPairToken(pairToken, session.joinTokenHash);
    if (!tokenOk) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }
    if (session.expiresAt <= now()) {
      await repository.deletePairingSession(pairId);
      return c.json({ error: 'EXPIRED' }, 410);
    }

    const result = await repository.consumePairingBlob({ pairId, nowMs: now() });
    if (result.status === 'not_found') {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }
    if (result.status === 'expired') {
      return c.json({ error: 'EXPIRED' }, 410);
    }
    if (result.status === 'waiting_approval') {
      return c.json({ status: 'waiting_approval' }, 202);
    }
    return c.json({ status: 'completed', ciphertext: result.ciphertext }, 200);
  });

  // Reject / cancel pairing slot (hostToken)
  app.delete('/v1/pair/:pairId', async (c) => {
    const pairId = c.req.param('pairId');
    if (!UuidSchema.safeParse(pairId).success) {
      return c.json({ error: 'INVALID_PAIR_ID' }, 400);
    }
    if (!rateLimiter.allow(`ip:${getClientIp(c, config.trustProxy)}`)) {
      return c.json({ error: 'RATE_LIMITED' }, 429);
    }
    const pairToken = c.req.header(HEADER_PAIR_TOKEN) ?? null;
    if (!pairToken) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }

    const session = await repository.getPairingSession(pairId);
    if (!session) {
      return c.json({ error: 'NOT_FOUND' }, 404);
    }
    const tokenOk = await verifyPairToken(pairToken, session.hostTokenHash);
    if (!tokenOk) {
      return c.json({ error: 'UNAUTHORIZED' }, 401);
    }
    await repository.deletePairingSession(pairId);
    return c.body(null, 204);
  });

  return app;
}
