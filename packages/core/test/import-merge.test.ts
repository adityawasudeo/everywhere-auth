import { ControllableTestClock } from '@everywhere-auth/platform';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  analyzeImport,
  applyImportMerge,
  generateUniqueDisplayName,
  InvalidImportResolutionError,
  type AccountRecord,
  type ConflictResolutionAction,
  type ExportedAccountRecord,
} from '../src/index.js';

function makeExisting(overrides: Partial<AccountRecord> = {}): AccountRecord {
  return {
    id: 'ex-1',
    displayName: 'GitHub',
    issuer: 'GitHub',
    accountId: 'alice@example.com',
    secret: 'JBSWY3DPEHPK3PXP',
    type: 'totp',
    algorithm: 'SHA-1',
    digits: 6,
    period: 30,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    deletedAt: null,
    revision: 1,
    ...overrides,
  };
}

function makeImported(overrides: Partial<ExportedAccountRecord> = {}): ExportedAccountRecord {
  return {
    displayName: 'GitHub',
    issuer: 'GitHub',
    accountId: 'alice@example.com',
    secret: 'JBSWY3DPEHPK3PXP',
    type: 'totp',
    algorithm: 'SHA-1',
    digits: 6,
    period: 30,
    ...overrides,
  };
}

describe('Import Conflict Analysis & Merge Engine', () => {
  it('detects conflicts on exact_secret, case-insensitive identity, and id', () => {
    const existing = [
      makeExisting({ id: 'id-1', issuer: 'GitHub', accountId: 'Alice@Example.com' }),
      makeExisting({
        id: 'id-2',
        displayName: 'AWS',
        issuer: 'AWS',
        accountId: 'root@aws',
        secret: 'GEZDGNBVGY3TQOJQ',
      }),
    ];

    const imported = [
      makeImported({ issuer: 'Other', accountId: 'other@x', secret: 'JBSWY3DPEHPK3PXP' }), // exact_secret
      makeImported({
        issuer: 'github',
        accountId: 'alice@example.com',
        secret: 'MFRGGZDFMZTWQ2LK',
      }), // identity
      makeImported({
        id: 'id-2',
        issuer: 'Different',
        accountId: 'diff@aws',
        secret: 'KRSXG5CTMVRXEZLU',
      }), // id
      makeImported({
        displayName: 'Brand New',
        issuer: 'Proton',
        accountId: 'bob@proton.me',
        secret: 'ORSXG5A=',
      }), // non-conflicting
    ];

    const analysis = analyzeImport(existing, imported);
    expect(analysis.nonConflicting).toHaveLength(1);
    expect(analysis.conflicts.map((c) => c.reason)).toEqual(['exact_secret', 'identity', 'id']);
  });

  it('applies overwrite, keep_both with (2)/(3)/(4) suffixing, and skip atomically', () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    const existing = [
      makeExisting({ id: 'id-1', displayName: 'GitHub', revision: 2 }),
      makeExisting({
        id: 'id-2',
        displayName: 'GitHub (2)',
        issuer: 'GitHub',
        accountId: 'alt@example.com',
        secret: 'GEZDGNBVGY3TQOJQ',
      }),
      makeExisting({
        id: 'id-3',
        displayName: 'Slack',
        issuer: 'Slack',
        accountId: 'a@slack',
        secret: 'MFRGGZDFMZTWQ2LK',
      }),
    ];

    const imported = [
      makeImported({ displayName: 'GitHub' }), // conflicts with id-1 -> keep_both => GitHub (3)
      makeImported({ displayName: 'GitHub' }), // conflicts with id-1 -> keep_both => GitHub (4)
      makeImported({
        displayName: 'Slack Updated',
        issuer: 'Slack',
        accountId: 'a@slack',
        secret: 'KRSXG5CTMVRXEZLU',
      }), // conflicts with id-3 -> overwrite
      makeImported({
        displayName: 'GitHub',
        issuer: 'GitHub',
        accountId: 'alt@example.com',
        secret: 'GEZDGNBVGY3TQOJQ',
      }), // conflicts with id-2 -> skip
    ];

    const analysis = analyzeImport(existing, imported);
    expect(analysis.conflicts).toHaveLength(4);

    // Missing resolution throws before mutation
    expect(() => applyImportMerge(existing, analysis, new Map([[0, 'keep_both']]), clock)).toThrow(
      InvalidImportResolutionError
    );

    const resolutions = new Map<number, ConflictResolutionAction>([
      [0, 'keep_both'],
      [1, 'keep_both'],
      [2, 'overwrite'],
      [3, 'skip'],
    ]);

    let nextId = 1;
    const { accounts, summary } = applyImportMerge(
      existing,
      analysis,
      resolutions,
      clock,
      () => `new-${nextId++}`
    );

    expect(summary).toEqual({ added: 0, overwritten: 1, keptBoth: 2, skipped: 1 });
    const names = accounts.map((a) => a.displayName);
    expect(names).toContain('GitHub (3)');
    expect(names).toContain('GitHub (4)');
    const overwrittenSlack = accounts.find((a) => a.id === 'id-3');
    expect(overwrittenSlack?.displayName).toBe('Slack Updated');
    expect(overwrittenSlack?.revision).toBe(2);
    expect(overwrittenSlack?.createdAt).toBe('2026-01-01T00:00:00.000Z');
  });

  it('merges non-conflicting TOTP/HOTP accounts, preserves tombstones, handles 120-char keep_both, and frees renamed overwrite names', () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    const maxLenName = 'A'.repeat(120);
    const existing = [
      makeExisting({ id: 'ex-max', displayName: maxLenName }),
      makeExisting({
        id: 'ex-rename',
        displayName: 'Alpha (2)',
        issuer: 'Alpha',
        accountId: 'a@alpha',
        secret: 'GEZDGNBVGY3TQOJQ',
      }),
      makeExisting({
        id: 'ex-tombstone',
        displayName: 'Deleted',
        issuer: 'Deleted',
        accountId: 'del@example.com',
        secret: '',
        deletedAt: '2026-01-02T00:00:00.000Z',
      }),
      // Blank issuer + blank accountId should NOT false-conflict on identity
      makeExisting({
        id: 'ex-blank',
        displayName: 'Unnamed',
        issuer: '',
        accountId: '',
        secret: 'KRSXG5CTMVRXEZLU',
      }),
    ];

    const imported = [
      makeImported({ displayName: maxLenName }), // conflicts with ex-max -> keep_both (<=120 chars)
      makeImported({
        displayName: 'Alpha Renamed',
        issuer: 'Alpha',
        accountId: 'a@alpha',
        secret: 'GEZDGNBVGY3TQOJQ',
        brandSlug: 'github',
        customColor: '#1A73E8',
      }), // conflicts with ex-rename -> overwrite frees "alpha (2)"
      makeImported({
        displayName: 'New HOTP',
        issuer: 'Yubico',
        accountId: 'hw@yubico',
        secret: 'MFRGGZDFMZTWQ2LK',
        type: 'hotp',
        counter: 9,
        brandSlug: 'aws',
        customColor: '#232F3E',
      }), // non-conflicting HOTP
      makeImported({
        displayName: 'Other Unnamed',
        issuer: '',
        accountId: '',
        secret: 'ORSXG5A',
      }), // non-conflicting blank identity
    ];

    const analysis = analyzeImport(existing, imported);
    expect(analysis.nonConflicting).toHaveLength(2);
    expect(analysis.conflicts).toHaveLength(2);

    // Exercises default idGenerator (crypto.randomUUID)
    const { accounts, summary } = applyImportMerge(
      existing,
      analysis,
      new Map<number, ConflictResolutionAction>([
        [0, 'keep_both'],
        [1, 'overwrite'],
      ]),
      clock
    );

    expect(summary).toEqual({ added: 2, overwritten: 1, keptBoth: 1, skipped: 0 });
    // Tombstone preserved untouched
    expect(accounts.find((a) => a.id === 'ex-tombstone')?.deletedAt).toBe(
      '2026-01-02T00:00:00.000Z'
    );
    // keep_both on 120-char displayName stays <= 120 chars and ends with " (2)"
    const keptBothRecord = accounts.find(
      (a) => a.id !== 'ex-max' && a.displayName.endsWith(' (2)')
    );
    expect(keptBothRecord).toBeDefined();
    expect(keptBothRecord!.displayName.length).toBeLessThanOrEqual(120);
    // Non-conflicting HOTP preserves counter, brandSlug, customColor
    const newHotp = accounts.find((a) => a.displayName === 'New HOTP');
    expect(newHotp).toMatchObject({
      type: 'hotp',
      counter: 9,
      brandSlug: 'aws',
      customColor: '#232F3E',
    });
  });

  it('never mutates inputs and produces pairwise distinct keep_both names (fast-check)', () => {
    expect(generateUniqueDisplayName('GitHub', new Set(['github']))).toBe('GitHub (2)');
    expect(generateUniqueDisplayName('GitHub', new Set(['github', 'github (3)']))).toBe(
      'GitHub (2)'
    );

    const clock = new ControllableTestClock(1_700_000_000_000);
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 10 }), (dupCount) => {
        const existing = [makeExisting({ id: 'ex-1', displayName: 'Service' })];
        const snapshot = JSON.stringify(existing);
        const imported = Array.from({ length: dupCount }, () =>
          makeImported({ displayName: 'Service' })
        );

        const analysis = analyzeImport(existing, imported);
        const resolutions = new Map<number, ConflictResolutionAction>(
          analysis.conflicts.map((c) => [c.importIndex, 'keep_both'])
        );

        let seq = 1;
        const { accounts } = applyImportMerge(
          existing,
          analysis,
          resolutions,
          clock,
          () => `gen-${seq++}`
        );

        expect(JSON.stringify(existing)).toBe(snapshot);
        const lowerNames = accounts.map((a) => a.displayName.toLowerCase());
        expect(new Set(lowerNames).size).toBe(lowerNames.length);
      }),
      { numRuns: 50 }
    );
  });
});
