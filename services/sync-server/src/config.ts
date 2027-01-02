import { SYNC_CLOCK_SKEW_MS, SYNC_PAIRING_TTL_MS } from '@everywhere-auth/core/sync-server';

export interface SyncServerConfig {
  port: number;
  host: string;
  dbPath: string;
  maxVaults: number;
  maxVaultRecords: number;
  maxBlobBytes: number;
  maxRequestBodyBytes: number;
  maxActivePairingsPerVault: number;
  rateLimitPerMin: number;
  pairingTtlMs: number;
  clockSkewMs: number;
  trustProxy: boolean;
  registrationToken?: string;
}

const STRICT_UINT_RE = /^\d+$/;

function parseStrictInt(
  raw: string | undefined,
  fallback: number,
  min = 1,
  max = Number.MAX_SAFE_INTEGER
): number {
  if (!raw) {
    return fallback;
  }
  const trimmed = raw.trim();
  if (!STRICT_UINT_RE.test(trimmed)) {
    return fallback;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (!raw) {
    return fallback;
  }
  const lower = raw.trim().toLowerCase();
  if (lower === 'true' || lower === '1') return true;
  if (lower === 'false' || lower === '0') return false;
  return fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): SyncServerConfig {
  const registrationToken = env.REGISTRATION_TOKEN?.trim() || undefined;
  return {
    port: parseStrictInt(env.PORT, 8787, 1, 65535),
    host: env.HOST?.trim() || '0.0.0.0',
    dbPath: env.DB_PATH?.trim() || './data/sync.db',
    maxVaults: parseStrictInt(env.MAX_VAULTS, 10_000, 1, 1_000_000),
    maxVaultRecords: parseStrictInt(env.MAX_VAULT_RECORDS, 10_000, 1, 100_000),
    maxBlobBytes: parseStrictInt(env.MAX_BLOB_BYTES, 16_384, 512, 262_144),
    maxRequestBodyBytes: parseStrictInt(
      env.MAX_REQUEST_BODY_BYTES,
      2 * 1024 * 1024,
      1024,
      16 * 1024 * 1024
    ),
    maxActivePairingsPerVault: parseStrictInt(env.MAX_ACTIVE_PAIRINGS_PER_VAULT, 5, 1, 100),
    rateLimitPerMin: parseStrictInt(env.RATE_LIMIT_PER_MIN, 120, 1, 100_000),
    pairingTtlMs: parseStrictInt(env.PAIRING_TTL_MS, SYNC_PAIRING_TTL_MS, 5_000, 300_000),
    clockSkewMs: parseStrictInt(env.CLOCK_SKEW_MS, SYNC_CLOCK_SKEW_MS, 10_000, 3_600_000),
    trustProxy: parseBoolean(env.TRUST_PROXY, false),
    ...(registrationToken !== undefined ? { registrationToken } : {}),
  };
}
