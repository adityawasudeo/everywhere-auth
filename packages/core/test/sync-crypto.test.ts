import { describe, expect, it } from 'vitest';
import {
  HEADER_AUTH_KEY,
  HEADER_NONCE,
  HEADER_SIGNATURE,
  HEADER_TIMESTAMP,
  InvalidRecoveryKeyError,
  VaultCryptoError,
  base64ToBytes,
  bytesToBase64,
  bytesToBase64Url,
  computeAuthVerifier,
  decodeRecoveryKey,
  decryptSyncRecord,
  deriveSyncKeys,
  encodeRecoveryKey,
  encryptSyncRecord,
  generateMasterKey,
  normalizeSyncServerUrl,
  padPlaintext,
  signSyncRequest,
  unpadPlaintext,
  utf8ToBytes,
  verifySyncRequestSignature,
  type AccountRecord,
} from '../src/index.js';

function makeAccount(overrides: Partial<AccountRecord> = {}): AccountRecord {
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

describe('sync key hierarchy & recovery key codec', () => {
  it('derives distinct domain-separated vaultKey and authKey from MasterKey', async () => {
    const mk = generateMasterKey();
    expect(mk.byteLength).toBe(32);

    const k1 = await deriveSyncKeys(mk);
    expect(k1.vaultKey.byteLength).toBe(32);
    expect(k1.authKey.byteLength).toBe(32);
    expect(bytesToBase64Url(k1.vaultKey)).not.toBe(bytesToBase64Url(k1.authKey));

    // Flipping 1 bit changes both keys
    const mkFlipped = new Uint8Array(mk);
    mkFlipped[0] = (mkFlipped[0] ?? 0) ^ 1;
    const k2 = await deriveSyncKeys(mkFlipped);
    expect(bytesToBase64Url(k2.vaultKey)).not.toBe(bytesToBase64Url(k1.vaultKey));
    expect(bytesToBase64Url(k2.authKey)).not.toBe(bytesToBase64Url(k1.authKey));

    const verifier = await computeAuthVerifier(k1.authKey);
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(verifier).not.toBe(bytesToBase64Url(k1.authKey));
  });

  it('rejects invalid key lengths and non-UUID vaultId', async () => {
    await expect(deriveSyncKeys(new Uint8Array(16))).rejects.toThrow(VaultCryptoError);
    await expect(computeAuthVerifier(new Uint8Array(16))).rejects.toThrow(VaultCryptoError);
    expect(() =>
      encodeRecoveryKey(
        'https://sync.example.com',
        '11111111-1111-4111-8111-111111111111',
        new Uint8Array(16)
      )
    ).toThrow(InvalidRecoveryKeyError);
    expect(() =>
      encodeRecoveryKey('https://sync.example.com', 'not-a-uuid', generateMasterKey())
    ).toThrow(InvalidRecoveryKeyError);
  });

  it('normalizes valid HTTPS and loopback HTTP origins and rejects insecure/subpath/oversized URLs', () => {
    expect(normalizeSyncServerUrl('https://sync.example.com/')).toBe('https://sync.example.com');
    expect(normalizeSyncServerUrl('https://SYNC.EXAMPLE.COM:8443/')).toBe(
      'https://sync.example.com:8443'
    );
    expect(normalizeSyncServerUrl('http://127.0.0.1:8787/')).toBe('http://127.0.0.1:8787');
    expect(normalizeSyncServerUrl('http://localhost:8787')).toBe('http://localhost:8787');
    expect(normalizeSyncServerUrl('http://[::1]:8787')).toBe('http://[::1]:8787');

    expect(() => normalizeSyncServerUrl('')).toThrow(InvalidRecoveryKeyError);
    expect(() => normalizeSyncServerUrl('not-a-url')).toThrow(InvalidRecoveryKeyError);
    expect(() => normalizeSyncServerUrl('http://sync.example.com')).toThrow(
      InvalidRecoveryKeyError
    );
    expect(() => normalizeSyncServerUrl('ftp://sync.example.com')).toThrow(InvalidRecoveryKeyError);
    expect(() => normalizeSyncServerUrl('https://user:pass@sync.example.com')).toThrow(
      InvalidRecoveryKeyError
    );
    expect(() => normalizeSyncServerUrl('https://sync.example.com/subpath')).toThrow(
      InvalidRecoveryKeyError
    );
    expect(() => normalizeSyncServerUrl('https://sync.example.com?foo=bar')).toThrow(
      InvalidRecoveryKeyError
    );
    expect(() => normalizeSyncServerUrl('https://sync.example.com#frag')).toThrow(
      InvalidRecoveryKeyError
    );
    expect(() => normalizeSyncServerUrl(`https://${'a'.repeat(510)}.com`)).toThrow(
      InvalidRecoveryKeyError
    );
  });

  it('round-trips recovery keys and rejects malformed strings', () => {
    const mk = generateMasterKey();
    const vaultId = '22222222-2222-4222-8222-222222222222';
    const encoded = encodeRecoveryKey('https://sync.example.com/', vaultId, mk);
    expect(encoded.startsWith('ewa-sync-v1:')).toBe(true);

    const decoded = decodeRecoveryKey(`  ${encoded}  `);
    expect(decoded.serverUrl).toBe('https://sync.example.com');
    expect(decoded.vaultId).toBe(vaultId);
    expect(bytesToBase64Url(decoded.masterKey)).toBe(bytesToBase64Url(mk));

    expect(() => decodeRecoveryKey('bad-prefix:abc')).toThrow(InvalidRecoveryKeyError);
    expect(() => decodeRecoveryKey('ewa-sync-v1:')).toThrow(InvalidRecoveryKeyError);
    expect(() => decodeRecoveryKey('ewa-sync-v1:not!valid')).toThrow(InvalidRecoveryKeyError);

    const badSchema = `ewa-sync-v1:${bytesToBase64Url(utf8ToBytes(JSON.stringify({ s: 'x' })))}`;
    expect(() => decodeRecoveryKey(badSchema)).toThrow(InvalidRecoveryKeyError);

    const badKeyLen = `ewa-sync-v1:${bytesToBase64Url(
      utf8ToBytes(
        JSON.stringify({
          s: 'https://sync.example.com',
          v: vaultId,
          k: bytesToBase64Url(new Uint8Array(31)),
        })
      )
    )}`;
    expect(() => decodeRecoveryKey(badKeyLen)).toThrow(InvalidRecoveryKeyError);
  });
});

describe('512-byte padded AES-256-GCM record codec', () => {
  it('pads active records and tombstones into identical 512-byte ciphertext lengths', async () => {
    const mk = generateMasterKey();
    const { vaultKey } = await deriveSyncKeys(mk);
    const vaultId = '33333333-3333-4333-8333-333333333333';

    const active = makeAccount({
      displayName: 'Amazon Web Services Production Root Account',
      issuer: 'Amazon Web Services',
      accountId: 'security-admin@enterprise.example.com',
    });
    const tombstone = makeAccount({
      displayName: 'X',
      issuer: '',
      accountId: '',
      secret: '',
      deletedAt: '2026-01-02T00:00:00.000Z',
      revision: 2,
    });

    const activeCt = await encryptSyncRecord(vaultKey, vaultId, active);
    const tombCt = await encryptSyncRecord(vaultKey, vaultId, tombstone);

    expect(base64ToBytes(activeCt).byteLength).toBe(12 + 512 + 16);
    expect(base64ToBytes(tombCt).byteLength).toBe(12 + 512 + 16);
    expect(activeCt.length).toBe(tombCt.length);

    const decActive = await decryptSyncRecord(
      vaultKey,
      vaultId,
      active.id,
      active.revision,
      activeCt
    );
    const decTomb = await decryptSyncRecord(
      vaultKey,
      vaultId,
      tombstone.id,
      tombstone.revision,
      tombCt
    );
    expect(decActive).toEqual(active);
    expect(decTomb.deletedAt).toBe(tombstone.deletedAt);
    expect(decTomb.secret).toBe('');
  });

  it('rejects AAD tampering, delimiter injection, non-minimal buckets, and invalid Base64', async () => {
    const mk = generateMasterKey();
    const { vaultKey } = await deriveSyncKeys(mk);
    const vaultId = '44444444-4444-4444-8444-444444444444';
    const rec = makeAccount();
    const ct = await encryptSyncRecord(vaultKey, vaultId, rec);

    await expect(
      decryptSyncRecord(vaultKey, 'wrong-vault', rec.id, rec.revision, ct)
    ).rejects.toThrow(VaultCryptoError);
    await expect(
      decryptSyncRecord(vaultKey, 'bad|vault', rec.id, rec.revision, ct)
    ).rejects.toThrow(VaultCryptoError);
    await expect(
      decryptSyncRecord(vaultKey, vaultId, 'wrong-id', rec.revision, ct)
    ).rejects.toThrow(VaultCryptoError);
    await expect(
      decryptSyncRecord(vaultKey, vaultId, rec.id, rec.revision + 1, ct)
    ).rejects.toThrow(VaultCryptoError);
    await expect(
      decryptSyncRecord(vaultKey, vaultId, rec.id, rec.revision, bytesToBase64(new Uint8Array(10)))
    ).rejects.toThrow(VaultCryptoError);
    // Rejects whitespace in Base64 ciphertext
    await expect(
      decryptSyncRecord(vaultKey, vaultId, rec.id, rec.revision, ` ${ct} `)
    ).rejects.toThrow(VaultCryptoError);

    expect(() => padPlaintext(new Uint8Array(9000))).toThrow(VaultCryptoError);
    expect(() => unpadPlaintext(new Uint8Array(100))).toThrow(VaultCryptoError);

    const badLenFrame = new Uint8Array(512);
    new DataView(badLenFrame.buffer).setUint32(0, 600, false);
    expect(() => unpadPlaintext(badLenFrame)).toThrow(VaultCryptoError);

    // Non-minimal bucket (1024 bytes for a 10-byte payload)
    const oversizedBucket = new Uint8Array(1024);
    new DataView(oversizedBucket.buffer).setUint32(0, 10, false);
    expect(() => unpadPlaintext(oversizedBucket)).toThrow(VaultCryptoError);
  });
});

describe('HMAC-SHA256 request signer', () => {
  it('signs and verifies canonical requests and rejects tampering or bad key/nonce', async () => {
    const mk = generateMasterKey();
    const { authKey } = await deriveSyncKeys(mk);
    const verifier = await computeAuthVerifier(authKey);
    const body = JSON.stringify({ hello: 'world' });

    await expect(
      signSyncRequest({
        authKey: new Uint8Array(16),
        method: 'POST',
        path: '/v1/vaults/abc/sync',
        body,
        timestampMs: 1_700_000_000_000,
      })
    ).rejects.toThrow(VaultCryptoError);

    await expect(
      signSyncRequest({
        authKey,
        method: 'POST',
        path: '/v1/vaults/abc/sync',
        body,
        timestampMs: 1_700_000_000_000,
        nonce: 'bad\nnonce',
      })
    ).rejects.toThrow(VaultCryptoError);

    const headers = await signSyncRequest({
      authKey,
      method: 'POST',
      path: '/v1/vaults/abc/sync',
      body,
      timestampMs: 1_700_000_000_000,
    });

    const ok = await verifySyncRequestSignature({
      method: 'POST',
      path: '/v1/vaults/abc/sync',
      bodyBytes: utf8ToBytes(body),
      authKeyHeader: headers[HEADER_AUTH_KEY],
      timestampHeader: headers[HEADER_TIMESTAMP],
      nonceHeader: headers[HEADER_NONCE],
      signatureHeader: headers[HEADER_SIGNATURE],
      storedAuthVerifier: verifier,
    });
    expect(ok).toBe(true);

    // Tampered body
    expect(
      await verifySyncRequestSignature({
        method: 'POST',
        path: '/v1/vaults/abc/sync',
        bodyBytes: utf8ToBytes('{"hello":"tampered"}'),
        authKeyHeader: headers[HEADER_AUTH_KEY],
        timestampHeader: headers[HEADER_TIMESTAMP],
        nonceHeader: headers[HEADER_NONCE],
        signatureHeader: headers[HEADER_SIGNATURE],
        storedAuthVerifier: verifier,
      })
    ).toBe(false);

    // Tampered path
    expect(
      await verifySyncRequestSignature({
        method: 'POST',
        path: '/v1/vaults/other/sync',
        bodyBytes: utf8ToBytes(body),
        authKeyHeader: headers[HEADER_AUTH_KEY],
        timestampHeader: headers[HEADER_TIMESTAMP],
        nonceHeader: headers[HEADER_NONCE],
        signatureHeader: headers[HEADER_SIGNATURE],
        storedAuthVerifier: verifier,
      })
    ).toBe(false);

    // Invalid nonce charset
    expect(
      await verifySyncRequestSignature({
        method: 'POST',
        path: '/v1/vaults/abc/sync',
        bodyBytes: utf8ToBytes(body),
        authKeyHeader: headers[HEADER_AUTH_KEY],
        timestampHeader: headers[HEADER_TIMESTAMP],
        nonceHeader: 'invalid!nonce!with!bangs',
        signatureHeader: headers[HEADER_SIGNATURE],
        storedAuthVerifier: verifier,
      })
    ).toBe(false);

    // Malformed authKey
    expect(
      await verifySyncRequestSignature({
        method: 'POST',
        path: '/v1/vaults/abc/sync',
        bodyBytes: utf8ToBytes(body),
        authKeyHeader: 'bad!!!',
        timestampHeader: headers[HEADER_TIMESTAMP],
        nonceHeader: headers[HEADER_NONCE],
        signatureHeader: headers[HEADER_SIGNATURE],
        storedAuthVerifier: verifier,
      })
    ).toBe(false);

    // Wrong verifier
    const otherKeys = await deriveSyncKeys(generateMasterKey());
    const otherVerifier = await computeAuthVerifier(otherKeys.authKey);
    expect(
      await verifySyncRequestSignature({
        method: 'POST',
        path: '/v1/vaults/abc/sync',
        bodyBytes: utf8ToBytes(body),
        authKeyHeader: headers[HEADER_AUTH_KEY],
        timestampHeader: headers[HEADER_TIMESTAMP],
        nonceHeader: headers[HEADER_NONCE],
        signatureHeader: headers[HEADER_SIGNATURE],
        storedAuthVerifier: otherVerifier,
      })
    ).toBe(false);

    // Wrong key length
    expect(
      await verifySyncRequestSignature({
        method: 'POST',
        path: '/v1/vaults/abc/sync',
        bodyBytes: utf8ToBytes(body),
        authKeyHeader: bytesToBase64Url(new Uint8Array(10)),
        timestampHeader: headers[HEADER_TIMESTAMP],
        nonceHeader: headers[HEADER_NONCE],
        signatureHeader: headers[HEADER_SIGNATURE],
        storedAuthVerifier: verifier,
      })
    ).toBe(false);
  });
});
