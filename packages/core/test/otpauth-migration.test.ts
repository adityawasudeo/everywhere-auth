import { ControllableTestClock, createMockPlatformAdapter } from '@everywhere-auth/platform';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MIGRATION_BATCH_ACCOUNT_LIMIT,
  GoogleMigrationBatchAssembler,
  InvalidMigrationUriError,
  MAX_MIGRATION_ACCOUNTS_PER_BATCH,
  MAX_MIGRATION_BATCH_SIZE,
  VaultService,
  analyzeImport,
  base64ToBytes,
  bytesToBase64,
  bytesToBase64Url,
  decodeBase32,
  encodeMigrationBatches,
  isOtpAuthMigrationUri,
  parseOtpAuthMigrationUri,
  serializeOtpAuthMigrationUri,
  utf8ToBytes,
  type ExportedAccountRecord,
} from '../src/index.js';

function encodeTestVarint(value: number | bigint): Uint8Array {
  let v = BigInt.asUintN(64, BigInt(value));
  const out: number[] = [];
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Uint8Array.from(out);
}

function encodeTestFieldBytes(fieldNum: number, data: Uint8Array): Uint8Array {
  const tag = encodeTestVarint((fieldNum << 3) | 2);
  const len = encodeTestVarint(data.byteLength);
  const out = new Uint8Array(tag.byteLength + len.byteLength + data.byteLength);
  out.set(tag, 0);
  out.set(len, tag.byteLength);
  out.set(data, tag.byteLength + len.byteLength);
  return out;
}

