import {
  SYNC_CONFIG_STORAGE_KEY,
  SYNC_PAIRING_TTL_MS,
  base64UrlToBytes,
  bytesToBase64Url,
  decodePairingUri,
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
  type CameraPermissionStatus,
  type PlatformAdapter,
  type SyncHttpRequest,
  type SyncHttpResponse,
} from '@everywhere-auth/platform';
import type { ClockSubscription, ThemePreference } from '@everywhere-auth/ui';

export interface EwaSyncTestBridge {
  simulateRemoteJoin(deviceLabel?: string): Promise<string>;
  simulateRemoteApprove(): Promise<void>;
  simulateRemoteAccount(input: {
    issuer: string;
    accountId: string;
    secret: string;
    displayName?: string;
  }): Promise<void>;
  createRemotePairingSession(): Promise<string>;
  setSyncOffline(offline: boolean): void;
  setSyncAuthError(authError: boolean): void;
  getSyncRequestCount(): number;
  resetSyncRequestCount(): void;
  getLastRecoveryKey(): Promise<string | null>;
}

export interface EwaTestBridge {
  setClock(epochMs: number): void;
  advanceClock(deltaMs: number): void;
  getClockNow(): number;
  setNextQrScanResult(uri: string | null): void;
  setQrScanQueue(results: Array<string | null>): void;
  setCameraPermission(status: CameraPermissionStatus): void;
  setNextPickedFile(name: string, bytes: number[]): void;
  getLastSavedFile(): { filename: string; bytes: number[]; mimeType: string } | null;
  getLastCopiedText(): string | null;
  setBiometricsAvailable(available: boolean): void;
  setNextBiometricResult(result: boolean): void;
  getEncryptedVaultText(): Promise<string | null>;
  sync: EwaSyncTestBridge;
}

declare global {
  interface Window {
    __EWA_TEST__?: EwaTestBridge;
  }
}

export interface TestHarnessBootstrap {
  adapter: PlatformAdapter;
  clock: ControllableTestClock;
  clockSubscription: ClockSubscription;
  initialThemePreference?: ThemePreference;
}

interface StoredRecord {
  recordId: string;
  serverSeq: number;
  clientRevision: number;
  ciphertext: string;
}

interface StoredVault {
  vaultId: string;
  currentSeq: number;
  records: Map<string, StoredRecord>;
}

interface StoredPairing {
  pairId: string;
  serverUrl: string;
  pk1: string;
  pk2?: string;
  deviceLabel?: string;
  status: 'waiting' | 'joined' | 'completed';
  ciphertext?: string;
  expiresAtMs: number;
}

function jsonResponse(status: number, body: unknown): SyncHttpResponse {
  return {
    status,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  };
}

