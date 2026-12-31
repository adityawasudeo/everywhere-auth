import type { ClockProvider } from '@everywhere-auth/platform';
import { InvalidImportResolutionError } from '../errors.js';
import { normalizeBase32 } from '../otp/base32.js';
import {
  MAX_DISPLAY_NAME_LENGTH,
  type AccountRecord,
  type ExportedAccountRecord,
} from './schema.js';

export type ConflictReason = 'exact_secret' | 'identity' | 'id';
export type ConflictResolutionAction = 'overwrite' | 'keep_both' | 'skip';

export interface ImportConflict {
  importIndex: number;
  imported: ExportedAccountRecord;
  existing: AccountRecord;
  reason: ConflictReason;
}

export interface ImportAnalysis {
  nonConflicting: ExportedAccountRecord[];
  conflicts: ImportConflict[];
}

export interface ImportSummary {
  added: number;
  overwritten: number;
  keptBoth: number;
  skipped: number;
}

function normalizeIdentityPart(value: string): string {
  return value.trim().toLowerCase();
}

function findConflict(
  activeExisting: readonly AccountRecord[],
  imported: ExportedAccountRecord
): { existing: AccountRecord; reason: ConflictReason } | null {
  const byExactSecret = activeExisting.find(
    (ex) =>
      ex.secret === imported.secret &&
      ex.type === imported.type &&
      ex.digits === imported.digits &&
      ex.period === imported.period
  );
  if (byExactSecret) {
    return { existing: byExactSecret, reason: 'exact_secret' };
  }

  const impIssuer = normalizeIdentityPart(imported.issuer);
  const impAccountId = normalizeIdentityPart(imported.accountId);
  if (impIssuer !== '' || impAccountId !== '') {
    const byIdentity = activeExisting.find(
      (ex) =>
        normalizeIdentityPart(ex.issuer) === impIssuer &&
        normalizeIdentityPart(ex.accountId) === impAccountId
    );
    if (byIdentity) {
      return { existing: byIdentity, reason: 'identity' };
    }
  }

  if (imported.id !== undefined) {
    const byId = activeExisting.find((ex) => ex.id === imported.id);
    if (byId) {
      return { existing: byId, reason: 'id' };
    }
  }

  return null;
}

/** Analyze imported accounts against active existing accounts without mutating state. */
export function analyzeImport(
  existingAccounts: readonly AccountRecord[],
  importedAccounts: readonly ExportedAccountRecord[]
): ImportAnalysis {
  const activeExisting = existingAccounts.filter((a) => a.deletedAt === null);
  const nonConflicting: ExportedAccountRecord[] = [];
  const conflicts: ImportConflict[] = [];

  for (let i = 0; i < importedAccounts.length; i += 1) {
    const rawImported = importedAccounts[i]!;
    const normalizedImported: ExportedAccountRecord = {
      ...rawImported,
      secret: normalizeBase32(rawImported.secret),
    };

    const match = findConflict(activeExisting, normalizedImported);
    if (match) {
      conflicts.push({
        importIndex: i,
        imported: normalizedImported,
        existing: { ...match.existing },
        reason: match.reason,
      });
    } else {
      nonConflicting.push(normalizedImported);
    }
  }

  return { nonConflicting, conflicts };
}

/** Generate a unique suffixed display name (`"Name (2)"`, `"Name (3)"`, ...) within max length. */
export function generateUniqueDisplayName(
  baseName: string,
  takenLowerNames: ReadonlySet<string>
): string {
  const base = baseName.trim() || 'Account';
  let suffix = 2;
  for (;;) {
    const suffixText = ` (${suffix})`;
    const maxBaseLen = Math.max(1, MAX_DISPLAY_NAME_LENGTH - suffixText.length);
    const truncatedBase = base.slice(0, maxBaseLen).trimEnd() || 'Account';
    const candidate = `${truncatedBase}${suffixText}`;
    if (!takenLowerNames.has(candidate.toLowerCase())) {
      return candidate;
    }
    suffix += 1;
  }
}

function createRecordFromImport(
  imported: ExportedAccountRecord,
  id: string,
  displayName: string,
  nowIso: string
): AccountRecord {
  return {
    id,
    displayName,
    issuer: imported.issuer.trim(),
    accountId: imported.accountId.trim(),
    secret: normalizeBase32(imported.secret),
    type: imported.type,
    algorithm: imported.algorithm,
    digits: imported.digits,
    period: imported.period,
    ...(imported.type === 'hotp' ? { counter: imported.counter ?? 0 } : {}),
    ...(imported.brandSlug !== undefined ? { brandSlug: imported.brandSlug } : {}),
    ...(imported.customColor !== undefined ? { customColor: imported.customColor } : {}),
    createdAt: nowIso,
    updatedAt: nowIso,
    deletedAt: null,
    revision: 1,
  };
}

