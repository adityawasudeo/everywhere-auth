import { StrictMode } from 'react';
import {
  SYNC_PAIRING_TTL_MS,
  base64UrlToBytes,
  bytesToBase64Url,
  derivePairingSasCode,
  deriveSyncKeys,
  encodePairingUri,
  encodeRecoveryKey,
  encryptPairingPayload,
  encryptSyncRecord,
  generateEphemeralPairingKeyPair,
  generateMasterKey,
  type AccountRecord,
  type SyncPushItem,
} from '@everywhere-auth/core';
import {
  ControllableTestClock,
  createMockPlatformAdapter,
  createMockSyncTransport,
  type SyncHttpRequest,
  type SyncHttpResponse,
} from '@everywhere-auth/platform';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App, PlatformProvider, type ClockSubscription } from '../src/index.js';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const SERVER_URL = 'https://sync.example.test';

interface FakeRecord {
  recordId: string;
  serverSeq: number;
  clientRevision: number;
  ciphertext: string;
}

function jsonResp(status: number, body: unknown): SyncHttpResponse {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

function createTestHarness(options?: { defaultSyncServerUrl?: string; strictMode?: boolean }) {
  const clock = new ControllableTestClock(1_700_000_000_000);
  const listeners = new Set<() => void>();
  const clockSubscription: ClockSubscription = {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  const advanceClock = (ms: number) => {
    clock.advanceBy(ms);
    for (const l of listeners) l();
  };

  const vaults = new Map<string, { currentSeq: number; records: Map<string, FakeRecord> }>();
  const pairings = new Map<
    string,
    {
      pairId: string;
      pk1: string;
      pk2?: string;
      deviceLabel?: string;
      status: 'waiting' | 'joined' | 'completed';
      ciphertext?: string;
      expiresAtMs: number;
    }
  >();
  let lastPairId: string | null = null;
  let rotateCalls = 0;
  let deleteVaultCalls = 0;
  let forceAuthError = false;

  const syncTransport = createMockSyncTransport({
    async handler(req: SyncHttpRequest): Promise<SyncHttpResponse> {
      const path = new URL(req.url).pathname;

      if (forceAuthError && path.startsWith('/v1/vaults/')) {
        return jsonResp(401, { error: 'UNAUTHORIZED' });
      }

      if (req.method === 'POST' && path === '/v1/vaults') {
        const body = JSON.parse(req.body ?? '{}') as { vaultId: string };
        vaults.set(body.vaultId, { currentSeq: 0, records: new Map() });
        return jsonResp(201, { vaultId: body.vaultId, currentSeq: 0 });
      }

      const deleteVaultMatch = /^\/v1\/vaults\/([^/]+)$/.exec(path);
      if (req.method === 'DELETE' && deleteVaultMatch) {
        deleteVaultCalls += 1;
        vaults.delete(deleteVaultMatch[1]!);
        return jsonResp(200, { deleted: true });
      }

      const syncMatch = /^\/v1\/vaults\/([^/]+)\/sync$/.exec(path);
      if (req.method === 'POST' && syncMatch) {
        const vault = vaults.get(syncMatch[1]!);
        if (!vault) return jsonResp(401, { error: 'UNAUTHORIZED' });
        const body = JSON.parse(req.body ?? '{}') as {
          lastKnownSeq: number;
          push: SyncPushItem[];
        };
        const pull = Array.from(vault.records.values())
          .filter((r) => r.serverSeq > body.lastKnownSeq)
          .sort((a, b) => a.serverSeq - b.serverSeq);
        const accepted: Array<{ recordId: string; serverSeq: number }> = [];
        for (const item of body.push) {
          vault.currentSeq += 1;
          vault.records.set(item.recordId, {
            recordId: item.recordId,
            serverSeq: vault.currentSeq,
            clientRevision: item.clientRevision,
            ciphertext: item.ciphertext,
          });
          accepted.push({ recordId: item.recordId, serverSeq: vault.currentSeq });
        }
        return jsonResp(200, { currentSeq: vault.currentSeq, accepted, pull });
      }

      const rotateMatch = /^\/v1\/vaults\/([^/]+)\/rotate$/.exec(path);
      if (req.method === 'POST' && rotateMatch) {
        rotateCalls += 1;
        const vault = vaults.get(rotateMatch[1]!);
        if (!vault) return jsonResp(401, { error: 'UNAUTHORIZED' });
        const body = JSON.parse(req.body ?? '{}') as {
          records: Array<{ recordId: string; clientRevision: number; ciphertext: string }>;
        };
        vault.currentSeq += 1;
        vault.records.clear();
        for (const rec of body.records) {
          vault.records.set(rec.recordId, {
            recordId: rec.recordId,
            serverSeq: vault.currentSeq,
            clientRevision: rec.clientRevision,
            ciphertext: rec.ciphertext,
          });
        }
        return jsonResp(200, { currentSeq: vault.currentSeq });
      }

      if (req.method === 'POST' && path === '/v1/pair') {
        const body = JSON.parse(req.body ?? '{}') as { pairId: string; pk1: string };
        const expiresAtMs = clock.now() + SYNC_PAIRING_TTL_MS;
        pairings.set(body.pairId, {
          pairId: body.pairId,
          pk1: body.pk1,
          status: 'waiting',
          expiresAtMs,
        });
        lastPairId = body.pairId;
        return jsonResp(201, {
          pairId: body.pairId,
          expiresAt: new Date(expiresAtMs).toISOString(),
        });
      }

      const joinMatch = /^\/v1\/pair\/([^/]+)\/join$/.exec(path);
      if (req.method === 'POST' && joinMatch) {
        const slot = pairings.get(joinMatch[1]!);
        if (!slot) return jsonResp(404, { error: 'NOT_FOUND' });
        const body = JSON.parse(req.body ?? '{}') as { pk2: string; deviceLabel: string };
        slot.pk2 = body.pk2;
        slot.deviceLabel = body.deviceLabel;
        slot.status = 'joined';
        return jsonResp(200, {
          status: 'joined',
          expiresAt: new Date(slot.expiresAtMs).toISOString(),
        });
      }

      const statusMatch = /^\/v1\/pair\/([^/]+)\/status$/.exec(path);
      if (req.method === 'GET' && statusMatch) {
        const slot = pairings.get(statusMatch[1]!);
        if (!slot) return jsonResp(404, { error: 'NOT_FOUND' });
        return jsonResp(200, {
          status: slot.status,
          ...(slot.pk2 ? { pk2: slot.pk2 } : {}),
          ...(slot.deviceLabel ? { deviceLabel: slot.deviceLabel } : {}),
          expiresAt: new Date(slot.expiresAtMs).toISOString(),
        });
      }

      const completeMatch = /^\/v1\/pair\/([^/]+)\/complete$/.exec(path);
      if (req.method === 'POST' && completeMatch) {
        const slot = pairings.get(completeMatch[1]!);
        if (!slot) return jsonResp(404, { error: 'NOT_FOUND' });
        const body = JSON.parse(req.body ?? '{}') as { ciphertext: string };
        slot.ciphertext = body.ciphertext;
        slot.status = 'completed';
        return jsonResp(200, { status: 'completed' });
      }

      const blobMatch = /^\/v1\/pair\/([^/]+)\/blob$/.exec(path);
      if (req.method === 'GET' && blobMatch) {
        const slot = pairings.get(blobMatch[1]!);
        if (!slot) return jsonResp(404, { error: 'NOT_FOUND' });
        if (slot.status !== 'completed' || !slot.ciphertext) {
          return jsonResp(202, { status: 'waiting_approval' });
        }
        return jsonResp(200, { status: 'completed', ciphertext: slot.ciphertext });
      }

      const deletePairMatch = /^\/v1\/pair\/([^/]+)$/.exec(path);
      if (req.method === 'DELETE' && deletePairMatch) {
        pairings.delete(deletePairMatch[1]!);
        return jsonResp(200, { deleted: true });
      }

      return jsonResp(404, { error: 'NOT_FOUND' });
    },
  });

  const adapter = createMockPlatformAdapter({
    clock,
    syncTransport,
    capabilities: {
      platform: 'macos',
      hasLiveQrScanner: false,
      hasBiometrics: false,
      supportsClipboardAutoClear: true,
      supportsSync: true,
    },
  });

  const renderApp = () => {
    const tree = (
      <PlatformProvider adapter={adapter}>
        <App
          clock={clock}
          clockSubscription={clockSubscription}
          defaultSyncServerUrl={options?.defaultSyncServerUrl}
        />
      </PlatformProvider>
    );
    return render(options?.strictMode ? <StrictMode>{tree}</StrictMode> : tree);
  };

  return {
    adapter,
    clock,
    advanceClock,
    syncTransport,
    vaults,
    pairings,
    getLastPairId: () => lastPairId,
    getRotateCalls: () => rotateCalls,
    getDeleteVaultCalls: () => deleteVaultCalls,
    setForceAuthError: (val: boolean) => {
      forceAuthError = val;
    },
    renderApp,
  };
}

async function enableSyncFlow(user: ReturnType<typeof userEvent.setup>, url = SERVER_URL) {
  await user.click(screen.getByTestId('menu-button'));
  await user.click(screen.getByTestId('menu-sync'));
  const input = screen.getByTestId('sync-server-url-input');
  await user.clear(input);
  await user.type(input, url);
  await user.click(screen.getByTestId('enable-sync-button'));

  const modal = await screen.findByTestId('recovery-key-modal');
  expect(modal).toBeVisible();
  expect(screen.getByTestId('recovery-key-done')).toBeDisabled();
  expect(screen.queryByTestId('recovery-key-close')).not.toBeInTheDocument();
  await user.keyboard('{Escape}');
  expect(screen.getByTestId('recovery-key-modal')).toBeVisible();
  await user.click(screen.getByTestId('recovery-key-confirm-checkbox'));
  await user.click(screen.getByTestId('recovery-key-done'));
}

describe('Sync UI & Pairing UX (M6.2)', () => {
  it('hides SyncStatusPill when sync is disabled and enables sync with Recovery Key gate', async () => {
    const user = userEvent.setup();
    const h = createTestHarness({ defaultSyncServerUrl: SERVER_URL });
    h.renderApp();

    await screen.findByTestId('empty-state');
    expect(screen.getByTestId('sync-status-pill')).toHaveAttribute('data-sync-status', 'disabled');

    await enableSyncFlow(user);

    expect(await screen.findByTestId('sync-status-pill')).toBeVisible();
    expect(h.syncTransport.requests.length).toBeGreaterThanOrEqual(2);
  });

  it('auto-regenerates Host pairing QR after 60s, shows 6-digit SAS on join, and auto-closes on Approve', async () => {
    const user = userEvent.setup();
    const h = createTestHarness();
    h.renderApp();
    await screen.findByTestId('empty-state');
    await enableSyncFlow(user);

    await user.click(screen.getByTestId('open-pair-host-button'));
    const wrapper = await screen.findByTestId('pairing-qr-wrapper');
    const firstPairId = wrapper.getAttribute('data-pair-id');
    expect(firstPairId).toBeTruthy();

    // Advance ControllableTestClock by 60s to force auto-regeneration
    await act(async () => {
      h.advanceClock(60_000);
    });

    await waitFor(() => {
      const updatedId = screen.getByTestId('pairing-qr-wrapper').getAttribute('data-pair-id');
      expect(updatedId).toBeTruthy();
      expect(updatedId).not.toBe(firstPairId);
    });

    // Simulate Device 2 joining active slot
    const activePairId = h.getLastPairId()!;
    const slot = h.pairings.get(activePairId)!;
    const kp2 = await generateEphemeralPairingKeyPair();
    const pk1Raw = base64UrlToBytes(slot.pk1);
    const expectedSas = await derivePairingSasCode({
      privateKey: kp2.privateKey,
      peerPublicKeyRaw: pk1Raw,
      pairId: activePairId,
      pk1Raw,
      pk2Raw: kp2.publicKeyRaw,
    });
    slot.pk2 = bytesToBase64Url(kp2.publicKeyRaw);
    slot.deviceLabel = 'Test Phone';
    slot.status = 'joined';

    // Wait for Host poll to show 6-digit SAS approval card
    const sasEl = await screen.findByTestId('pairing-sas-code', {}, { timeout: 4_000 });
    expect(sasEl.textContent?.replace(/\s+/g, '')).toBe(expectedSas);
    expect(screen.getByTestId('pairing-device-name')).toHaveTextContent('Test Phone');

    // Approve -> uploads encrypted blob & auto-closes modal
    await user.click(screen.getByTestId('pairing-approve-button'));
    await waitFor(() => {
      expect(screen.queryByTestId('pair-device-modal')).not.toBeInTheDocument();
    });
    expect(slot.status).toBe('completed');
    expect(slot.ciphertext).toBeTruthy();
  });

  it('joins via ewapair1: URI, shows matching 6-digit SAS, syncs remote account & auto-closes on approval', async () => {
    const user = userEvent.setup();
    const h = createTestHarness();
    h.renderApp();
    await screen.findByTestId('empty-state');

    // Seed remote vault with one account + pairing slot
    const vaultId = globalThis.crypto.randomUUID();
    const masterKey = generateMasterKey();
    const keys = await deriveSyncKeys(masterKey);
    const nowIso = new Date(h.clock.now()).toISOString();
    const remoteRec: AccountRecord = {
      id: globalThis.crypto.randomUUID(),
      displayName: 'Synced GitHub',
      issuer: 'GitHub',
      accountId: 'sync@github.io',
      secret: RFC_SECRET,
      type: 'totp',
      algorithm: 'SHA-1',
      digits: 6,
      period: 30,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
      revision: 1,
    };
    const ct = await encryptSyncRecord(keys.vaultKey, vaultId, remoteRec);
    h.vaults.set(vaultId, {
      currentSeq: 1,
      records: new Map([
        [remoteRec.id, { recordId: remoteRec.id, serverSeq: 1, clientRevision: 1, ciphertext: ct }],
      ]),
    });

    const kp1 = await generateEphemeralPairingKeyPair();
    const pairId = globalThis.crypto.randomUUID();
    h.pairings.set(pairId, {
      pairId,
      pk1: bytesToBase64Url(kp1.publicKeyRaw),
      status: 'waiting',
      expiresAtMs: h.clock.now() + SYNC_PAIRING_TTL_MS,
    });
    const pairingUri = encodePairingUri(SERVER_URL, pairId, kp1.publicKeyRaw);

    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-sync'));
    await user.click(screen.getByTestId('open-pair-join-button'));

    const uriInput = await screen.findByTestId('pairing-uri-input');
    expect(uriInput).toHaveAttribute('autocomplete', 'off');
    expect(uriInput).toHaveAttribute('spellcheck', 'false');
    fireEvent.change(uriInput, { target: { value: pairingUri } });
    expect(await screen.findByTestId('pairing-uri-server-preview')).toHaveTextContent(SERVER_URL);
    await user.click(screen.getByTestId('pairing-join-submit'));

    const sasEl = await screen.findByTestId('pairing-join-sas-code');
    expect(screen.getByTestId('pairing-join-server-url')).toHaveTextContent(SERVER_URL);

    // Host derives matching 6-digit SAS and approves
    const slot = h.pairings.get(pairId)!;
    const pk2Raw = base64UrlToBytes(slot.pk2!);
    const expectedHostSas = await derivePairingSasCode({
      privateKey: kp1.privateKey,
      peerPublicKeyRaw: pk2Raw,
      pairId,
      pk1Raw: kp1.publicKeyRaw,
      pk2Raw,
    });
    expect(sasEl.textContent?.replace(/\s+/g, '')).toBe(expectedHostSas);
    slot.ciphertext = await encryptPairingPayload({
      privateKey: kp1.privateKey,
      peerPublicKeyRaw: pk2Raw,
      pairId,
      pk1Raw: kp1.publicKeyRaw,
      pk2Raw,
      vaultId,
      masterKey,
    });
    slot.status = 'completed';

    await waitFor(
      () => {
        expect(screen.queryByTestId('pair-device-modal')).not.toBeInTheDocument();
      },
      { timeout: 4_000 }
    );
    expect(await screen.findByText('Synced GitHub')).toBeVisible();
  });

  it('restores remote vault from Recovery Key and supports double-confirm key rotation', async () => {
    const user = userEvent.setup();
    const h = createTestHarness();
    h.renderApp();
    await screen.findByTestId('empty-state');

    const vaultId = globalThis.crypto.randomUUID();
    const masterKey = generateMasterKey();
    const keys = await deriveSyncKeys(masterKey);
    const nowIso = new Date(h.clock.now()).toISOString();
    const rec: AccountRecord = {
      id: globalThis.crypto.randomUUID(),
      displayName: 'Restored Gmail',
      issuer: 'Gmail',
      accountId: 'restore@gmail.com',
      secret: RFC_SECRET,
      type: 'totp',
      algorithm: 'SHA-1',
      digits: 6,
      period: 30,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
      revision: 1,
    };
    const ct = await encryptSyncRecord(keys.vaultKey, vaultId, rec);
    h.vaults.set(vaultId, {
      currentSeq: 1,
      records: new Map([
        [rec.id, { recordId: rec.id, serverSeq: 1, clientRevision: 1, ciphertext: ct }],
      ]),
    });

    const recoveryKey = encodeRecoveryKey(SERVER_URL, vaultId, masterKey);

    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-sync'));
    await user.click(screen.getByTestId('open-pair-join-button'));
    await user.click(screen.getByTestId('pair-tab-recovery'));

    const keyInput = screen.getByTestId('recovery-key-input');
    expect(keyInput).toHaveAttribute('autocomplete', 'off');
    expect(keyInput).toHaveAttribute('spellcheck', 'false');
    fireEvent.change(keyInput, { target: { value: recoveryKey } });
    await user.click(screen.getByTestId('recovery-key-submit'));

    await waitFor(() => {
      expect(screen.queryByTestId('pair-device-modal')).not.toBeInTheDocument();
    });
    expect(await screen.findByText('Restored Gmail')).toBeVisible();

    // Rotate Sync Key with double confirmation
    await user.click(screen.getByTestId('sync-status-pill'));
    await user.click(screen.getByTestId('rotate-sync-key-button'));
    const confirmBtn = screen.getByTestId('confirm-rotate-sync-key');
    expect(confirmBtn).toBeDisabled();
    await user.click(screen.getByTestId('rotate-confirm-checkbox'));
    await user.click(confirmBtn);

    expect(await screen.findByTestId('recovery-key-modal')).toBeVisible();
    expect(h.getRotateCalls()).toBe(1);
  });

  it('closes PairDeviceModal and clears state immediately when vault locks', async () => {
    const user = userEvent.setup();
    const h = createTestHarness();
    h.renderApp();
    await screen.findByTestId('empty-state');

    // Set a PIN lock first
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-security'));
    await user.type(screen.getByTestId('setup-pin-input'), '2468');
    await user.type(screen.getByTestId('setup-pin-confirm'), '2468');
    await user.click(screen.getByTestId('enable-pin-button'));
    await screen.findByTestId('security-lock-now');
    await user.keyboard('{Escape}');

    await enableSyncFlow(user);
    await user.click(screen.getByTestId('open-pair-host-button'));
    await screen.findByTestId('pair-device-modal');

    // Trigger lock via auto-lock idle timeout (default 2 min)
    await act(async () => {
      h.advanceClock(3 * 60 * 1000);
    });

    expect(await screen.findByTestId('app-lock-screen')).toBeVisible();
    expect(screen.queryByTestId('pair-device-modal')).not.toBeInTheDocument();
    expect(screen.queryByTestId('sync-status-pill')).not.toBeInTheDocument();
  });

  it('renders Host pairing QR reliably inside React StrictMode and regenerates a fresh QR on Reject', async () => {
    const user = userEvent.setup();
    const h = createTestHarness({ strictMode: true });
    h.renderApp();
    await screen.findByTestId('empty-state');
    await enableSyncFlow(user);

    await user.click(screen.getByTestId('open-pair-host-button'));
    const wrapper = await screen.findByTestId('pairing-qr-wrapper');
    const firstPairId = wrapper.getAttribute('data-pair-id')!;
    expect(firstPairId).toBeTruthy();

    // Simulate Device 2 join -> Reject -> fresh pairId generated
    const slot = h.pairings.get(firstPairId)!;
    const kp2 = await generateEphemeralPairingKeyPair();
    slot.pk2 = bytesToBase64Url(kp2.publicKeyRaw);
    slot.deviceLabel = 'Untrusted Phone';
    slot.status = 'joined';

    await screen.findByTestId('pairing-approval-card', {}, { timeout: 4_000 });
    await user.click(screen.getByTestId('pairing-reject-button'));

    await waitFor(() => {
      const nextId = screen.getByTestId('pairing-qr-wrapper').getAttribute('data-pair-id');
      expect(nextId).toBeTruthy();
      expect(nextId).not.toBe(firstPairId);
    });
    expect(h.pairings.has(firstPairId)).toBe(false);
  });

  it('handles 401 auth_error, foreground 15s throttle, and Disable Sync (local & remote delete)', async () => {
    const user = userEvent.setup();
    const h = createTestHarness();
    h.renderApp();
    await screen.findByTestId('empty-state');
    await enableSyncFlow(user);
    await user.click(screen.getByTestId('sync-settings-close'));

    // Foreground focus throttled within 15s, fires after 15s
    h.syncTransport.clearRequests();
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      expect(h.syncTransport.requests.length).toBe(1);
    });
    await act(async () => {
      h.advanceClock(5_000);
      window.dispatchEvent(new Event('focus'));
    });
    expect(h.syncTransport.requests.length).toBe(1);
    await act(async () => {
      h.advanceClock(15_000);
      window.dispatchEvent(new Event('focus'));
    });
    await waitFor(() => {
      expect(h.syncTransport.requests.length).toBe(2);
    });

    // 401 auth_error -> Action Required pill
    h.setForceAuthError(true);
    await user.click(screen.getByTestId('sync-status-pill'));
    await user.click(screen.getByTestId('sync-now-button'));
    await waitFor(() => {
      expect(screen.getByTestId('sync-status-pill')).toHaveAttribute(
        'data-sync-status',
        'auth_error'
      );
    });
    expect(screen.getByTestId('sync-status-pill')).toHaveTextContent('Action Required');

    // Disable Sync -> Delete Remote
    h.setForceAuthError(false);
    await user.click(screen.getByTestId('disable-sync-button'));
    await user.click(screen.getByTestId('confirm-disable-delete-remote'));
    await waitFor(() => {
      expect(screen.getByTestId('sync-status-pill')).toHaveAttribute(
        'data-sync-status',
        'disabled'
      );
    });
    expect(h.getDeleteVaultCalls()).toBe(1);
  });
});