export function installTestBridge(): TestHarnessBootstrap {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode') === 'mobile' ? 'mobile' : 'desktop';
  const clockParam = params.get('clock');
  const initialEpoch =
    clockParam !== null && clockParam.trim() !== '' && Number.isFinite(Number(clockParam))
      ? Number(clockParam)
      : 1_700_000_000_000;
  const themeParam = params.get('theme');
  const initialThemePreference: ThemePreference | undefined =
    themeParam === 'light' || themeParam === 'dark' || themeParam === 'system'
      ? themeParam
      : undefined;

  const clock = new ControllableTestClock(initialEpoch);
  const listeners = new Set<() => void>();
  const notifyClock = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  // In-memory zero-network fake sync relay state
  const vaults = new Map<string, StoredVault>();
  const pairings = new Map<string, StoredPairing>();
  let isOffline = false;
  let isAuthError = false;
  let activeHostPairId: string | null = null;
  let remoteHostState: {
    vaultId: string;
    masterKey: Uint8Array;
    pairId: string;
    pk1Raw: Uint8Array;
    privateKey: CryptoKey;
  } | null = null;

  const syncTransport = createMockSyncTransport({
    async handler(req: SyncHttpRequest): Promise<SyncHttpResponse> {
      if (isOffline) {
        throw new Error('Network offline (simulated)');
      }
      const url = new URL(req.url);
      const path = url.pathname;

      // Health / Vault creation
      if (req.method === 'POST' && path === '/v1/vaults') {
        const body = JSON.parse(req.body ?? '{}') as { vaultId: string; authVerifier: string };
        if (vaults.has(body.vaultId)) {
          return jsonResponse(409, { error: 'CONFLICT' });
        }
        vaults.set(body.vaultId, {
          vaultId: body.vaultId,
          currentSeq: 0,
          records: new Map(),
        });
        return jsonResponse(201, { vaultId: body.vaultId, currentSeq: 0 });
      }

      // Sync push/pull
      const syncMatch = /^\/v1\/vaults\/([^/]+)\/sync$/.exec(path);
      if (req.method === 'POST' && syncMatch) {
        if (isAuthError) {
          return jsonResponse(401, { error: 'UNAUTHORIZED' });
        }
        const vaultId = syncMatch[1]!;
        const vault = vaults.get(vaultId);
        if (!vault) {
          return jsonResponse(401, { error: 'UNAUTHORIZED' });
        }
        const body = JSON.parse(req.body ?? '{}') as {
          lastKnownSeq: number;
          push: SyncPushItem[];
        };
        const pull = Array.from(vault.records.values())
          .filter((r) => r.serverSeq > body.lastKnownSeq)
          .sort((a, b) => a.serverSeq - b.serverSeq);
        const conflicts: string[] = [];
        for (const item of body.push) {
          const existing = vault.records.get(item.recordId);
          if (existing && existing.serverSeq !== item.baseSeq) {
            conflicts.push(item.recordId);
          }
        }
        if (conflicts.length > 0) {
          return jsonResponse(409, {
            error: 'CONFLICT',
            currentSeq: vault.currentSeq,
            conflicts,
            pull,
          });
        }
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
        return jsonResponse(200, {
          currentSeq: vault.currentSeq,
          accepted,
          pull,
        });
      }

      // Rotate key
      const rotateMatch = /^\/v1\/vaults\/([^/]+)\/rotate$/.exec(path);
      if (req.method === 'POST' && rotateMatch) {
        if (isAuthError) {
          return jsonResponse(401, { error: 'UNAUTHORIZED' });
        }
        const vaultId = rotateMatch[1]!;
        const vault = vaults.get(vaultId);
        if (!vault) {
          return jsonResponse(401, { error: 'UNAUTHORIZED' });
        }
        const body = JSON.parse(req.body ?? '{}') as {
          expectedSeq: number;
          records: Array<{ recordId: string; clientRevision: number; ciphertext: string }>;
        };
        vault.currentSeq += 1;
        vault.records.clear();
        for (const item of body.records) {
          vault.records.set(item.recordId, {
            recordId: item.recordId,
            serverSeq: vault.currentSeq,
            clientRevision: item.clientRevision,
            ciphertext: item.ciphertext,
          });
        }
        return jsonResponse(200, { currentSeq: vault.currentSeq });
      }

      // Delete vault
      const deleteVaultMatch = /^\/v1\/vaults\/([^/]+)$/.exec(path);
      if (req.method === 'DELETE' && deleteVaultMatch) {
        if (isAuthError) {
          return jsonResponse(401, { error: 'UNAUTHORIZED' });
        }
        vaults.delete(deleteVaultMatch[1]!);
        return jsonResponse(200, { deleted: true });
      }

      // Create pairing slot
      if (req.method === 'POST' && path === '/v1/pair') {
        if (isAuthError) {
          return jsonResponse(401, { error: 'UNAUTHORIZED' });
        }
        const body = JSON.parse(req.body ?? '{}') as {
          pairId: string;
          pk1: string;
        };
        const expiresAtMs = clock.now() + SYNC_PAIRING_TTL_MS;
        pairings.set(body.pairId, {
          pairId: body.pairId,
          serverUrl: url.origin,
          pk1: body.pk1,
          status: 'waiting',
          expiresAtMs,
        });
        activeHostPairId = body.pairId;
        return jsonResponse(201, {
          pairId: body.pairId,
          expiresAt: new Date(expiresAtMs).toISOString(),
        });
      }

      // Join pairing slot
      const joinMatch = /^\/v1\/pair\/([^/]+)\/join$/.exec(path);
      if (req.method === 'POST' && joinMatch) {
        const pairId = joinMatch[1]!;
        const slot = pairings.get(pairId);
        if (!slot) {
          return jsonResponse(404, { error: 'NOT_FOUND' });
        }
        const body = JSON.parse(req.body ?? '{}') as { pk2: string; deviceLabel: string };
        slot.pk2 = body.pk2;
        slot.deviceLabel = body.deviceLabel;
        slot.status = 'joined';
        return jsonResponse(200, {
          status: 'joined',
          expiresAt: new Date(slot.expiresAtMs).toISOString(),
        });
      }

      // Pairing status
      const statusMatch = /^\/v1\/pair\/([^/]+)\/status$/.exec(path);
      if (req.method === 'GET' && statusMatch) {
        const slot = pairings.get(statusMatch[1]!);
        if (!slot) {
          return jsonResponse(404, { error: 'NOT_FOUND' });
        }
        return jsonResponse(200, {
          status: slot.status,
          ...(slot.pk2 ? { pk2: slot.pk2 } : {}),
          ...(slot.deviceLabel ? { deviceLabel: slot.deviceLabel } : {}),
          expiresAt: new Date(slot.expiresAtMs).toISOString(),
        });
      }

      // Complete pairing
      const completeMatch = /^\/v1\/pair\/([^/]+)\/complete$/.exec(path);
      if (req.method === 'POST' && completeMatch) {
        const slot = pairings.get(completeMatch[1]!);
        if (!slot) {
          return jsonResponse(404, { error: 'NOT_FOUND' });
        }
        const body = JSON.parse(req.body ?? '{}') as { ciphertext: string };
        slot.ciphertext = body.ciphertext;
        slot.status = 'completed';
        return jsonResponse(200, { status: 'completed' });
      }

      // Poll pairing blob
      const blobMatch = /^\/v1\/pair\/([^/]+)\/blob$/.exec(path);
      if (req.method === 'GET' && blobMatch) {
        const slot = pairings.get(blobMatch[1]!);
        if (!slot) {
          return jsonResponse(404, { error: 'NOT_FOUND' });
        }
        if (slot.status !== 'completed' || !slot.ciphertext) {
          return jsonResponse(202, { status: 'waiting_approval' });
        }
        return jsonResponse(200, { status: 'completed', ciphertext: slot.ciphertext });
      }

      // Delete/cancel pairing slot
      const deletePairMatch = /^\/v1\/pair\/([^/]+)$/.exec(path);
      if (req.method === 'DELETE' && deletePairMatch) {
        pairings.delete(deletePairMatch[1]!);
        if (activeHostPairId === deletePairMatch[1]) {
          activeHostPairId = null;
        }
        return jsonResponse(200, { deleted: true });
      }

      return jsonResponse(404, { error: 'NOT_FOUND' });
    },
  });

  const adapter = createMockPlatformAdapter({
    clock,
    syncTransport,
    capabilities:
      mode === 'mobile'
        ? {
            platform: 'ios',
            hasLiveQrScanner: true,
            hasBiometrics: true,
            supportsClipboardAutoClear: true,
            supportsSync: true,
          }
        : {
            platform: 'macos',
            hasLiveQrScanner: false,
            hasBiometrics: true,
            supportsClipboardAutoClear: true,
            supportsSync: true,
          },
  });

  const bridge: EwaTestBridge = {
    setClock(epochMs: number) {
      clock.setTime(epochMs);
      notifyClock();
    },
    advanceClock(deltaMs: number) {
      clock.advanceBy(deltaMs);
      notifyClock();
    },
    getClockNow() {
      return clock.now();
    },
    setNextQrScanResult(uri: string | null) {
      adapter.mockControls.setNextQrScanResult(uri);
    },
    setQrScanQueue(results: Array<string | null>) {
      adapter.mockControls.setQrScanQueue(results);
    },
    setCameraPermission(status: CameraPermissionStatus) {
      adapter.mockControls.setCameraPermission(status);
    },
    setNextPickedFile(name: string, bytes: number[]) {
      adapter.mockControls.setNextPickedFile({
        name,
        data: new Uint8Array(bytes),
      });
    },
    getLastSavedFile() {
      const saved = adapter.mockControls.getLastSavedFile();
      if (!saved) return null;
      return {
        filename: saved.filename,
        bytes: Array.from(saved.data),
        mimeType: saved.mimeType,
      };
    },
    getLastCopiedText() {
      return adapter.mockControls.getLastCopiedText();
    },
    setBiometricsAvailable(available: boolean) {
      adapter.mockControls.setBiometricsAvailable(available);
    },
    setNextBiometricResult(result: boolean) {
      adapter.mockControls.setNextBiometricResult(result);
    },
    async getEncryptedVaultText() {
      const bytes = await adapter.vaultStorage.readEncryptedVault();
      if (!bytes) return null;
      return new TextDecoder().decode(bytes);
    },
    sync: {
      async simulateRemoteJoin(deviceLabel = 'iPad Pro'): Promise<string> {
        const pairId = activeHostPairId;
        if (!pairId) {
          throw new Error('No active host pairing session');
        }
        const slot = pairings.get(pairId);
        if (!slot) {
          throw new Error('Active pairing slot not found');
        }
        const kp = await generateEphemeralPairingKeyPair();
        const pk1Raw = base64UrlToBytes(slot.pk1);
        const sasCode = await derivePairingSasCode({
          privateKey: kp.privateKey,
          peerPublicKeyRaw: pk1Raw,
          pairId,
          pk1Raw,
          pk2Raw: kp.publicKeyRaw,
        });
        slot.pk2 = bytesToBase64Url(kp.publicKeyRaw);
        slot.deviceLabel = deviceLabel;
        slot.status = 'joined';
        return sasCode;
      },
      async simulateRemoteApprove(): Promise<void> {
        if (!remoteHostState) {
          throw new Error('No remote pairing host session created');
        }
        const slot = pairings.get(remoteHostState.pairId);
        if (!slot || !slot.pk2) {
          throw new Error('Remote pairing slot has no joiner yet');
        }
        const pk2Raw = base64UrlToBytes(slot.pk2);
        const ciphertext = await encryptPairingPayload({
          privateKey: remoteHostState.privateKey,
          peerPublicKeyRaw: pk2Raw,
          pairId: remoteHostState.pairId,
          pk1Raw: remoteHostState.pk1Raw,
          pk2Raw,
          vaultId: remoteHostState.vaultId,
          masterKey: remoteHostState.masterKey,
        });
        slot.ciphertext = ciphertext;
        slot.status = 'completed';
      },
      async simulateRemoteAccount(input): Promise<void> {
        const rawConfig = await adapter.secureStorage.getSecret(SYNC_CONFIG_STORAGE_KEY);
        if (!rawConfig) {
          throw new Error('Sync is not enabled yet');
        }
        const cfg = JSON.parse(rawConfig) as { vaultId: string; masterKey: string };
        const vault = vaults.get(cfg.vaultId);
        if (!vault) {
          throw new Error('Remote vault not found');
        }
        const masterKey = base64UrlToBytes(cfg.masterKey);
        const keys = await deriveSyncKeys(masterKey);
        const nowIso = new Date(clock.now()).toISOString();
        const record: AccountRecord = {
          id: globalThis.crypto.randomUUID(),
          displayName: input.displayName ?? input.issuer,
          issuer: input.issuer,
          accountId: input.accountId,
          secret: input.secret,
          type: 'totp',
          algorithm: 'SHA-1',
          digits: 6,
          period: 30,
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null,
          revision: 1,
        };
        const ciphertext = await encryptSyncRecord(keys.vaultKey, cfg.vaultId, record);
        vault.currentSeq += 1;
        vault.records.set(record.id, {
          recordId: record.id,
          serverSeq: vault.currentSeq,
          clientRevision: 1,
          ciphertext,
        });
      },
      async createRemotePairingSession(): Promise<string> {
        const serverUrl = 'https://sync.example.test';
        const vaultId = globalThis.crypto.randomUUID();
        const masterKey = generateMasterKey();
        const keys = await deriveSyncKeys(masterKey);
        const nowIso = new Date(clock.now()).toISOString();
        const seedRecord: AccountRecord = {
          id: globalThis.crypto.randomUUID(),
          displayName: 'Remote GitHub',
          issuer: 'GitHub',
          accountId: 'remote@github.io',
          secret: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',
          type: 'totp',
          algorithm: 'SHA-1',
          digits: 6,
          period: 30,
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null,
          revision: 1,
        };
        const ct = await encryptSyncRecord(keys.vaultKey, vaultId, seedRecord);
        const records = new Map<string, StoredRecord>();
        records.set(seedRecord.id, {
          recordId: seedRecord.id,
          serverSeq: 1,
          clientRevision: 1,
          ciphertext: ct,
        });
        vaults.set(vaultId, {
          vaultId,
          currentSeq: 1,
          records,
        });

        const kp = await generateEphemeralPairingKeyPair();
        const pairId = globalThis.crypto.randomUUID();
        const pk1B64 = bytesToBase64Url(kp.publicKeyRaw);
        const expiresAtMs = clock.now() + SYNC_PAIRING_TTL_MS;
        pairings.set(pairId, {
          pairId,
          serverUrl,
          pk1: pk1B64,
          status: 'waiting',
          expiresAtMs,
        });
        remoteHostState = {
          vaultId,
          masterKey,
          pairId,
          pk1Raw: kp.publicKeyRaw,
          privateKey: kp.privateKey,
        };
        const uri = encodePairingUri(serverUrl, pairId, kp.publicKeyRaw);
        // Validate round-trip
        decodePairingUri(uri);
        return uri;
      },
      setSyncOffline(offline: boolean) {
        isOffline = offline;
      },
      setSyncAuthError(authError: boolean) {
        isAuthError = authError;
      },
      getSyncRequestCount() {
        return syncTransport.requests.length;
      },
      resetSyncRequestCount() {
        syncTransport.clearRequests();
      },
      async getLastRecoveryKey() {
        const rawConfig = await adapter.secureStorage.getSecret(SYNC_CONFIG_STORAGE_KEY);
        if (!rawConfig) return null;
        const cfg = JSON.parse(rawConfig) as {
          serverUrl: string;
          vaultId: string;
          masterKey: string;
        };
        return encodeRecoveryKey(cfg.serverUrl, cfg.vaultId, base64UrlToBytes(cfg.masterKey));
      },
    },
  };

  window.__EWA_TEST__ = bridge;

  return {
    adapter,
    clock,
    clockSubscription: {
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    initialThemePreference,
  };
}
