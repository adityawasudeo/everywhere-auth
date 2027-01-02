import { timingSafeEqual } from 'node:crypto';
import {
  HEADER_AUTH_KEY,
  HEADER_NONCE,
  HEADER_SIGNATURE,
  HEADER_TIMESTAMP,
  computePairTokenHash,
  utf8ToBytes,
  verifySyncRequestSignature,
} from '@everywhere-auth/core/sync-server';

const NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/;
const MAX_PAIR_TOKEN_LENGTH = 128;

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = utf8ToBytes(a);
  const bufB = utf8ToBytes(b);
  if (bufA.byteLength !== bufB.byteLength) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Tracks recently seen `(vaultId, nonce)` pairs until each signed timestamp's
 * full validity window (`tsMs + clockSkewMs`) has elapsed, preventing replay attacks
 * even for future-skewed client clocks, with bounded memory and O(1) amortized eviction.
 */
export class NonceReplayCache {
  private readonly clockSkewMs: number;
  private readonly maxEntries: number;
  /** Maps `vaultId|nonce` -> `expiresAtMs`. */
  private readonly seen = new Map<string, number>();
  private lastSweepMs = 0;

  constructor(clockSkewMs: number, maxEntries = 100_000) {
    this.clockSkewMs = clockSkewMs;
    this.maxEntries = maxEntries;
  }

  /** Returns `true` if the nonce is fresh and recorded; `false` if replayed. */
  recordIfFresh(vaultId: string, nonce: string, tsMs: number, nowMs: number): boolean {
    if (this.seen.size >= this.maxEntries || nowMs - this.lastSweepMs >= this.clockSkewMs) {
      this.sweepExpired(nowMs);
    }

    const key = `${vaultId}|${nonce}`;
    const existingExpiry = this.seen.get(key);
    if (existingExpiry !== undefined && existingExpiry > nowMs) {
      return false;
    }

    if (existingExpiry !== undefined) {
      this.seen.delete(key);
    } else if (this.seen.size >= this.maxEntries) {
      // Evict oldest entry when saturated with unexpired entries
      const oldest = this.seen.keys().next().value;
      if (oldest !== undefined) {
        this.seen.delete(oldest);
      }
    }

    // Retain until the timestamp could no longer be accepted by the clock-skew check
    const expiresAt = Math.max(nowMs, tsMs) + this.clockSkewMs + 1000;
    this.seen.set(key, expiresAt);
    return true;
  }

  private sweepExpired(nowMs: number): void {
    this.lastSweepMs = nowMs;
    let scanned = 0;
    for (const [k, expiresAt] of this.seen.entries()) {
      if (expiresAt <= nowMs) {
        this.seen.delete(k);
      }
      scanned += 1;
      // Bound worst-case per-request work while still draining expired entries
      if (scanned >= 4096 && this.seen.size < this.maxEntries) {
        break;
      }
    }
  }
}

export async function verifyVaultAuth(params: {
  headers: Headers;
  method: string;
  path: string;
  bodyBytes: Uint8Array;
  vaultId: string;
  storedAuthVerifier: string;
  clockSkewMs: number;
  nowMs: number;
  nonceCache: NonceReplayCache;
}): Promise<boolean> {
  const authKeyHeader = params.headers.get(HEADER_AUTH_KEY) ?? '';
  const timestampHeader = params.headers.get(HEADER_TIMESTAMP) ?? '';
  const nonceHeader = params.headers.get(HEADER_NONCE) ?? '';
  const signatureHeader = params.headers.get(HEADER_SIGNATURE) ?? '';

  if (authKeyHeader.length !== 43 || !timestampHeader || !signatureHeader) {
    return false;
  }
  if (!/^\d{10,16}$/.test(timestampHeader)) {
    return false;
  }
  if (!NONCE_RE.test(nonceHeader)) {
    return false;
  }

  const tsMs = Number(timestampHeader);
  if (!Number.isSafeInteger(tsMs) || Math.abs(params.nowMs - tsMs) > params.clockSkewMs) {
    return false;
  }

  const valid = await verifySyncRequestSignature({
    method: params.method,
    path: params.path,
    bodyBytes: params.bodyBytes,
    authKeyHeader,
    timestampHeader,
    nonceHeader,
    signatureHeader,
    storedAuthVerifier: params.storedAuthVerifier,
  });
  if (!valid) {
    return false;
  }

  return params.nonceCache.recordIfFresh(params.vaultId, nonceHeader, tsMs, params.nowMs);
}

export async function verifyPairToken(
  tokenHeader: string | null,
  storedHash: string | null
): Promise<boolean> {
  if (!tokenHeader || !storedHash || tokenHeader.length > MAX_PAIR_TOKEN_LENGTH) {
    return false;
  }
  const computed = await computePairTokenHash(tokenHeader);
  return timingSafeStringEqual(computed, storedHash);
}

export function verifyRegistrationToken(
  provided: string | undefined,
  expected: string | undefined
): boolean {
  if (!expected) {
    return true;
  }
  if (!provided || provided.length > 256) {
    return false;
  }
  return timingSafeStringEqual(provided, expected);
}
