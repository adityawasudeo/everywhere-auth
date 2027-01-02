import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { mergeAccountRecord, mergeVaultRecords, type AccountRecord } from '../src/index.js';

function makeRecord(overrides: Partial<AccountRecord> = {}): AccountRecord {
  return {
    id: '11111111-1111-4111-8111-111111111111',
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

describe('sync delta merge engine', () => {
  it('picks higher revision, then later updatedAt (including timezone offsets), then tombstone on tie', () => {
    const r1 = makeRecord({ displayName: 'Old', revision: 1 });
    const r2 = makeRecord({ displayName: 'New', revision: 2 });
    expect(mergeAccountRecord(r1, r2).displayName).toBe('New');
    expect(mergeAccountRecord(r2, r1).displayName).toBe('New');

    // Timezone offset comparison: 12:00+05:30 is 06:30Z, which is EARLIER than 08:00Z
    const earlierOffset = makeRecord({
      displayName: 'EarlierOffset',
      revision: 2,
      updatedAt: '2026-01-01T12:00:00+05:30',
    });
    const laterUtc = makeRecord({
      displayName: 'LaterUtc',
      revision: 2,
      updatedAt: '2026-01-01T08:00:00.000Z',
    });
    expect(mergeAccountRecord(earlierOffset, laterUtc).displayName).toBe('LaterUtc');
    expect(mergeAccountRecord(laterUtc, earlierOffset).displayName).toBe('LaterUtc');

    const active = makeRecord({
      revision: 3,
      updatedAt: '2026-01-01T00:00:05.000Z',
      deletedAt: null,
    });
    const deleted = makeRecord({
      revision: 3,
      updatedAt: '2026-01-01T00:00:05.000Z',
      deletedAt: '2026-01-01T00:00:05.000Z',
      secret: 'LEAK',
    });
    const merged = mergeAccountRecord(active, deleted);
    expect(merged.deletedAt).not.toBeNull();
    expect(merged.secret).toBe('');
    expect(mergeAccountRecord(deleted, active)).toEqual(merged);
  });

  it('marks TOTP records dirty when local wins LWW against remote', () => {
    const localNewer = makeRecord({
      displayName: 'Local Winner',
      revision: 4,
      updatedAt: '2026-01-01T00:00:10.000Z',
    });
    const remoteOlder = makeRecord({
      displayName: 'Remote Stale',
      revision: 2,
      updatedAt: '2026-01-01T00:00:01.000Z',
    });

    const res = mergeVaultRecords([localNewer], [remoteOlder], '2026-01-01T00:01:00.000Z');
    expect(res.merged[0]?.displayName).toBe('Local Winner');
    expect(res.dirtyIds).toContain(localNewer.id);
  });

  it('preserves max HOTP counter across LWW merge and duplicate-secret dedupe (ignoring HOTP period)', () => {
    const local = makeRecord({
      type: 'hotp',
      counter: 12,
      revision: 2,
      updatedAt: '2026-01-01T00:00:01.000Z',
    });
    const remote = makeRecord({
      type: 'hotp',
      counter: 7,
      revision: 3,
      displayName: 'Renamed HOTP',
      updatedAt: '2026-01-01T00:00:02.000Z',
    });

    const merged = mergeAccountRecord(local, remote);
    expect(merged.displayName).toBe('Renamed HOTP');
    expect(merged.counter).toBe(12);

    const vaultMerge = mergeVaultRecords([local], [remote], '2026-01-01T00:00:10.000Z');
    expect(vaultMerge.merged[0]?.counter).toBe(12);
    expect(vaultMerge.dirtyIds).toContain(local.id);

    // Duplicate-secret HOTP dedupe preserves higher counter from the newer duplicate
    const keeper = makeRecord({
      id: '11111111-1111-4111-8111-111111111111',
      type: 'hotp',
      period: 30,
      counter: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      secret: 'GEZDGNBVGY3TQOJQ',
    });
    const dupHigherCounter = makeRecord({
      id: '22222222-2222-4222-8222-222222222222',
      type: 'hotp',
      period: 60, // HOTP ignores period
      counter: 9,
      createdAt: '2026-01-01T00:05:00.000Z',
      secret: 'GEZDGNBVGY3TQOJQ',
    });
    const deduped = mergeVaultRecords([keeper], [dupHigherCounter], '2026-01-02T00:00:00.000Z');
    expect(deduped.dedupedCount).toBe(1);
    const keptRec = deduped.merged.find((r) => r.id === keeper.id)!;
    const tombRec = deduped.merged.find((r) => r.id === dupHigherCounter.id)!;
    expect(keptRec.counter).toBe(9);
    expect(keptRec.revision).toBe(2);
    expect(tombRec.deletedAt).not.toBeNull();
    expect(deduped.dirtyIds).toEqual([keeper.id, dupHigherCounter.id]);
  });

  it('deduplicates active records with identical secrets across different IDs', () => {
    const earlier = makeRecord({
      id: '11111111-1111-4111-8111-111111111111',
      createdAt: '2026-01-01T00:00:00.000Z',
      secret: 'JBSWY3DPEHPK3PXP',
    });
    const later = makeRecord({
      id: '22222222-2222-4222-8222-222222222222',
      createdAt: '2026-01-01T00:01:00.000Z',
      secret: 'JBSWY3DPEHPK3PXP',
      revision: 1,
    });

    const res = mergeVaultRecords([earlier], [later], '2026-01-02T00:00:00.000Z');
    expect(res.dedupedCount).toBe(1);
    expect(res.dirtyIds).toEqual([later.id]);
    const kept = res.merged.find((r) => r.id === earlier.id)!;
    const dup = res.merged.find((r) => r.id === later.id)!;
    expect(kept.deletedAt).toBeNull();
    expect(dup.deletedAt).toBe('2026-01-02T00:00:00.000Z');
    expect(dup.secret).toBe('');
    expect(dup.revision).toBe(2);
  });

  it('satisfies commutativity, idempotence, and associativity for TOTP and HOTP (fast-check)', () => {
    const isoArb = fc
      .integer({ min: 1_700_000_000_000, max: 1_800_000_000_000 })
      .map((ms) => new Date(ms).toISOString());

    const recordArb: fc.Arbitrary<AccountRecord> = fc
      .record({
        id: fc.constantFrom(
          '11111111-1111-4111-8111-111111111111',
          '22222222-2222-4222-8222-222222222222',
          '33333333-3333-4333-8333-333333333333'
        ),
        displayName: fc.string({ minLength: 1, maxLength: 16 }),
        secret: fc.constantFrom('JBSWY3DPEHPK3PXP', 'GEZDGNBVGY3TQOJQ', 'MFRGGZDFMZTWQ2LK'),
        counter: fc.integer({ min: 0, max: 50 }),
        createdAt: isoArb,
        updatedAt: isoArb,
        deleted: fc.boolean(),
        revision: fc.integer({ min: 1, max: 10 }),
      })
      .map((v) => {
        // Each account ID has an immutable OTP type (ID 1 is TOTP, IDs 2 & 3 are HOTP)
        const type =
          v.id === '11111111-1111-4111-8111-111111111111' ? ('totp' as const) : ('hotp' as const);
        return {
          id: v.id,
          displayName: v.displayName,
          issuer: 'Issuer',
          accountId: 'user@example.com',
          secret: v.deleted ? '' : v.secret,
          type,
          algorithm: 'SHA-1' as const,
          digits: 6 as const,
          period: 30,
          ...(type === 'hotp' ? { counter: v.counter } : {}),
          createdAt: v.createdAt,
          updatedAt: v.updatedAt,
          deletedAt: v.deleted ? v.updatedAt : null,
          revision: v.revision,
        };
      });

    // Single-record semilattice properties (commutativity, idempotence, associativity) for TOTP & HOTP
    const sameIdTripleArb = fc.constantFrom('totp' as const, 'hotp' as const).chain((otpType) => {
      const typedArb = recordArb.map((r) => {
        const { counter: prevCounter, ...rest } = r;
        return {
          ...rest,
          id: '11111111-1111-4111-8111-111111111111',
          type: otpType,
          ...(otpType === 'hotp' ? { counter: prevCounter ?? 0 } : {}),
        };
      });
      return fc.tuple(typedArb, typedArb, typedArb);
    });
    fc.assert(
      fc.property(sameIdTripleArb, ([a, b, c]) => {
        expect(mergeAccountRecord(a, b)).toEqual(mergeAccountRecord(b, a));
        expect(mergeAccountRecord(a, a)).toEqual(
          a.deletedAt !== null ? { ...a, secret: '' } : { ...a }
        );
        expect(mergeAccountRecord(mergeAccountRecord(a, b), c)).toEqual(
          mergeAccountRecord(a, mergeAccountRecord(b, c))
        );
      }),
      { numRuns: 150 }
    );

    // Vault-level commutativity & idempotence
    fc.assert(
      fc.property(
        fc.array(recordArb, { maxLength: 4 }),
        fc.array(recordArb, { maxLength: 4 }),
        (a, b) => {
          const nowIso = '2026-06-01T00:00:00.000Z';
          const ab = mergeVaultRecords(a, b, nowIso).merged;
          const ba = mergeVaultRecords(b, a, nowIso).merged;
          expect(ab).toEqual(ba);

          const idem = mergeVaultRecords(ab, ab, nowIso).merged;
          expect(idem).toEqual(ab);
        }
      ),
      { numRuns: 100 }
    );
  });
});
