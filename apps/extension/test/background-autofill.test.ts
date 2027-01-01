import { describe, expect, it } from 'vitest';
import {
  bytesToBase64,
  decodeVaultEnvelope,
  encodeVaultEnvelope,
  generateTotp,
  type VaultPayloadV1,
} from '@everywhere-auth/core';
import {
  RAW_VEK_STORAGE_KEY,
  SESSION_VEK_STORAGE_KEY,
  VAULT_ENC_STORAGE_KEY,
  WRAPPED_VEK_STORAGE_KEY,
  handleProbe2fa,
  handleRequestFillCode,
  type BackgroundStorageLike,
} from '../src/background.js';

const RFC_6238_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const T_59S_MS = 59_000;

function createInMemoryBgStorage(): {
  storage: BackgroundStorageLike;
  localMap: Map<string, unknown>;
  sessionMap: Map<string, unknown>;
} {
  const localMap = new Map<string, unknown>();
  const sessionMap = new Map<string, unknown>();

  const storage: BackgroundStorageLike = {
    local: {
      async get(keys) {
        if (typeof keys === 'string') {
          return localMap.has(keys) ? { [keys]: localMap.get(keys) } : {};
        }
        if (Array.isArray(keys)) {
          const out: Record<string, unknown> = {};
          for (const k of keys) {
            if (localMap.has(k)) out[k] = localMap.get(k);
          }
          return out;
        }
        return Object.fromEntries(localMap.entries());
      },
      async set(items) {
        for (const [k, v] of Object.entries(items)) {
          localMap.set(k, v);
        }
      },
    },
    session: {
      async get(keys) {
        if (typeof keys === 'string') {
          return sessionMap.has(keys) ? { [keys]: sessionMap.get(keys) } : {};
        }
        if (Array.isArray(keys)) {
          const out: Record<string, unknown> = {};
          for (const k of keys) {
            if (sessionMap.has(k)) out[k] = sessionMap.get(k);
          }
          return out;
        }
        return Object.fromEntries(sessionMap.entries());
      },
      async clear() {
        sessionMap.clear();
      },
    },
  };

  return { storage, localMap, sessionMap };
}

function makeSamplePayload(): VaultPayloadV1 {
  return {
    schemaVersion: 1,
    vaultId: '11111111-1111-4111-8111-111111111111',
    accounts: [
      {
        id: 'gh-1',
        displayName: 'GitHub Work',
        issuer: 'GitHub',
        accountId: 'alice@example.com',
        secret: RFC_6238_SECRET,
        type: 'totp',
        algorithm: 'SHA-1',
        digits: 6,
        period: 30,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        deletedAt: null,
        revision: 1,
      },
      {
        id: 'hotp-1',
        displayName: 'GitHub HOTP',
        issuer: 'GitHub',
        accountId: 'bob@example.com',
        secret: RFC_6238_SECRET,
        type: 'hotp',
        algorithm: 'SHA-1',
        digits: 6,
        period: 30,
        counter: 0,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        deletedAt: null,
        revision: 1,
      },
      {
        id: 'cf-1',
        displayName: 'Cloudflare',
        issuer: 'Cloudflare',
        accountId: 'ops@example.com',
        secret: RFC_6238_SECRET,
        type: 'totp',
        algorithm: 'SHA-1',
        digits: 6,
        period: 30,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        deletedAt: null,
        revision: 1,
      },
    ],
  };
}