function encodeTestFieldVarint(fieldNum: number, value: number | bigint): Uint8Array {
  const tag = encodeTestVarint((fieldNum << 3) | 0);
  const val = encodeTestVarint(value);
  const out = new Uint8Array(tag.byteLength + val.byteLength);
  out.set(tag, 0);
  out.set(val, tag.byteLength);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

describe('otpauth-migration parser & serializer', () => {
  it('detects otpauth-migration:// scheme case-insensitively', () => {
    expect(isOtpAuthMigrationUri('otpauth-migration://offline?data=AAAA')).toBe(true);
    expect(isOtpAuthMigrationUri('  OTPAUTH-MIGRATION://offline?data=AAAA  ')).toBe(true);
    expect(isOtpAuthMigrationUri('otpauth://totp/GitHub:alice?secret=JBSWY3DPEHPK3PXP')).toBe(
      false
    );
    expect(isOtpAuthMigrationUri('EWA1|abcdef01|1/1|00000000|AAAA')).toBe(false);
  });

  it('round-trips TOTP/HOTP, SHA-1/SHA-256/SHA-512, 6/8 digits, colons, and Unicode labels', () => {
    const accounts: ExportedAccountRecord[] = [
      {
        displayName: 'GitHub',
        issuer: 'GitHub',
        accountId: 'alice@acme.io',
        secret: 'JBSWY3DPEHPK3PXP',
        type: 'totp',
        algorithm: 'SHA-1',
        digits: 6,
        period: 30,
      },
      {
        displayName: 'Cloud Prod',
        issuer: 'Cloud:Prod',
        accountId: 'ops@example.com',
        secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
        type: 'totp',
        algorithm: 'SHA-256',
        digits: 8,
        period: 30,
      },
      {
        displayName: 'Hardware',
        issuer: 'Hardware',
        accountId: '日本ユーザー@example.jp',
        secret: 'MFRGGZDFMZTWQ2LK',
        type: 'hotp',
        algorithm: 'SHA-512',
        digits: 6,
        period: 30,
        counter: 42,
      },
    ];

    const uri = serializeOtpAuthMigrationUri({
      accounts,
      version: 1,
      batchSize: 1,
      batchIndex: 0,
      batchId: 123456,
    });

    const parsed = parseOtpAuthMigrationUri(uri);
    expect(parsed.version).toBe(1);
    expect(parsed.batchSize).toBe(1);
    expect(parsed.batchIndex).toBe(0);
    expect(parsed.batchId).toBe(123456);
    expect(parsed.skipped).toHaveLength(0);
    expect(parsed.accounts).toHaveLength(3);

    expect(parsed.accounts[0]).toMatchObject({
      issuer: 'GitHub',
      accountId: 'alice@acme.io',
      secret: 'JBSWY3DPEHPK3PXP',
      type: 'totp',
      algorithm: 'SHA-1',
      digits: 6,
      period: 30,
    });
    expect(parsed.accounts[1]).toMatchObject({
      issuer: 'Cloud:Prod',
      accountId: 'ops@example.com',
      algorithm: 'SHA-256',
      digits: 8,
      type: 'totp',
    });
    expect(parsed.accounts[2]).toMatchObject({
      issuer: 'Hardware',
      accountId: '日本ユーザー@example.jp',
      algorithm: 'SHA-512',
      digits: 6,
      type: 'hotp',
      counter: 42,
    });
  });

  it('decodes raw hand-crafted Google Authenticator protobuf bytes with omitted defaults', () => {
    // Secret bytes for "12345678901234567890" -> GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ
    const secretBytes = decodeBase32('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    const otpEntry = concat([
      encodeTestFieldBytes(1, secretBytes),
      encodeTestFieldBytes(2, utf8ToBytes('AcmeCorp:bob@acme.io')),
      // Omit field 3 (issuer), 4 (alg -> SHA-1), 5 (digits -> 6), 6 (type -> TOTP)
    ]);
    const payload = concat([
      encodeTestFieldBytes(1, otpEntry),
      // Omit version/batch_size/batch_index/batch_id to test proto3 defaults
    ]);
    const uri = `otpauth-migration://offline?data=${encodeURIComponent(bytesToBase64(payload))}`;
    const parsed = parseOtpAuthMigrationUri(uri);

    expect(parsed.version).toBe(1);
    expect(parsed.batchSize).toBe(1);
    expect(parsed.batchIndex).toBe(0);
    expect(parsed.batchId).toBe(0);
    expect(parsed.accounts).toHaveLength(1);
    expect(parsed.accounts[0]).toMatchObject({
      issuer: 'AcmeCorp',
      accountId: 'bob@acme.io',
      secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
      algorithm: 'SHA-1',
      digits: 6,
      type: 'totp',
      period: 30,
    });
  });

  it('handles multi-batch exports out of order, duplicates, and batch mismatches', () => {
    const mkAccount = (name: string, secret: string): ExportedAccountRecord => ({
      displayName: name,
      issuer: name,
      accountId: `${name.toLowerCase()}@example.com`,
      secret,
      type: 'totp',
      algorithm: 'SHA-1',
      digits: 6,
      period: 30,
    });

    const uri0 = serializeOtpAuthMigrationUri({
      accounts: [mkAccount('Alpha', 'JBSWY3DPEHPK3PXP')],
      batchSize: 3,
      batchIndex: 0,
      batchId: 9001,
    });
    const uri1 = serializeOtpAuthMigrationUri({
      accounts: [mkAccount('Bravo', 'GEZDGNBVGY3TQOJQ')],
      batchSize: 3,
      batchIndex: 1,
      batchId: 9001,
    });
    const uri2 = serializeOtpAuthMigrationUri({
      accounts: [mkAccount('Charlie', 'MFRGGZDFMZTWQ2LK')],
      batchSize: 3,
      batchIndex: 2,
      batchId: 9001,
    });
    const otherBatch = serializeOtpAuthMigrationUri({
      accounts: [mkAccount('Other', 'ONSWG4TFOQ======')],
      batchSize: 2,
      batchIndex: 0,
      batchId: 7777,
    });

    const assembler = new GoogleMigrationBatchAssembler();

    // Add out of order: 2, 0, duplicate 0, mismatch, 1
    expect(assembler.addUri(uri2)).toMatchObject({
      status: 'accepted',
      receivedCount: 1,
      isComplete: false,
    });
    expect(assembler.addUri(uri0)).toMatchObject({
      status: 'accepted',
      receivedCount: 2,
      isComplete: false,
    });
    expect(assembler.addUri(uri0)).toMatchObject({
      status: 'duplicate',
      receivedCount: 2,
      isComplete: false,
    });
    expect(assembler.addUri(otherBatch)).toMatchObject({
      status: 'batch_mismatch',
      receivedCount: 2,
      isComplete: false,
    });
    expect(assembler.addUri(uri1)).toMatchObject({
      status: 'accepted',
      receivedCount: 3,
      isComplete: true,
      totalAccounts: 3,
    });

    expect(assembler.getProgress()).toEqual({
      batchId: 9001,
      batchSize: 3,
      receivedIndices: [0, 1, 2],
      isComplete: true,
      totalAccounts: 3,
      totalSkipped: 0,
    });

    expect(assembler.getAccounts().map((a) => a.displayName)).toEqual([
      'Alpha',
      'Bravo',
      'Charlie',
    ]);

    assembler.reset();
    expect(assembler.getProgress().batchId).toBeNull();
    expect(assembler.getAccounts()).toHaveLength(0);
  });

  it('gracefully skips unsupported MD5 / empty-secret entries while keeping valid accounts', () => {
    const validSecret = decodeBase32('JBSWY3DPEHPK3PXP');
    const md5Entry = concat([
      encodeTestFieldBytes(1, validSecret),
      encodeTestFieldBytes(2, utf8ToBytes('LegacyApp:old@example.com')),
      encodeTestFieldBytes(3, utf8ToBytes('LegacyApp')),
      encodeTestFieldVarint(4, 4), // MD5
      encodeTestFieldVarint(5, 1),
      encodeTestFieldVarint(6, 2),
    ]);
    const emptySecretEntry = concat([
      encodeTestFieldBytes(2, utf8ToBytes('Broken:empty@example.com')),
      encodeTestFieldVarint(4, 1),
      encodeTestFieldVarint(5, 1),
      encodeTestFieldVarint(6, 2),
    ]);
    const validEntry = concat([
      encodeTestFieldBytes(1, validSecret),
      encodeTestFieldBytes(2, utf8ToBytes('GoodApp:alice@example.com')),
      encodeTestFieldBytes(3, utf8ToBytes('GoodApp')),
      encodeTestFieldVarint(4, 1),
      encodeTestFieldVarint(5, 1),
      encodeTestFieldVarint(6, 2),
    ]);
    const payload = concat([
      encodeTestFieldBytes(1, md5Entry),
      encodeTestFieldBytes(1, emptySecretEntry),
      encodeTestFieldBytes(1, validEntry),
      encodeTestFieldVarint(2, 1),
      encodeTestFieldVarint(3, 1),
      encodeTestFieldVarint(4, 0),
    ]);

    const uri = `otpauth-migration://offline?data=${encodeURIComponent(bytesToBase64(payload))}`;
    const parsed = parseOtpAuthMigrationUri(uri);

    expect(parsed.accounts).toHaveLength(1);
    expect(parsed.accounts[0]?.issuer).toBe('GoodApp');
    expect(parsed.skipped).toHaveLength(2);
    expect(parsed.skipped[0]?.reason).toMatch(/MD5/i);
    expect(parsed.skipped[1]?.reason).toMatch(/secret/i);
  });

  it('skips 321-byte secrets exceeding Base32 schema cap while committing 320-byte secrets cleanly', async () => {
    const okSecret = new Uint8Array(320).fill(0x55);
    const tooLongSecret = new Uint8Array(321).fill(0x66);
    const okEntry = concat([
      encodeTestFieldBytes(1, okSecret),
      encodeTestFieldBytes(2, utf8ToBytes('Cloud:Prod:ops:team@example.com')),
      encodeTestFieldBytes(3, utf8ToBytes('Cloud:Prod')),
      encodeTestFieldVarint(4, 1),
      encodeTestFieldVarint(5, 1),
      encodeTestFieldVarint(6, 2),
    ]);
    const colonAccountEntry = concat([
      encodeTestFieldBytes(1, decodeBase32('JBSWY3DPEHPK3PXP')),
      encodeTestFieldBytes(2, utf8ToBytes('ops:team@example.com')),
      encodeTestFieldBytes(3, utf8ToBytes('Cloud:Prod')),
      encodeTestFieldVarint(4, 1),
      encodeTestFieldVarint(5, 1),
      encodeTestFieldVarint(6, 2),
    ]);
    const oversizedEntry = concat([
      encodeTestFieldBytes(1, tooLongSecret),
      encodeTestFieldBytes(2, utf8ToBytes('Oversized:user@example.com')),
      encodeTestFieldBytes(3, utf8ToBytes('Oversized')),
      encodeTestFieldVarint(4, 1),
      encodeTestFieldVarint(5, 1),
      encodeTestFieldVarint(6, 2),
    ]);
    const negativeCounterHotp = concat([
      encodeTestFieldBytes(1, decodeBase32('JBSWY3DPEHPK3PXP')),
      encodeTestFieldBytes(2, utf8ToBytes('BadHotp:user@example.com')),
      encodeTestFieldBytes(3, utf8ToBytes('BadHotp')),
      encodeTestFieldVarint(4, 1),
      encodeTestFieldVarint(5, 1),
      encodeTestFieldVarint(6, 1), // HOTP
      encodeTestFieldVarint(7, -5n), // negative int64
    ]);

    const payload = concat([
      encodeTestFieldBytes(1, okEntry),
      encodeTestFieldBytes(1, colonAccountEntry),
      encodeTestFieldBytes(1, oversizedEntry),
      encodeTestFieldBytes(1, negativeCounterHotp),
      encodeTestFieldVarint(2, 1),
      encodeTestFieldVarint(3, 1),
      encodeTestFieldVarint(4, 0),
      encodeTestFieldVarint(5, -42n), // negative 32-bit signed batch_id
    ]);

    // Also verify Base64URL data param and space-for-'+' normalization
    const b64UrlUri = `otpauth-migration://offline?data=${bytesToBase64Url(payload)}`;
    const parsedUrl = parseOtpAuthMigrationUri(b64UrlUri);
    expect(parsedUrl.batchId).toBe(-42);
    expect(parsedUrl.accounts).toHaveLength(2);
    expect(parsedUrl.accounts[0]?.secret).toHaveLength(512);
    expect(parsedUrl.accounts[0]?.accountId).toBe('ops:team@example.com');
    expect(parsedUrl.accounts[1]?.accountId).toBe('ops:team@example.com');
    expect(parsedUrl.skipped).toHaveLength(2);
    expect(parsedUrl.skipped[0]?.reason).toMatch(/secret/i);
    expect(parsedUrl.skipped[1]?.reason).toMatch(/counter/i);

    // Space-for-'+' normalization
    const spaceData = bytesToBase64(payload).replace(/\+/g, ' ');
    const parsedSpace = parseOtpAuthMigrationUri(
      `otpauth-migration://offline?data=${encodeURIComponent(spaceData)}`
    );
    expect(parsedSpace.accounts).toHaveLength(2);

    // End-to-end commitImport must succeed without Zod schema failure
    const clock = new ControllableTestClock(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({ clock });
    const service = new VaultService(adapter);
    await service.initialize();
    const analysis = analyzeImport(service.listAccounts(), parsedUrl.accounts);
    const summary = await service.commitImport(analysis, new Map());
    expect(summary.added).toBe(2);
  });

  it('round-trips extension fields 100-104 (displayName, period, brandSlug, customColor, 7 digits) and commits cleanly', async () => {
    const account: ExportedAccountRecord = {
      displayName: 'GitHub Work',
      issuer: 'GitHub',
      accountId: 'alice@work.io',
      secret: 'JBSWY3DPEHPK3PXP',
      type: 'totp',
      algorithm: 'SHA-256',
      digits: 7,
      period: 60,
      brandSlug: 'github',
      customColor: '#1A2B3C',
    };

    const uri = serializeOtpAuthMigrationUri({ accounts: [account] });

    // Verify field 5 remains 1 (6-digit fallback for standard parsers) and fields 100-104 are emitted
    const rawData = decodeURIComponent(uri.split('data=')[1]!);
    const payload = base64ToBytes(rawData);
    const readVarintTest = (buf: Uint8Array, start: number) => {
      let result = 0n;
      let shift = 0n;
      let offset = start;
      while (offset < buf.length) {
        const byte = buf[offset]!;
        offset += 1;
        result |= BigInt(byte & 0x7f) << shift;
        if ((byte & 0x80) === 0) return { value: result, nextOffset: offset };
        shift += 7n;
      }
      throw new Error('Truncated varint');
    };
    const innerFields = new Map<number, bigint | number>();
    let offset = 0;
    while (offset < payload.length) {
      const tag = readVarintTest(payload, offset);
      offset = tag.nextOffset;
      const fieldNum = Number(tag.value >> 3n);
      const wireType = Number(tag.value & 0x07n);
      if (wireType === 2) {
        const len = readVarintTest(payload, offset);
        const entry = payload.subarray(len.nextOffset, len.nextOffset + Number(len.value));
        offset = len.nextOffset + Number(len.value);
        if (fieldNum === 1) {
          let i = 0;
          while (i < entry.length) {
            const itag = readVarintTest(entry, i);
            i = itag.nextOffset;
            const ifn = Number(itag.value >> 3n);
            const iwt = Number(itag.value & 0x07n);
            if (iwt === 0) {
              const v = readVarintTest(entry, i);
              i = v.nextOffset;
              innerFields.set(ifn, v.value);
            } else if (iwt === 2) {
              const ilen = readVarintTest(entry, i);
              i = ilen.nextOffset + Number(ilen.value);
              innerFields.set(ifn, 1);
            }
          }
        }
      } else if (wireType === 0) {
        offset = readVarintTest(payload, offset).nextOffset;
      }
    }
    expect(innerFields.get(5)).toBe(1n);
    expect(innerFields.has(100)).toBe(true);
    expect(innerFields.get(101)).toBe(60n);
    expect(innerFields.has(102)).toBe(true);
    expect(innerFields.has(103)).toBe(true);
    expect(innerFields.get(104)).toBe(7n);

    // Round-trip parse
    const parsed = parseOtpAuthMigrationUri(uri);
    expect(parsed.skipped).toHaveLength(0);
    expect(parsed.accounts).toHaveLength(1);
    const decoded = parsed.accounts[0]!;
    expect(decoded).toMatchObject({
      displayName: 'GitHub Work',
      issuer: 'GitHub',
      accountId: 'alice@work.io',
      secret: 'JBSWY3DPEHPK3PXP',
      type: 'totp',
      algorithm: 'SHA-256',
      digits: 7,
      period: 60,
      brandSlug: 'github',
      customColor: '#1A2B3C',
    });
    expect(decoded.otpauthUri).toContain('digits=7');
    expect(decoded.otpauthUri).toContain('period=60');

    // End-to-end VaultService.commitImport() persists cleanly without schema errors
    const clock = new ControllableTestClock(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({ clock });
    const service = new VaultService(adapter);
    await service.initialize();
    const analysis = analyzeImport(service.listAccounts(), parsed.accounts);
    const summary = await service.commitImport(analysis, new Map());
    expect(summary.added).toBe(1);

    const saved = service.listAccounts()[0]!;
    expect(saved).toMatchObject({
      displayName: 'GitHub Work',
      issuer: 'GitHub',
      accountId: 'alice@work.io',
      digits: 7,
      period: 60,
      brandSlug: 'github',
      customColor: '#1A2B3C',
    });
  });

  it('omits extension fields 100-104 for default-named standard accounts', () => {
    const standard: ExportedAccountRecord = {
      displayName: 'GitHub',
      issuer: 'GitHub',
      accountId: 'alice@example.com',
      secret: 'JBSWY3DPEHPK3PXP',
      type: 'totp',
      algorithm: 'SHA-1',
      digits: 6,
      period: 30,
    };

    const uri = serializeOtpAuthMigrationUri({ accounts: [standard] });
    const rawData = decodeURIComponent(uri.split('data=')[1]!);
    const payload = base64ToBytes(rawData);

    const readVarintTest = (buf: Uint8Array, start: number) => {
      let result = 0n;
      let shift = 0n;
      let offset = start;
      while (offset < buf.length) {
        const byte = buf[offset]!;
        offset += 1;
        result |= BigInt(byte & 0x7f) << shift;
        if ((byte & 0x80) === 0) return { value: result, nextOffset: offset };
        shift += 7n;
      }
      throw new Error('Truncated varint');
    };

    const innerFieldNumbers: number[] = [];
    let offset = 0;
    while (offset < payload.length) {
      const tag = readVarintTest(payload, offset);
      offset = tag.nextOffset;
      const fieldNum = Number(tag.value >> 3n);
      const wireType = Number(tag.value & 0x07n);
      if (wireType === 2) {
        const len = readVarintTest(payload, offset);
        const entry = payload.subarray(len.nextOffset, len.nextOffset + Number(len.value));
        offset = len.nextOffset + Number(len.value);
        if (fieldNum === 1) {
          let i = 0;
          while (i < entry.length) {
            const itag = readVarintTest(entry, i);
            i = itag.nextOffset;
            const ifn = Number(itag.value >> 3n);
            const iwt = Number(itag.value & 0x07n);
            innerFieldNumbers.push(ifn);
            if (iwt === 0) {
              i = readVarintTest(entry, i).nextOffset;
            } else if (iwt === 2) {
              const ilen = readVarintTest(entry, i);
              i = ilen.nextOffset + Number(ilen.value);
            }
          }
        }
      } else if (wireType === 0) {
        offset = readVarintTest(payload, offset).nextOffset;
      }
    }

    for (const ext of [100, 101, 102, 103, 104]) {
      expect(innerFieldNumbers).not.toContain(ext);
    }

    const parsed = parseOtpAuthMigrationUri(uri);
    expect(parsed.accounts[0]?.displayName).toBe('GitHub');
    expect('brandSlug' in parsed.accounts[0]!).toBe(false);
    expect('customColor' in parsed.accounts[0]!).toBe(false);
  });

  it('skips invalid extension period/digits and throws on invalid wire types for fields 100-104', () => {
    const secretBytes = decodeBase32('JBSWY3DPEHPK3PXP');
    const badPeriodEntry = concat([
      encodeTestFieldBytes(1, secretBytes),
      encodeTestFieldBytes(2, utf8ToBytes('BadPeriod:u@example.com')),
      encodeTestFieldBytes(3, utf8ToBytes('BadPeriod')),
      encodeTestFieldVarint(4, 1),
      encodeTestFieldVarint(5, 1),
      encodeTestFieldVarint(6, 2),
      encodeTestFieldVarint(101, 999),
    ]);
    const badDigitsEntry = concat([
      encodeTestFieldBytes(1, secretBytes),
      encodeTestFieldBytes(2, utf8ToBytes('BadDigits:u@example.com')),
      encodeTestFieldBytes(3, utf8ToBytes('BadDigits')),
      encodeTestFieldVarint(4, 1),
      encodeTestFieldVarint(5, 1),
      encodeTestFieldVarint(6, 2),
      encodeTestFieldVarint(104, 9),
    ]);
    const badOptionalMetaEntry = concat([
      encodeTestFieldBytes(1, secretBytes),
      encodeTestFieldBytes(2, utf8ToBytes('ValidMeta:u@example.com')),
      encodeTestFieldBytes(3, utf8ToBytes('ValidMeta')),
      encodeTestFieldVarint(4, 1),
      encodeTestFieldVarint(5, 1),
      encodeTestFieldVarint(6, 2),
      encodeTestFieldBytes(102, utf8ToBytes('a'.repeat(65))), // exceeds 64 chars
      encodeTestFieldBytes(103, utf8ToBytes('not-a-hex-color')),
    ]);
    const payload = concat([
      encodeTestFieldBytes(1, badPeriodEntry),
      encodeTestFieldBytes(1, badDigitsEntry),
      encodeTestFieldBytes(1, badOptionalMetaEntry),
    ]);
    const parsed = parseOtpAuthMigrationUri(
      `otpauth-migration://offline?data=${encodeURIComponent(bytesToBase64(payload))}`
    );
    expect(parsed.skipped).toHaveLength(2);
    expect(parsed.skipped[0]?.reason).toBe('Invalid TOTP period');
    expect(parsed.skipped[1]?.reason).toMatch(/Unsupported digit count/i);
    expect(parsed.accounts).toHaveLength(1);
    expect('brandSlug' in parsed.accounts[0]!).toBe(false);
    expect('customColor' in parsed.accounts[0]!).toBe(false);

    // Invalid wire types for fields 100..104 must throw InvalidMigrationUriError
    const badWireCases = [
      encodeTestFieldVarint(100, 1), // display_name expects wireType 2
      encodeTestFieldBytes(101, utf8ToBytes('60')), // period expects wireType 0
      encodeTestFieldVarint(102, 1), // brand_slug expects wireType 2
      encodeTestFieldVarint(103, 1), // custom_color expects wireType 2
      encodeTestFieldBytes(104, utf8ToBytes('7')), // exact_digits expects wireType 0
    ];
    for (const badField of badWireCases) {
      const entry = concat([encodeTestFieldBytes(1, secretBytes), badField]);
      const badUri = `otpauth-migration://offline?data=${encodeURIComponent(
        bytesToBase64(encodeTestFieldBytes(1, entry))
      )}`;
      expect(() => parseOtpAuthMigrationUri(badUri)).toThrow(InvalidMigrationUriError);
    }
  });

  it('rejects malformed URIs, userinfo/path/fragment, bad padding, invalid wire types, and empty payloads', () => {
    const badUris = [
      '',
      'otpauth://totp/Test:a?secret=JBSWY3DPEHPK3PXP',
      'otpauth-migration://wronghost?data=AAAA',
      'otpauth-migration://user@offline?data=AAAA',
      'otpauth-migration://offline/extra?data=AAAA',
      'otpauth-migration://offline?data=AAAA#frag',
      'otpauth-migration://offline',
      'otpauth-migration://offline?data=',
      'otpauth-migration://offline?data=!!!not-base64!!!',
      'otpauth-migration://offline?data=AAAA=', // malformed padding length
      `otpauth-migration://offline?data=${encodeURIComponent(bytesToBase64(Uint8Array.from([0x0b])))}`, // wire type 3
      `otpauth-migration://offline?data=${encodeURIComponent(bytesToBase64(encodeTestFieldVarint(2, 1)))}`, // 0 accounts & 0 skipped
    ];

    for (const uri of badUris) {
      expect(() => parseOtpAuthMigrationUri(uri)).toThrow(InvalidMigrationUriError);
    }
  });

  it('encodes single and multi-batch static QR frames and round-trips via GoogleMigrationBatchAssembler', () => {
    const makeAccounts = (count: number): ExportedAccountRecord[] =>
      Array.from({ length: count }, (_, i) => ({
        displayName: `Service ${i + 1}`,
        issuer: `Service ${i + 1}`,
        accountId: `user${i + 1}@example.com`,
        secret: i % 2 === 0 ? 'JBSWY3DPEHPK3PXP' : 'GEZDGNBVGY3TQOJQ',
        type: 'totp',
        algorithm: 'SHA-1',
        digits: 6,
        period: 30,
      }));

    expect(DEFAULT_MIGRATION_BATCH_ACCOUNT_LIMIT).toBe(10);

    // <= 10 accounts -> 1 batch with positive 31-bit CSPRNG batchId
    const single = encodeMigrationBatches(makeAccounts(10));
    expect(single).toHaveLength(1);
    expect(single[0]).toMatchObject({
      batchIndex: 0,
      batchSize: 1,
      startAccountNumber: 1,
      endAccountNumber: 10,
      accountCount: 10,
    });
    expect(single[0]!.batchId).toBeGreaterThanOrEqual(1);
    expect(single[0]!.batchId).toBeLessThanOrEqual(0x7fffffff);
    expect(isOtpAuthMigrationUri(single[0]!.uri)).toBe(true);

    // 24 accounts -> 3 batches (10, 10, 4) sharing one batchId, round-tripping out of order
    const multiAccounts = makeAccounts(24);
    const multi = encodeMigrationBatches(multiAccounts);
    expect(multi).toHaveLength(3);
    expect(
      multi.map((b) => [
        b.batchIndex,
        b.batchSize,
        b.startAccountNumber,
        b.endAccountNumber,
        b.accountCount,
      ])
    ).toEqual([
      [0, 3, 1, 10, 10],
      [1, 3, 11, 20, 10],
      [2, 3, 21, 24, 4],
    ]);
    const sharedBatchId = multi[0]!.batchId;
    expect(sharedBatchId).toBeGreaterThanOrEqual(1);
    expect(sharedBatchId).toBeLessThanOrEqual(0x7fffffff);
    expect(multi.every((b) => b.batchId === sharedBatchId)).toBe(true);

    const assembler = new GoogleMigrationBatchAssembler();
    expect(assembler.addUri(multi[2]!.uri)).toMatchObject({
      status: 'accepted',
      isComplete: false,
    });
    expect(assembler.addUri(multi[0]!.uri)).toMatchObject({
      status: 'accepted',
      isComplete: false,
    });
    expect(assembler.addUri(multi[1]!.uri)).toMatchObject({
      status: 'accepted',
      isComplete: true,
      totalAccounts: 24,
    });
    expect(assembler.getAccounts().map((a) => a.displayName)).toEqual(
      multiAccounts.map((a) => a.displayName)
    );

    // Custom batchId and maxAccountsPerBatch respected
    const custom = encodeMigrationBatches(makeAccounts(5), { maxAccountsPerBatch: 2, batchId: 42 });
    expect(custom).toHaveLength(3);
    expect(custom.every((b) => b.batchId === 42)).toBe(true);
    expect(custom.map((b) => b.accountCount)).toEqual([2, 2, 1]);

    // Rejections
    expect(() => encodeMigrationBatches([])).toThrow(InvalidMigrationUriError);
    expect(() => encodeMigrationBatches(makeAccounts(2), { maxAccountsPerBatch: 0 })).toThrow(
      InvalidMigrationUriError
    );
    expect(() => encodeMigrationBatches(makeAccounts(2), { maxAccountsPerBatch: -1 })).toThrow(
      InvalidMigrationUriError
    );
    expect(() => encodeMigrationBatches(makeAccounts(2), { maxAccountsPerBatch: 1.5 })).toThrow(
      InvalidMigrationUriError
    );
    expect(() =>
      encodeMigrationBatches(makeAccounts(2), {
        maxAccountsPerBatch: MAX_MIGRATION_ACCOUNTS_PER_BATCH + 1,
      })
    ).toThrow(InvalidMigrationUriError);
    expect(() =>
      encodeMigrationBatches(makeAccounts(MAX_MIGRATION_BATCH_SIZE + 1), {
        maxAccountsPerBatch: 1,
      })
    ).toThrow(InvalidMigrationUriError);
  });

  it('handles arbitrary fuzz payloads without unhandled exceptions', () => {
    fc.assert(
      fc.property(fc.uint8Array({ minLength: 0, maxLength: 128 }), (bytes) => {
        const uri = `otpauth-migration://offline?data=${encodeURIComponent(bytesToBase64(bytes))}`;
        try {
          parseOtpAuthMigrationUri(uri);
        } catch (err) {
          expect(err).toBeInstanceOf(InvalidMigrationUriError);
        }
      }),
      { numRuns: 200 }
    );

    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (str) => {
        try {
          parseOtpAuthMigrationUri(str);
        } catch (err) {
          expect(err).toBeInstanceOf(InvalidMigrationUriError);
        }
      }),
      { numRuns: 200 }
    );
  });
});
