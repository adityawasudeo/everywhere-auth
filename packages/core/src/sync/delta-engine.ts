import { canonicalJson } from '../crypto/encoding.js';
import type { AccountRecord } from '../vault/schema.js';

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareIsoTimestamps(a: string, b: string): number {
  const pa = Date.parse(a);
  const pb = Date.parse(b);
  if (!Number.isNaN(pa) && !Number.isNaN(pb) && pa !== pb) {
    return pa < pb ? -1 : 1;
  }
  return compareStrings(a, b);
}

function scrubIfDeleted(record: AccountRecord): AccountRecord {
  if (record.deletedAt !== null) {
    return { ...record, secret: '' };
  }
  return { ...record };
}

function canonicalForTieBreak(record: AccountRecord): string {
  const scrubbed = scrubIfDeleted(record);
  if (scrubbed.type === 'hotp') {
    // Exclude HOTP `counter` from tie-break so `mergeAccountRecord` is associative
    // with respect to the `Math.max(local.counter, remote.counter)` join.
    const { counter: _counter, ...withoutCounter } = scrubbed;
    return canonicalJson(withoutCounter);
  }
  return canonicalJson(scrubbed);
}

/**
 * Deterministically merge two versions of the same `AccountRecord` (matching `id`).
 * Forms a commutative, idempotent, associative join-semilattice:
 *
 * Rules:
 * 1. Higher `revision` wins.
 * 2. Tie-break 1: later `updatedAt` instant wins (parsed UTC epoch, lexicographic tie-break).
 * 3. Tie-break 2: tombstone (`deletedAt !== null`) wins over active (prevents resurrection on tie).
 * 4. Tie-break 3: lexicographically higher canonical JSON (excluding HOTP `counter`) wins.
 * 5. Active HOTP records always take `Math.max(local.counter, remote.counter)`.
 * 6. Tombstones always have `secret = ''`.
 */
export function mergeAccountRecord(local: AccountRecord, remote: AccountRecord): AccountRecord {
  let winner: AccountRecord;
  if (local.revision !== remote.revision) {
    winner = local.revision > remote.revision ? local : remote;
  } else {
    const timeCmp = compareIsoTimestamps(local.updatedAt, remote.updatedAt);
    if (timeCmp !== 0) {
      winner = timeCmp > 0 ? local : remote;
    } else if ((local.deletedAt !== null) !== (remote.deletedAt !== null)) {
      winner = local.deletedAt !== null ? local : remote;
    } else {
      const localJson = canonicalForTieBreak(local);
      const remoteJson = canonicalForTieBreak(remote);
      winner = compareStrings(localJson, remoteJson) >= 0 ? local : remote;
    }
  }

  const result = scrubIfDeleted(winner);

  if (result.type === 'hotp' && local.type === 'hotp' && remote.type === 'hotp') {
    result.counter = Math.max(local.counter ?? 0, remote.counter ?? 0);
  }

  return result;
}

function duplicateSecretKey(record: AccountRecord): string {
  // HOTP ignores `period`; include `period` only for TOTP records.
  const periodPart = record.type === 'totp' ? String(record.period) : '';
  return `${record.secret}|${record.type}|${record.algorithm}|${record.digits}|${periodPart}`;
}

export interface MergeVaultResult {
  merged: AccountRecord[];
  /** IDs of records where the merged local result differs from remote or was modified by dedupe. */
  dirtyIds: string[];
  /** Count of newly-created duplicate-secret tombstones. */
  dedupedCount: number;
}

/**
 * Merge local and remote vault record sets deterministically by `id`,
 * then deduplicate active records sharing the exact same secret + OTP parameters.
 */
export function mergeVaultRecords(
  localRecords: AccountRecord[],
  remoteRecords: AccountRecord[],
  nowIso: string
): MergeVaultResult {
  const byId = new Map<string, AccountRecord>();
  const dirtySet = new Set<string>();

  for (const record of localRecords) {
    const existing = byId.get(record.id);
    byId.set(record.id, existing ? mergeAccountRecord(existing, record) : scrubIfDeleted(record));
  }

  for (const remote of remoteRecords) {
    const sanitizedRemote = scrubIfDeleted(remote);
    const existing = byId.get(sanitizedRemote.id);
    if (!existing) {
      byId.set(sanitizedRemote.id, sanitizedRemote);
    } else {
      const merged = mergeAccountRecord(existing, sanitizedRemote);
      byId.set(sanitizedRemote.id, merged);
      // Whenever the merged record differs from what remote holds (local won LWW or HOTP counter bumped),
      // mark it dirty so the winning merged state is pushed back to the server.
      if (canonicalJson(merged) !== canonicalJson(sanitizedRemote)) {
        dirtySet.add(merged.id);
      }
    }
  }

  // Deduplicate active records with identical secret + OTP parameters
  const seenSecrets = new Map<string, AccountRecord>();
  let dedupedCount = 0;

  const sortedActive = Array.from(byId.values())
    .filter((r) => r.deletedAt === null)
    .sort((a, b) => compareIsoTimestamps(a.createdAt, b.createdAt) || compareStrings(a.id, b.id));

  for (const record of sortedActive) {
    const key = duplicateSecretKey(record);
    const keeper = seenSecrets.get(key);
    if (!keeper) {
      seenSecrets.set(key, record);
      continue;
    }

    // Preserve higher HOTP counter from duplicate before tombstoning it
    if (
      keeper.type === 'hotp' &&
      record.type === 'hotp' &&
      (record.counter ?? 0) > (keeper.counter ?? 0)
    ) {
      const bumpedKeeper: AccountRecord = {
        ...keeper,
        counter: Math.max(keeper.counter ?? 0, record.counter ?? 0),
        updatedAt: nowIso,
        revision: keeper.revision + 1,
      };
      byId.set(bumpedKeeper.id, bumpedKeeper);
      seenSecrets.set(key, bumpedKeeper);
      dirtySet.add(bumpedKeeper.id);
    }

    // Newer duplicate becomes a tombstone so dedupe propagates to all devices
    const tombstone: AccountRecord = {
      ...record,
      secret: '',
      deletedAt: nowIso,
      updatedAt: nowIso,
      revision: record.revision + 1,
    };
    byId.set(record.id, tombstone);
    dirtySet.add(record.id);
    dedupedCount += 1;
  }

  const merged = Array.from(byId.values()).sort((a, b) => compareStrings(a.id, b.id));
  return {
    merged,
    dirtyIds: Array.from(dirtySet).sort(compareStrings),
    dedupedCount,
  };
}
