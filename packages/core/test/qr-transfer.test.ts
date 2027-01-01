import { ControllableTestClock } from '@everywhere-auth/platform';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  InvalidQrTransferFrameError,
  MAX_QR_FRAME_LENGTH,
  MAX_QR_TRANSFER_BYTES,
  MAX_QR_TRANSFER_FRAMES,
  QrTransferAssembler,
  TRANSFER_CODE_ALPHABET,
  VaultCryptoError,
  base64UrlToBytes,
  bytesToBase64Url,
  crc32Hex,
  encodeQrTransferFrames,
  exportVaultToEwa,
  generateTransferCode,
  importVaultFromEwa,
  isQrTransferFrame,
  normalizeTransferCode,
  parseQrTransferFrame,
  utf8ToBytes,
  type AccountRecord,
} from '../src/index.js';

function makeAccount(index: number): AccountRecord {
  const ts = '2026-12-31T00:00:00.000Z';
  return {
    id: `acc-${index}`,
    displayName: `Service ${index}`,
    issuer: `Issuer ${index}`,
    accountId: `user${index}@example.com`,
    secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
    type: 'totp',
    algorithm: 'SHA-1',
    digits: 6,
    period: 30,
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
    revision: 1,
  };
}

describe('QR transfer framing & transfer codes', () => {
  it('generates unambiguous 12-char CSPRNG transfer codes with XXXX-XXXX-XXXX format', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const code = generateTransferCode();
      expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
      const rawChars = code.replace(/-/g, '');
      for (const ch of rawChars) {
        expect(TRANSFER_CODE_ALPHABET).toContain(ch);
      }
      seen.add(code);
    }
    expect(seen.size).toBe(50);
  });

  it('normalizes auto-generated codes and preserves custom passphrases verbatim', () => {
    expect(normalizeTransferCode('ab23 - cd45 ef67', true)).toBe('AB23CD45EF67');
    expect(normalizeTransferCode('  My Custom-Pass 123! ', false)).toBe('  My Custom-Pass 123! ');
  });

  it('detects EWA1| transfer frame prefixes accurately', () => {
    expect(isQrTransferFrame('EWA1|abcdef01|1/1|00000000|AAAA')).toBe(true);
    expect(isQrTransferFrame('  EWA1|abcdef01|1/1|00000000|AAAA  ')).toBe(true);
    expect(isQrTransferFrame('EWA2|abcdef01|1/1|00000000|AAAA')).toBe(false);
    expect(isQrTransferFrame('otpauth-migration://offline?data=AAAA')).toBe(false);
  });

  it('computes standard IEEE 802.3 CRC-32 check vector', () => {
    expect(crc32Hex(utf8ToBytes('123456789'))).toBe('cbf43926');
  });

  it('round-trips single-frame and multi-frame real Argon2id + AES-256-GCM .ewa payloads', async () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    const code = generateTransferCode();
    const normalized = normalizeTransferCode(code, true);

    // Small vault -> single frame (at 600B chunk size, 1-account .ewa may take 1-2 frames; verify explicit 1-frame payload too)
    const oneFrame = encodeQrTransferFrames(new Uint8Array(200).fill(0x2a), { chunkByteSize: 600 });
    expect(oneFrame).toHaveLength(1);

    const smallEwa = await exportVaultToEwa([makeAccount(1)], normalized, clock);
    const smallFrames = encodeQrTransferFrames(smallEwa, { chunkByteSize: 600 });
    expect(smallFrames.length).toBeGreaterThanOrEqual(1);

    const smallAssembler = new QrTransferAssembler();
    for (const f of smallFrames) {
      const res = smallAssembler.addFrame(f.raw);
      expect(res.status).toBe('accepted');
    }
    expect(smallAssembler.getProgress().isComplete).toBe(true);
    const smallDecoded = await importVaultFromEwa(smallAssembler.assemble(), normalized);
    expect(smallDecoded.accounts).toHaveLength(1);
    expect(smallDecoded.accounts[0]?.displayName).toBe('Service 1');

    // Large vault -> 10+ frames, assembled out of order with duplicates
    const manyAccounts = Array.from({ length: 12 }, (_, i) => makeAccount(i + 1));
    const largeEwa = await exportVaultToEwa(manyAccounts, normalized, clock);
    const largeFrames = encodeQrTransferFrames(largeEwa, { chunkByteSize: 200 });
    expect(largeFrames.length).toBeGreaterThanOrEqual(10);

    const assembler = new QrTransferAssembler();
    const reversed = [...largeFrames].reverse();
    for (const f of reversed) {
      expect(assembler.addFrame(f.raw).status).toBe('accepted');
    }
    // Duplicate idempotent check
    expect(assembler.addFrame(largeFrames[0]!.raw).status).toBe('duplicate');
    expect(assembler.getProgress().isComplete).toBe(true);

    const reassembled = assembler.assemble();
    expect(reassembled).toEqual(largeEwa);
    const largeDecoded = await importVaultFromEwa(reassembled, normalized);
    expect(largeDecoded.accounts).toHaveLength(12);
  }, 20_000);

  it('rejects CRC tampering, conflicting duplicates, session mismatch, and invalid bounds', () => {
    const payload = new Uint8Array(400).fill(0x5a);
    const frames = encodeQrTransferFrames(payload, { chunkByteSize: 150, sessionId: 'deadbeef' });
    expect(frames).toHaveLength(3);

    // Flip one character in checksum, sessionId, index/total, and chunk payload
    const badCrc = frames[0]!.raw.replace(frames[0]!.checksum, '00000000');
    expect(() => parseQrTransferFrame(badCrc)).toThrow(InvalidQrTransferFrameError);

    const badSession = frames[0]!.raw.replace('deadbeef', 'deadbeee');
    expect(() => parseQrTransferFrame(badSession)).toThrow(InvalidQrTransferFrameError);

    const badIndex = frames[0]!.raw.replace('|1/3|', '|2/3|');
    expect(() => parseQrTransferFrame(badIndex)).toThrow(InvalidQrTransferFrameError);

    const badPayload = `${frames[0]!.raw.slice(0, -1)}${frames[0]!.raw.endsWith('A') ? 'B' : 'A'}`;
    expect(() => parseQrTransferFrame(badPayload)).toThrow(InvalidQrTransferFrameError);

    // Oversized raw frame rejected before decoding
    const oversizedFrame = `EWA1|deadbeef|1/1|00000000|${'A'.repeat(MAX_QR_FRAME_LENGTH)}`;
    expect(() => parseQrTransferFrame(oversizedFrame)).toThrow(InvalidQrTransferFrameError);

    // Session mismatch
    const otherSessionFrames = encodeQrTransferFrames(payload, {
      chunkByteSize: 150,
      sessionId: 'cafebabe',
    });
    const assembler = new QrTransferAssembler();
    expect(assembler.addFrame(frames[0]!.raw).status).toBe('accepted');
    expect(assembler.addFrame(otherSessionFrames[1]!.raw).status).toBe('session_mismatch');

    // Conflicting duplicate frame (valid CRC, different payload bytes, same session/index/total)
    const mutatedPayload = new Uint8Array(400).fill(0x33);
    const conflictingFrames = encodeQrTransferFrames(mutatedPayload, {
      chunkByteSize: 150,
      sessionId: 'deadbeef',
    });
    expect(() => assembler.addFrame(conflictingFrames[0]!.raw)).toThrow(
      InvalidQrTransferFrameError
    );

    // Incomplete assemble
    expect(() => assembler.assemble()).toThrow(InvalidQrTransferFrameError);

    // Bounds enforcement
    expect(() => encodeQrTransferFrames(new Uint8Array(0))).toThrow(InvalidQrTransferFrameError);
    expect(() => encodeQrTransferFrames(new Uint8Array(MAX_QR_TRANSFER_BYTES + 1))).toThrow(
      InvalidQrTransferFrameError
    );
    expect(() =>
      encodeQrTransferFrames(new Uint8Array(MAX_QR_TRANSFER_FRAMES * 64 + 1), { chunkByteSize: 64 })
    ).toThrow(InvalidQrTransferFrameError);
  });

  it('zeroizes buffered chunk byte arrays in place and resets progress', () => {
    const payload = new Uint8Array(200).fill(0xab);
    const frames = encodeQrTransferFrames(payload, { chunkByteSize: 100 });
    const assembler = new QrTransferAssembler();
    assembler.addFrame(frames[0]!.raw);

    const internalChunks = (assembler as unknown as { chunks: Map<number, Uint8Array> }).chunks;
    const bufferedChunk = internalChunks.get(1);
    expect(bufferedChunk).toBeDefined();
    expect(Array.from(bufferedChunk!).some((b) => b !== 0)).toBe(true);

    const progressBefore = assembler.getProgress();
    expect(progressBefore.receivedCount).toBe(1);

    assembler.zeroize();
    expect(Array.from(bufferedChunk!).every((b) => b === 0)).toBe(true);
    expect(assembler.getProgress()).toEqual({
      sessionId: null,
      total: 0,
      receivedIndices: [],
      receivedCount: 0,
      isComplete: false,
    });
    expect(() => assembler.assemble()).toThrow(InvalidQrTransferFrameError);
  });

  it('round-trips Base64URL and handles fuzz inputs safely', () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 128 }), (bytes) => {
        const encoded = bytesToBase64Url(bytes);
        expect(encoded).toMatch(/^[A-Za-z0-9_-]*$/);
        expect(base64UrlToBytes(encoded)).toEqual(bytes);
      }),
      { numRuns: 200 }
    );

    fc.assert(
      fc.property(fc.string({ maxLength: 200 }), (str) => {
        try {
          parseQrTransferFrame(str);
        } catch (err) {
          expect(err).toBeInstanceOf(InvalidQrTransferFrameError);
        }
      }),
      { numRuns: 200 }
    );

    fc.assert(
      fc.property(fc.string({ maxLength: 100 }), (str) => {
        try {
          base64UrlToBytes(str);
        } catch (err) {
          expect(err).toBeInstanceOf(VaultCryptoError);
        }
      }),
      { numRuns: 200 }
    );
  });
});
