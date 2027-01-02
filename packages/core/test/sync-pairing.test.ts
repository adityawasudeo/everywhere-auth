import { describe, expect, it } from 'vitest';
import {
  SyncPairingError,
  bytesToBase64,
  bytesToBase64Url,
  computePairTokenHash,
  decodePairingUri,
  decryptPairingPayload,
  derivePairingSasCode,
  encodePairingUri,
  encryptPairingPayload,
  generateEphemeralPairingKeyPair,
  generateMasterKey,
  isValidDeviceLabel,
  sanitizeDeviceLabel,
  validateP256PublicKey,
} from '../src/index.js';

describe('ephemeral ECDH P-256 pairing protocol', () => {
  it('completes full host <-> joiner ECDH round-trip with matching 6-digit ECDH-derived SAS code', async () => {
    const pairId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const vaultId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const masterKey = generateMasterKey();

    const host = await generateEphemeralPairingKeyPair();
    const joiner = await generateEphemeralPairingKeyPair();

    const uri = encodePairingUri('https://sync.example.com/', pairId, host.publicKeyRaw);
    expect(uri.startsWith('ewapair1:')).toBe(true);

    const decoded = decodePairingUri(uri);
    expect(decoded.serverUrl).toBe('https://sync.example.com');
    expect(decoded.pairId).toBe(pairId);
    expect(bytesToBase64Url(decoded.pk1)).toBe(bytesToBase64Url(host.publicKeyRaw));

    const hostSas = await derivePairingSasCode({
      privateKey: host.privateKey,
      peerPublicKeyRaw: joiner.publicKeyRaw,
      pairId,
      pk1Raw: host.publicKeyRaw,
      pk2Raw: joiner.publicKeyRaw,
    });
    const joinerSas = await derivePairingSasCode({
      privateKey: joiner.privateKey,
      peerPublicKeyRaw: decoded.pk1,
      pairId,
      pk1Raw: decoded.pk1,
      pk2Raw: joiner.publicKeyRaw,
    });
    expect(hostSas).toMatch(/^\d{6}$/);
    expect(hostSas).toBe(joinerSas);

    // MITM relay substitution resistance: substituting pk_eve changes ECDH shared secret & SAS
    const mitm = await generateEphemeralPairingKeyPair();
    const hostWithMitmSas = await derivePairingSasCode({
      privateKey: host.privateKey,
      peerPublicKeyRaw: mitm.publicKeyRaw,
      pairId,
      pk1Raw: host.publicKeyRaw,
      pk2Raw: mitm.publicKeyRaw,
    });
    expect(hostWithMitmSas).toMatch(/^\d{6}$/);
    expect(hostWithMitmSas).not.toBe(joinerSas);

    const blob = await encryptPairingPayload({
      privateKey: host.privateKey,
      peerPublicKeyRaw: joiner.publicKeyRaw,
      pairId,
      pk1Raw: host.publicKeyRaw,
      pk2Raw: joiner.publicKeyRaw,
      vaultId,
      masterKey,
    });

    const received = await decryptPairingPayload({
      privateKey: joiner.privateKey,
      peerPublicKeyRaw: decoded.pk1,
      pairId,
      pk1Raw: decoded.pk1,
      pk2Raw: joiner.publicKeyRaw,
      ciphertextB64: blob,
    });

    expect(received.vaultId).toBe(vaultId);
    expect(bytesToBase64Url(received.masterKey)).toBe(bytesToBase64Url(masterKey));

    // Wrong private key fails
    await expect(
      decryptPairingPayload({
        privateKey: mitm.privateKey,
        peerPublicKeyRaw: decoded.pk1,
        pairId,
        pk1Raw: decoded.pk1,
        pk2Raw: joiner.publicKeyRaw,
        ciphertextB64: blob,
      })
    ).rejects.toThrow(SyncPairingError);

    // Wrong pairId (AAD mismatch) fails
    await expect(
      decryptPairingPayload({
        privateKey: joiner.privateKey,
        peerPublicKeyRaw: decoded.pk1,
        pairId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        pk1Raw: decoded.pk1,
        pk2Raw: joiner.publicKeyRaw,
        ciphertextB64: blob,
      })
    ).rejects.toThrow(SyncPairingError);

    // Transcript pk2 mismatch (AAD/HKDF binding) fails
    await expect(
      decryptPairingPayload({
        privateKey: joiner.privateKey,
        peerPublicKeyRaw: decoded.pk1,
        pairId,
        pk1Raw: decoded.pk1,
        pk2Raw: mitm.publicKeyRaw,
        ciphertextB64: blob,
      })
    ).rejects.toThrow(SyncPairingError);
  });

  it('rejects malformed pairing URIs, invalid P-256 points, BiDi device labels, and invalid blobs', async () => {
    expect(() => decodePairingUri('wrong:abc')).toThrow(SyncPairingError);
    expect(() => decodePairingUri('ewapair1:')).toThrow(SyncPairingError);
    expect(() => decodePairingUri('ewapair1:not!valid')).toThrow(SyncPairingError);
    expect(() =>
      encodePairingUri(
        'https://sync.example.com',
        '11111111-1111-4111-8111-111111111111',
        new Uint8Array(10)
      )
    ).toThrow(SyncPairingError);

    // Rejects wrong point prefix (0x02 instead of 0x04) and off-curve P-256 bytes
    const wrongPrefix = new Uint8Array(65);
    wrongPrefix[0] = 0x02;
    await expect(validateP256PublicKey(wrongPrefix)).rejects.toThrow(SyncPairingError);

    const offCurve = new Uint8Array(65);
    offCurve[0] = 0x04;
    offCurve.fill(0xff, 1);
    await expect(validateP256PublicKey(offCurve)).rejects.toThrow(SyncPairingError);

    // Device label sanitization blocks control chars and BiDi spoofing
    expect(isValidDeviceLabel('MacBook Pro')).toBe(true);
    expect(isValidDeviceLabel('MacBook\nMatch code: 123456')).toBe(false);
    expect(isValidDeviceLabel('Phone\u202Espoof')).toBe(false);
    expect(sanitizeDeviceLabel('  MacBook\n\u202EPro  ')).toBe('MacBookPro');
    expect(sanitizeDeviceLabel('\u0000\n\t')).toBe('New Device');

    const pairId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const host = await generateEphemeralPairingKeyPair();
    await expect(
      derivePairingSasCode({
        privateKey: host.privateKey,
        peerPublicKeyRaw: new Uint8Array(10),
        pairId,
        pk1Raw: new Uint8Array(10),
        pk2Raw: host.publicKeyRaw,
      })
    ).rejects.toThrow(SyncPairingError);

    const hash = await computePairTokenHash('secret-token');
    expect(hash).toMatch(/^[A-Za-z0-9_-]{43}$/);

    await expect(
      encryptPairingPayload({
        privateKey: host.privateKey,
        peerPublicKeyRaw: host.publicKeyRaw,
        pairId,
        pk1Raw: host.publicKeyRaw,
        pk2Raw: host.publicKeyRaw,
        vaultId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        masterKey: new Uint8Array(16),
      })
    ).rejects.toThrow(SyncPairingError);

    await expect(
      decryptPairingPayload({
        privateKey: host.privateKey,
        peerPublicKeyRaw: host.publicKeyRaw,
        pairId,
        pk1Raw: host.publicKeyRaw,
        pk2Raw: host.publicKeyRaw,
        ciphertextB64: 'bad!!!',
      })
    ).rejects.toThrow(SyncPairingError);
    await expect(
      decryptPairingPayload({
        privateKey: host.privateKey,
        peerPublicKeyRaw: host.publicKeyRaw,
        pairId,
        pk1Raw: host.publicKeyRaw,
        pk2Raw: host.publicKeyRaw,
        ciphertextB64: bytesToBase64(new Uint8Array(4)),
      })
    ).rejects.toThrow(SyncPairingError);
  });
});