describe('background-autofill', () => {
  it('probe returns zero secrets/codes, rejects non-top-frame, and detects locked passphrase vault', async () => {
    const { storage, localMap, sessionMap } = createInMemoryBgStorage();
    const vek = crypto.getRandomValues(new Uint8Array(32));
    const encrypted = await encodeVaultEnvelope(makeSamplePayload(), vek);
    localMap.set(VAULT_ENC_STORAGE_KEY, bytesToBase64(encrypted));
    localMap.set(RAW_VEK_STORAGE_KEY, bytesToBase64(vek));

    const sender = {
      id: 'ext-id',
      frameId: 0,
      tab: { url: 'https://github.com/login', windowId: 1 },
    } as chrome.runtime.MessageSender;

    const probe = await handleProbe2fa({ hints: ['bob@example.com'] }, sender, {
      extensionId: 'ext-id',
      storage,
      nowMs: () => T_59S_MS,
    });

    expect(probe.locked).toBe(false);
    expect(probe.hostname).toBe('github.com');
    expect(probe.matches.map((m) => m.id)).toEqual(['hotp-1', 'gh-1']);
    expect(probe.matches[0]?.exactMatch).toBe(true);
    const serialized = JSON.stringify(probe);
    expect(serialized).not.toContain(RFC_6238_SECRET);
    expect(serialized).not.toContain('287082');

    // Non-top-frame rejected
    const iframeProbe = await handleProbe2fa(
      { hints: [] },
      { ...sender, frameId: 2 },
      { extensionId: 'ext-id', storage }
    );
    expect(iframeProbe.matches).toEqual([]);

    // Locked passphrase vault returns locked: true
    localMap.delete(RAW_VEK_STORAGE_KEY);
    localMap.set(WRAPPED_VEK_STORAGE_KEY, 'wrapped-placeholder');
    sessionMap.clear();
    const lockedProbe = await handleProbe2fa({ hints: [] }, sender, {
      extensionId: 'ext-id',
      storage,
    });
    expect(lockedProbe).toEqual({ locked: true, hostname: 'github.com', matches: [] });
  });

  it('requestFillCode verifies authoritative domain match, returns TOTP, and persists HOTP counter', async () => {
    const { storage, localMap } = createInMemoryBgStorage();
    const vek = crypto.getRandomValues(new Uint8Array(32));
    const encrypted = await encodeVaultEnvelope(makeSamplePayload(), vek);
    localMap.set(VAULT_ENC_STORAGE_KEY, bytesToBase64(encrypted));
    localMap.set(RAW_VEK_STORAGE_KEY, bytesToBase64(vek));

    const sender = {
      id: 'ext-id',
      frameId: 0,
      tab: { url: 'https://github.com/sessions/two-factor', windowId: 1 },
    } as chrome.runtime.MessageSender;

    // Cross-domain account ID must be rejected
    const rejected = await handleRequestFillCode({ accountId: 'cf-1' }, sender, {
      extensionId: 'ext-id',
      storage,
      nowMs: () => T_59S_MS,
    });
    expect(rejected.ok).toBe(false);

    // Matching TOTP account returns RFC 6238 vector 287082
    const expectedTotp = await generateTotp({
      secret: RFC_6238_SECRET,
      nowMs: T_59S_MS,
    });
    const totpRes = await handleRequestFillCode({ accountId: 'gh-1' }, sender, {
      extensionId: 'ext-id',
      storage,
      nowMs: () => T_59S_MS,
    });
    expect(totpRes).toEqual({ ok: true, code: expectedTotp.code });

    // Matching HOTP account increments counter sequentially even under concurrent calls
    const [hotpRes1, hotpRes2] = await Promise.all([
      handleRequestFillCode({ accountId: 'hotp-1' }, sender, {
        extensionId: 'ext-id',
        storage,
        nowMs: () => T_59S_MS,
      }),
      handleRequestFillCode({ accountId: 'hotp-1' }, sender, {
        extensionId: 'ext-id',
        storage,
        nowMs: () => T_59S_MS,
      }),
    ]);
    expect(hotpRes1.ok).toBe(true);
    expect(hotpRes2.ok).toBe(true);
    expect(hotpRes1.code).toMatch(/^\d{6}$/);
    expect(hotpRes2.code).toMatch(/^\d{6}$/);
    expect(hotpRes1.code).not.toBe(hotpRes2.code);

    const rawUpdated = localMap.get(VAULT_ENC_STORAGE_KEY) as string;
    const bin = Uint8Array.from(atob(rawUpdated), (c) => c.charCodeAt(0));
    const decrypted = await decodeVaultEnvelope(bin, vek);
    const updatedHotp = decrypted.accounts.find((a) => a.id === 'hotp-1');
    expect(updatedHotp?.counter).toBe(2);

    // Corrupt VEK fails cleanly without unhandled rejection
    localMap.set(RAW_VEK_STORAGE_KEY, '***not-valid-base64***');
    const corruptProbe = await handleProbe2fa({ hints: [] }, sender, {
      extensionId: 'ext-id',
      storage,
    });
    expect(corruptProbe).toEqual({ locked: false, hostname: 'github.com', matches: [] });

    // Unused SESSION_VEK_STORAGE_KEY sanity check
    expect(SESSION_VEK_STORAGE_KEY).toBe('ewa_session_vek_v1');
  });
});