/** Apply user-confirmed conflict resolutions immutably to produce the next account list. */
export function applyImportMerge(
  existingAccounts: readonly AccountRecord[],
  analysis: ImportAnalysis,
  resolutions: ReadonlyMap<number, ConflictResolutionAction>,
  clock: ClockProvider,
  idGenerator: () => string = () => globalThis.crypto.randomUUID()
): { accounts: AccountRecord[]; summary: ImportSummary } {
  for (const conflict of analysis.conflicts) {
    const action = resolutions.get(conflict.importIndex);
    if (action !== 'overwrite' && action !== 'keep_both' && action !== 'skip') {
      throw new InvalidImportResolutionError(
        `Missing or invalid resolution for conflict at index ${conflict.importIndex}`
      );
    }
  }

  const nextAccounts = existingAccounts.map((account) => ({ ...account }));
  const takenLowerNames = new Set<string>();
  for (const account of nextAccounts) {
    if (account.deletedAt === null) {
      takenLowerNames.add(account.displayName.trim().toLowerCase());
    }
  }

  const nowIso = new Date(clock.now()).toISOString();
  const summary: ImportSummary = {
    added: 0,
    overwritten: 0,
    keptBoth: 0,
    skipped: 0,
  };

  for (const item of analysis.nonConflicting) {
    const displayName = item.displayName.trim().slice(0, MAX_DISPLAY_NAME_LENGTH) || 'Account';
    takenLowerNames.add(displayName.toLowerCase());
    nextAccounts.push(createRecordFromImport(item, idGenerator(), displayName, nowIso));
    summary.added += 1;
  }

  for (const conflict of analysis.conflicts) {
    const action = resolutions.get(conflict.importIndex)!;
    const imp = conflict.imported;

    if (action === 'skip') {
      summary.skipped += 1;
      continue;
    }

    if (action === 'keep_both') {
      const uniqueName = generateUniqueDisplayName(imp.displayName, takenLowerNames);
      takenLowerNames.add(uniqueName.toLowerCase());
      nextAccounts.push(createRecordFromImport(imp, idGenerator(), uniqueName, nowIso));
      summary.keptBoth += 1;
      continue;
    }

    const targetIdx = nextAccounts.findIndex(
      (a) => a.id === conflict.existing.id && a.deletedAt === null
    );
    if (targetIdx === -1) {
      const displayName = imp.displayName.trim().slice(0, MAX_DISPLAY_NAME_LENGTH) || 'Account';
      takenLowerNames.add(displayName.toLowerCase());
      nextAccounts.push(createRecordFromImport(imp, idGenerator(), displayName, nowIso));
      summary.added += 1;
      continue;
    }

    const existing = nextAccounts[targetIdx]!;
    const oldLowerName = existing.displayName.trim().toLowerCase();
    const updatedDisplayName =
      imp.displayName.trim().slice(0, MAX_DISPLAY_NAME_LENGTH) || 'Account';

    nextAccounts[targetIdx] = {
      id: existing.id,
      displayName: updatedDisplayName,
      issuer: imp.issuer.trim(),
      accountId: imp.accountId.trim(),
      secret: normalizeBase32(imp.secret),
      type: imp.type,
      algorithm: imp.algorithm,
      digits: imp.digits,
      period: imp.period,
      ...(imp.type === 'hotp' ? { counter: imp.counter ?? 0 } : {}),
      ...(imp.brandSlug !== undefined ? { brandSlug: imp.brandSlug } : {}),
      ...(imp.customColor !== undefined ? { customColor: imp.customColor } : {}),
      createdAt: existing.createdAt,
      updatedAt: nowIso,
      deletedAt: null,
      revision: existing.revision + 1,
    };

    if (oldLowerName !== updatedDisplayName.toLowerCase()) {
      const stillInUse = nextAccounts.some(
        (a) => a.deletedAt === null && a.displayName.trim().toLowerCase() === oldLowerName
      );
      if (!stillInUse) {
        takenLowerNames.delete(oldLowerName);
      }
    }
    takenLowerNames.add(updatedDisplayName.toLowerCase());
    summary.overwritten += 1;
  }

  return { accounts: nextAccounts, summary };
}
