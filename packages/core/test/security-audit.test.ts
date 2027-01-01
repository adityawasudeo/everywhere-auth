import { ControllableTestClock, createMockPlatformAdapter } from '@everywhere-auth/platform';
import { describe, expect, it } from 'vitest';
import {
  ARGON2ID_PARAMS,
  InvalidPassphraseOrCorruptFileError,
  InvalidQrTransferFrameError,
  QrTransferAssembler,
  VEK_STORAGE_KEY,
  VaultCryptoError,
  VaultLockedError,
  VaultService,
  base64ToBytes,
  bytesToBase64,
  bytesToBase64Url,
  bytesToUtf8,
  crc32Hex,
  decodeBase32,
  decodeVaultEnvelope,
  deriveArgon2idKey,
  encodeQrTransferFrames,
  exportVaultToEwa,
  generateTransferCode,
  importVaultFromEwa,
  normalizeTransferCode,
  utf8ToBytes,
} from '../src/index.js';

const CANARY_SECRET_B32 = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const CANARY_EMAIL = 'canary-audit-secret-user@example-audit.invalid';
const CANARY_ISSUER = 'CanaryAuditCorp';
const CANARY_DISPLAY = 'CanaryVaultDisplayName';

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

describe('Phase 1 Security Audit Suite', () => {
  it('guarantees zero plaintext leakage across vault.enc, .ewa export, and all EWA1 QR frames', async () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({ clock });
    const service = new VaultService(adapter);
    await service.initialize();

    await service.addAccount({
      displayName: CANARY_DISPLAY,
      issuer: CANARY_ISSUER,
      accountId: CANARY_EMAIL,
      secret: CANARY_SECRET_B32,
    });

    const vaultEncBytes = await adapter.vaultStorage.readEncryptedVault();
    expect(vaultEncBytes).not.toBeNull();

    const transferCode = generateTransferCode();
    const ewaBytes = await exportVaultToEwa(
      service.listAccounts(),
      normalizeTransferCode(transferCode, true),
      { now: () => clock.now() }
    );
    const frames = encodeQrTransferFrames(ewaBytes, { chunkByteSize: 160 });
    expect(frames.length).toBeGreaterThan(1);

    const secretRaw = decodeBase32(CANARY_SECRET_B32);
    const canaries = [
      CANARY_SECRET_B32,
      CANARY_EMAIL,
      CANARY_ISSUER,
      CANARY_DISPLAY,
      bytesToBase64(secretRaw),
      bytesToBase64Url(secretRaw),
      bytesToHex(secretRaw),
      bytesToBase64(utf8ToBytes(CANARY_EMAIL)),
      bytesToBase64Url(utf8ToBytes(CANARY_EMAIL)),
    ];

    const surfaces = [
      bytesToUtf8(vaultEncBytes!),
      bytesToUtf8(ewaBytes),
      ...frames.map((f) => f.raw),
    ];

    for (const surface of surfaces) {
      for (const canary of canaries) {
        expect(surface.toLowerCase()).not.toContain(canary.toLowerCase());
      }
    }
  }, 15_000);

  it('rejects tampering and KDF downgrade attacks across vault.enc, .ewa, and EWA1 frames', async () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({ clock });
    const service = new VaultService(adapter);
    await service.initialize();
    await service.addAccount({
      displayName: 'TamperTest',
      issuer: 'TamperTest',
      accountId: 'alice@example.com',
      secret: CANARY_SECRET_B32,
    });

    // 1. Tamper vault.enc envelope (vaultId/AAD, cipher.iv, ciphertext, smuggled extra field)
    const rawVaultText = bytesToUtf8((await adapter.vaultStorage.readEncryptedVault())!);
    const vaultEnvelope = JSON.parse(rawVaultText) as {
      vaultId: string;
      cipher: { name: 'AES-256-GCM'; iv: string };
      ciphertext: string;
      [key: string]: unknown;
    };
    const flipFirstByte = (b64: string) => {
      const bytes = base64ToBytes(b64);
      bytes[0] = bytes[0]! ^ 0xff;
      return bytesToBase64(bytes);
    };
    for (const tamperedVault of [
      { ...vaultEnvelope, vaultId: `${vaultEnvelope.vaultId}-tampered` },
      {
        ...vaultEnvelope,
        cipher: { ...vaultEnvelope.cipher, iv: flipFirstByte(vaultEnvelope.cipher.iv) },
      },
      { ...vaultEnvelope, ciphertext: flipFirstByte(vaultEnvelope.ciphertext) },
      { ...vaultEnvelope, aad: 'tampered' },
    ]) {
      await adapter.vaultStorage.writeEncryptedVault(utf8ToBytes(JSON.stringify(tamperedVault)));
      service.lock();
      await expect(service.initialize()).rejects.toThrow(VaultCryptoError);
    }

    // 2. Tamper .ewa KDF params (downgrade) and extra fields
    const passphrase = 'strong-audit-passphrase';
    const ewaBytes = await exportVaultToEwa(
      [
        {
          id: '1',
          displayName: 'TamperTest',
          issuer: 'TamperTest',
          accountId: 'alice@example.com',
          secret: CANARY_SECRET_B32,
          type: 'totp',
          algorithm: 'SHA-1',
          digits: 6,
          period: 30,
          createdAt: '2026-12-31T00:00:00.000Z',
          updatedAt: '2026-12-31T00:00:00.000Z',
          deletedAt: null,
          revision: 1,
        },
      ],
      passphrase,
      clock
    );
    const ewaJson = JSON.parse(bytesToUtf8(ewaBytes)) as {
      kdf: { salt: string; [key: string]: unknown };
      cipher: { iv: string; [key: string]: unknown };
      ciphertext: string;
      [key: string]: unknown;
    };

    const downgradedMemory = structuredClone(ewaJson);
    downgradedMemory.kdf.memoryKiB = 1024;
    await expect(
      importVaultFromEwa(utf8ToBytes(JSON.stringify(downgradedMemory)), passphrase)
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    const downgradedIterations = structuredClone(ewaJson);
    downgradedIterations.kdf.iterations = 1;
    await expect(
      importVaultFromEwa(utf8ToBytes(JSON.stringify(downgradedIterations)), passphrase)
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    const tamperedParallelism = structuredClone(ewaJson);
    tamperedParallelism.kdf.parallelism = 2;
    await expect(
      importVaultFromEwa(utf8ToBytes(JSON.stringify(tamperedParallelism)), passphrase)
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    const tamperedSalt = structuredClone(ewaJson);
    tamperedSalt.kdf.salt = flipFirstByte(tamperedSalt.kdf.salt);
    await expect(
      importVaultFromEwa(utf8ToBytes(JSON.stringify(tamperedSalt)), passphrase)
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    const tamperedIv = structuredClone(ewaJson);
    tamperedIv.cipher.iv = flipFirstByte(tamperedIv.cipher.iv);
    await expect(
      importVaultFromEwa(utf8ToBytes(JSON.stringify(tamperedIv)), passphrase)
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    const tamperedCiphertext = structuredClone(ewaJson);
    tamperedCiphertext.ciphertext = flipFirstByte(tamperedCiphertext.ciphertext);
    await expect(
      importVaultFromEwa(utf8ToBytes(JSON.stringify(tamperedCiphertext)), passphrase)
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    const extraField = { ...ewaJson, smuggled: true };
    await expect(
      importVaultFromEwa(utf8ToBytes(JSON.stringify(extraField)), passphrase)
    ).rejects.toThrow(InvalidPassphraseOrCorruptFileError);

    // 3. Forged valid CRC over tampered EWA1 ciphertext MUST still fail AEAD authentication
    const frames = encodeQrTransferFrames(ewaBytes, { chunkByteSize: 600 });
    const frame0 = frames[0]!;
    const mutatedChunk = new Uint8Array(frame0.chunk);
    // Flip a byte inside the first chunk so the payload definitely differs
    mutatedChunk[mutatedChunk.byteLength - 1] = mutatedChunk[mutatedChunk.byteLength - 1]! ^ 0x01;
    const mutatedChunkB64 = bytesToBase64Url(mutatedChunk);
    const forgedCrc = crc32Hex(
      utf8ToBytes(`${frame0.sessionId}|${frame0.index}/${frame0.total}|${mutatedChunkB64}`)
    );
    const forgedFrame = `EWA1|${frame0.sessionId}|${frame0.index}/${frame0.total}|${forgedCrc}|${mutatedChunkB64}`;

    // Single-bit flip without forging CRC fails immediately at CRC check
    const flipped = `${frame0.raw.slice(0, -1)}${frame0.raw.endsWith('A') ? 'B' : 'A'}`;
    const badAssembler = new QrTransferAssembler();
    expect(() => badAssembler.addFrame(flipped)).toThrow(InvalidQrTransferFrameError);

    // Forged CRC passes frame parser but MUST fail AES-GCM auth on importVaultFromEwa
    const forgedAssembler = new QrTransferAssembler();
    forgedAssembler.addFrame(forgedFrame);
    for (let i = 1; i < frames.length; i += 1) {
      forgedAssembler.addFrame(frames[i]!.raw);
    }
    await expect(importVaultFromEwa(forgedAssembler.assemble(), passphrase)).rejects.toThrow(
      InvalidPassphraseOrCorruptFileError
    );
  }, 20_000);

  it('locks fixed Argon2id parameters, verifies determinism, and completes within timing budget', async () => {
    expect(ARGON2ID_PARAMS).toEqual({
      memoryKiB: 65536,
      iterations: 3,
      parallelism: 1,
      hashLength: 32,
    });

    const salt = new Uint8Array(16).fill(0x42);
    const start = performance.now();
    const key1 = await deriveArgon2idKey('audit-deterministic-passphrase', salt);
    const elapsedMs = performance.now() - start;
    const key2 = await deriveArgon2idKey('audit-deterministic-passphrase', salt);

    expect(key1).toEqual(key2);
    expect(key1.byteLength).toBe(32);
    expect(elapsedMs).toBeLessThan(5000);
  }, 15_000);

  it('enforces lock refusal, tombstone secret scrubbing, and assembler zeroization', async () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({ clock });
    const service = new VaultService(adapter);
    await service.initialize();

    const created = await service.addAccount({
      displayName: 'Ephemeral',
      issuer: 'Ephemeral',
      accountId: 'user@example.com',
      secret: CANARY_SECRET_B32,
    });

    await service.deleteAccount(created.id);
    expect(service.listAccounts()).toHaveLength(0);

    // Decrypt persisted vault.enc and verify tombstone has empty scrubbed secret
    const vekB64 = await adapter.secureStorage.getSecret(VEK_STORAGE_KEY);
    const encVault = await adapter.vaultStorage.readEncryptedVault();
    expect(vekB64).not.toBeNull();
    expect(encVault).not.toBeNull();
    const decodedVault = await decodeVaultEnvelope(encVault!, base64ToBytes(vekB64!));
    const tombstone = decodedVault.accounts.find((a) => a.id === created.id);
    expect(tombstone).toBeDefined();
    expect(tombstone?.deletedAt).not.toBeNull();
    expect(tombstone?.secret).toBe('');
    expect(JSON.stringify(decodedVault)).not.toContain(CANARY_SECRET_B32);

    service.lock();
    expect(() => service.listAccounts()).toThrow(VaultLockedError);

    const assembler = new QrTransferAssembler();
    const frames = encodeQrTransferFrames(new Uint8Array(128).fill(0x7f), { chunkByteSize: 64 });
    assembler.addFrame(frames[0]!.raw);
    const internalChunks = (assembler as unknown as { chunks: Map<number, Uint8Array> }).chunks;
    const bufferedChunk = internalChunks.get(1);
    expect(bufferedChunk).toBeDefined();
    expect(Array.from(bufferedChunk!).some((b) => b !== 0)).toBe(true);

    assembler.zeroize();
    expect(Array.from(bufferedChunk!).every((b) => b === 0)).toBe(true);
    expect(assembler.getProgress().receivedCount).toBe(0);
  });
});
