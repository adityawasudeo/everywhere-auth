import type { PlatformAdapter } from '@everywhere-auth/platform';
import {
  base64UrlToBytes,
  bytesToBase64Url,
  canonicalJson,
  randomBytes,
  zeroize,
} from '../crypto/encoding.js';
import {
  SyncAuthError,
  SyncConflictError,
  SyncError,
  SyncPairingError,
  VaultLockedError,
} from '../errors.js';
import { MAX_VAULT_ACCOUNTS, type AccountRecord } from '../vault/schema.js';
import type { VaultService } from '../vault/vault-service.js';
import { mergeVaultRecords } from './delta-engine.js';
import {
  computeAuthVerifier,
  decodeRecoveryKey,
  deriveSyncKeys,
  encodeRecoveryKey,
  generateMasterKey,
  normalizeSyncServerUrl,
  type DerivedSyncKeys,
} from './key-hierarchy.js';
import {
  computePairTokenHash,
  decodePairingUri,
  decryptPairingPayload,
  derivePairingSasCode,
  encodePairingUri,
  encryptPairingPayload,
  generateEphemeralPairingKeyPair,
  sanitizeDeviceLabel,
  validateP256PublicKey,
} from './pairing.js';
import { decryptSyncRecord, encryptSyncRecord } from './record-codec.js';
import { SyncClient } from './sync-client.js';
import {
  SYNC_CONFIG_STORAGE_KEY,
  SYNC_MAX_PUSH_BATCH,
  SYNC_PENDING_ROTATION_STORAGE_KEY,
  SYNC_STATE_STORAGE_KEY,
  SyncConfigSchema,
  SyncLocalStateSchema,
  type SyncConfig,
  type SyncLocalState,
  type SyncNowResult,
  type SyncPullItem,
  type SyncPushItem,
  type SyncRotateItem,
} from './types.js';

const MAX_CONFLICT_RETRIES = 3;
const MAX_BATCH_ITERATIONS = Math.ceil(MAX_VAULT_ACCOUNTS / SYNC_MAX_PUSH_BATCH) + 10;

export interface HostingPairingSession {
  pairId: string;
  serverUrl: string;
  pairingUri: string;
  expiresAt: string;
  hostToken: string;
  pk1Raw: Uint8Array;
  privateKey: CryptoKey;
}

export interface JoinedPairingInfo {
  status: 'waiting' | 'joined' | 'completed';
  deviceLabel?: string;
  sasCode?: string;
  pk2Raw?: Uint8Array;
  expiresAt: string;
}

export interface JoinerPairingSession {
  pairId: string;
  serverUrl: string;
  joinToken: string;
  sasCode: string;
  pk1Raw: Uint8Array;
  pk2Raw: Uint8Array;
  privateKey: CryptoKey;
  expiresAt: string;
}

function emptySyncState(): SyncLocalState {
  return {
    lastKnownSeq: 0,
    recordServerSeqs: {},
    dirtyRecordIds: [],
    lastSyncedAt: null,
  };
}

function zeroizeDerivedKeys(keys: DerivedSyncKeys | null): void {
  if (!keys) return;
  zeroize(keys.vaultKey);
  zeroize(keys.authKey);
}

/**
 * High-level zero-knowledge sync orchestrator.
 * Manages `ewa_sync_config_v1` and `ewa_sync_state_v1` in `PlatformAdapter.secureStorage`,
 * coordinates `VaultService` delta merges, 409 conflict retries, key rotation, and 60s ECDH pairing.
 */
export class SyncService {
  private readonly platform: PlatformAdapter;
  private readonly vaultService: VaultService;
  private readonly client: SyncClient;
  private readonly generateId: () => string;

  /** Serializes all sync & key-rotation network operations. */
  private syncOpQueue: Promise<void> = Promise.resolve();
  /** Serializes all `ewa_sync_state_v1` read-modify-write operations. */
  private stateQueue: Promise<void> = Promise.resolve();
  private inFlightSync: Promise<SyncNowResult> | null = null;
  private followUpSync: Promise<SyncNowResult> | null = null;

  constructor(
    platform: PlatformAdapter,
    vaultService: VaultService,
    options?: { idGenerator?: () => string }
  ) {
    this.platform = platform;
    this.vaultService = vaultService;
    this.generateId = options?.idGenerator ?? (() => globalThis.crypto.randomUUID());
    if (!platform.syncTransport) {
      throw new SyncError('PlatformAdapter does not provide a syncTransport');
    }
    this.client = new SyncClient(platform.syncTransport, platform.clock);
  }

  private runStateSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.stateQueue.then(fn, fn);
    this.stateQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private runSyncOpSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.syncOpQueue.then(fn, fn);
    this.syncOpQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  async getConfig(): Promise<SyncConfig | null> {
    const raw = await this.platform.secureStorage.getSecret(SYNC_CONFIG_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    try {
      const parsed = SyncConfigSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  private async getPendingRotationConfig(): Promise<SyncConfig | null> {
    const raw = await this.platform.secureStorage.getSecret(SYNC_PENDING_ROTATION_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    try {
      const parsed = SyncConfigSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  async getState(): Promise<SyncLocalState> {
    const raw = await this.platform.secureStorage.getSecret(SYNC_STATE_STORAGE_KEY);
    if (!raw) {
      return emptySyncState();
    }
    try {
      const parsed = SyncLocalStateSchema.safeParse(JSON.parse(raw));
      return parsed.success ? parsed.data : emptySyncState();
    } catch {
      return emptySyncState();
    }
  }

  private async saveConfig(config: SyncConfig): Promise<void> {
    await this.platform.secureStorage.setSecret(SYNC_CONFIG_STORAGE_KEY, JSON.stringify(config));
  }

  private async saveStateRaw(state: SyncLocalState): Promise<void> {
    await this.platform.secureStorage.setSecret(SYNC_STATE_STORAGE_KEY, JSON.stringify(state));
  }

  private async requireConfig(): Promise<SyncConfig> {
    const config = await this.getConfig();
    if (!config) {
      throw new SyncError('Sync is not enabled on this device');
    }
    return config;
  }

  async markRecordsDirty(recordIds: string[]): Promise<void> {
    if (recordIds.length === 0) {
      return;
    }
    await this.runStateSerialized(async () => {
      const config = await this.getConfig();
      if (!config) {
        return;
      }
      const state = await this.getState();
      const set = new Set(state.dirtyRecordIds);
      for (const id of recordIds) {
        set.add(id);
      }
      state.dirtyRecordIds = Array.from(set);
      await this.saveStateRaw(state);
    });
  }

  async exportRecoveryKey(): Promise<string> {
    const config = await this.requireConfig();
    const masterKey = base64UrlToBytes(config.masterKey);
    try {
      return encodeRecoveryKey(config.serverUrl, config.vaultId, masterKey);
    } finally {
      zeroize(masterKey);
    }
  }

  /**
   * Enable sync on this device by generating a fresh 256-bit MasterKey,
   * registering the vault on the sync server, and pushing all existing local records.
   */
  async enableSync(
    rawServerUrl: string
  ): Promise<{ recoveryKey: string; syncResult: SyncNowResult }> {
    const serverUrl = normalizeSyncServerUrl(rawServerUrl);
    const transport = this.platform.syncTransport!;
    const granted = await transport.requestPermission(serverUrl);
    if (!granted) {
      throw new SyncError('Permission denied for sync server origin');
    }

    const masterKey = generateMasterKey();
    let keys: DerivedSyncKeys | null = null;
    try {
      keys = await deriveSyncKeys(masterKey);
      const authVerifier = await computeAuthVerifier(keys.authKey);

      let vaultId = this.vaultService.getVaultId();
      try {
        await this.client.createVault(serverUrl, vaultId, authVerifier);
      } catch (err) {
        // If this device previously disabled sync locally without deleting remote,
        // allocate a fresh remote vault UUID so re-enabling works cleanly.
        if (err instanceof SyncConflictError) {
          vaultId = this.generateId();
          await this.client.createVault(serverUrl, vaultId, authVerifier);
        } else {
          throw err;
        }
      }

      const nowIso = new Date(this.platform.clock.now()).toISOString();
      const config: SyncConfig = {
        serverUrl,
        vaultId,
        masterKey: bytesToBase64Url(masterKey),
        enabledAt: nowIso,
      };
      const liveIds = await this.pruneStandaloneTombstones();
      const state: SyncLocalState = {
        lastKnownSeq: 0,
        recordServerSeqs: {},
        dirtyRecordIds: liveIds,
        lastSyncedAt: null,
      };

      await this.runStateSerialized(async () => {
        await this.saveConfig(config);
        await this.saveStateRaw(state);
      });

      const syncResult = await this.syncNow();
      const recoveryKey = encodeRecoveryKey(serverUrl, vaultId, masterKey);
      return { recoveryKey, syncResult };
    } finally {
      zeroize(masterKey);
      zeroizeDerivedKeys(keys);
    }
  }

  /** Restore sync credentials from an `ewa-sync-v1:` Recovery Key and perform initial sync. */
  async restoreFromRecoveryKey(recoveryKey: string): Promise<SyncNowResult> {
    const decoded = decodeRecoveryKey(recoveryKey);
    const transport = this.platform.syncTransport!;
    const granted = await transport.requestPermission(decoded.serverUrl);
    if (!granted) {
      zeroize(decoded.masterKey);
      throw new SyncError('Permission denied for sync server origin');
    }

    const previousConfig = await this.getConfig();
    const previousState = await this.getState();

    try {
      const nowIso = new Date(this.platform.clock.now()).toISOString();
      const config: SyncConfig = {
        serverUrl: decoded.serverUrl,
        vaultId: decoded.vaultId,
        masterKey: bytesToBase64Url(decoded.masterKey),
        enabledAt: nowIso,
      };
      const liveLocalIds = await this.pruneStandaloneTombstones();
      const state: SyncLocalState = {
        lastKnownSeq: 0,
        recordServerSeqs: {},
        dirtyRecordIds: liveLocalIds,
        lastSyncedAt: null,
      };
      await this.runStateSerialized(async () => {
        await this.saveConfig(config);
        await this.saveStateRaw(state);
      });
      try {
        return await this.syncNow();
      } catch (err) {
        // Roll back unverified credentials so failed restores never leave broken config persisted.
        await this.runStateSerialized(async () => {
          if (previousConfig) {
            await this.saveConfig(previousConfig);
            await this.saveStateRaw(previousState);
          } else {
            await this.clearLocalSyncStateUnlocked();
          }
        });
        throw err;
      }
    } finally {
      zeroize(decoded.masterKey);
    }
  }

  /**
   * Serialize concurrent `syncNow()` invocations.
   * If a second caller invokes `syncNow()` while one is already in flight, a follow-up pass is
   * scheduled after the current pass completes so concurrent local mutations are never dropped.
   */
  syncNow(): Promise<SyncNowResult> {
    if (this.inFlightSync) {
      if (!this.followUpSync) {
        this.followUpSync = this.inFlightSync
          .catch(() => undefined)
          .then(() => {
            this.followUpSync = null;
            return this.syncNow();
          });
      }
      return this.followUpSync;
    }

    const promise = this.runSyncOpSerialized(() => this.runSyncLoopWithRecovery()).finally(() => {
      this.inFlightSync = null;
    });
    this.inFlightSync = promise;
    return promise;
  }

  private async runSyncLoopWithRecovery(): Promise<SyncNowResult> {
    try {
      return await this.runSyncLoop();
    } catch (err) {
      // Crash-recovery: if an interrupted key rotation already committed on the server,
      // promote `ewa_sync_pending_rotation_v1` and retry once.
      if (err instanceof SyncAuthError) {
        const pending = await this.getPendingRotationConfig();
        if (pending) {
          await this.runStateSerialized(async () => {
            await this.saveConfig(pending);
            const allIds = this.vaultService.getAllRecordsIncludingTombstones().map((r) => r.id);
            await this.saveStateRaw({
              lastKnownSeq: 0,
              recordServerSeqs: {},
              dirtyRecordIds: allIds,
              lastSyncedAt: null,
            });
            await this.platform.secureStorage.deleteSecret(SYNC_PENDING_ROTATION_STORAGE_KEY);
          });
          return await this.runSyncLoop();
        }
      }
      throw err;
    }
  }

  private async decryptPullItems(
    vaultKey: Uint8Array,
    vaultId: string,
    items: SyncPullItem[]
  ): Promise<AccountRecord[]> {
    const decoded: AccountRecord[] = [];
    for (const item of items) {
      const record = await decryptSyncRecord(
        vaultKey,
        vaultId,
        item.recordId,
        item.clientRevision,
        item.ciphertext
      );
      decoded.push(record);
    }
    return decoded;
  }

  private async runSyncLoop(): Promise<SyncNowResult> {
    const config = await this.requireConfig();
    const masterKey = base64UrlToBytes(config.masterKey);
    let keys: DerivedSyncKeys | null = null;

    try {
      keys = await deriveSyncKeys(masterKey);
      let totalPulled = 0;
      let totalDeduped = 0;
      let totalPushed = 0;
      let conflictRetries = 0;

      for (let iteration = 0; iteration < MAX_BATCH_ITERATIONS; iteration += 1) {
        const stateSnapshot = await this.runStateSerialized(() => this.getState());
        const preRequestLocal = this.vaultService.getAllRecordsIncludingTombstones();
        const preLocalById = new Map(preRequestLocal.map((r) => [r.id, r]));

        const pushBatch = stateSnapshot.dirtyRecordIds.slice(0, SYNC_MAX_PUSH_BATCH);
        const pushItems: SyncPushItem[] = [];
        const pushedRevisions = new Map<string, number>();
        const missingDirtyIds: string[] = [];

        for (const id of pushBatch) {
          const rec = preLocalById.get(id);
          if (!rec) {
            missingDirtyIds.push(id);
            continue;
          }
          const ciphertext = await encryptSyncRecord(keys.vaultKey, config.vaultId, rec);
          pushItems.push({
            recordId: rec.id,
            baseSeq: stateSnapshot.recordServerSeqs[rec.id] ?? 0,
            clientRevision: rec.revision,
            ciphertext,
          });
          pushedRevisions.set(rec.id, rec.revision);
        }

        const res = await this.client.sync({
          serverUrl: config.serverUrl,
          vaultId: config.vaultId,
          authKey: keys.authKey,
          lastKnownSeq: stateSnapshot.lastKnownSeq,
          push: pushItems,
        });

        if (res.ok) {
          conflictRetries = 0;
          totalPushed += res.data.accepted.length;

          let pulledMergeDirtyIds: string[] = [];
          if (res.data.pull.length > 0) {
            const pulledRecords = await this.decryptPullItems(
              keys.vaultKey,
              config.vaultId,
              res.data.pull
            );
            totalPulled += pulledRecords.length;
            // Re-read the LATEST local vault records after the network call to avoid
            // overwriting concurrent local edits made while `client.sync()` was in flight.
            const latestLocal = this.vaultService.getAllRecordsIncludingTombstones();
            const nowIso = new Date(this.platform.clock.now()).toISOString();
            const mergeResult = mergeVaultRecords(latestLocal, pulledRecords, nowIso);
            await this.vaultService.applySyncedRecords(mergeResult.merged);
            totalDeduped += mergeResult.dedupedCount;
            pulledMergeDirtyIds = mergeResult.dirtyIds;
          }

          const latestLocalAfter = this.vaultService.getAllRecordsIncludingTombstones();
          const latestById = new Map(latestLocalAfter.map((r) => [r.id, r]));
          const syncedAt = new Date(this.platform.clock.now()).toISOString();

          const updatedState = await this.runStateSerialized(async () => {
            const current = await this.getState();
            const dirtySet = new Set(current.dirtyRecordIds);

            for (const missingId of missingDirtyIds) {
              if (!latestById.has(missingId)) {
                dirtySet.delete(missingId);
              }
            }

            for (const accepted of res.data.accepted) {
              current.recordServerSeqs[accepted.recordId] = accepted.serverSeq;
              const pushedRev = pushedRevisions.get(accepted.recordId);
              const currentRec = latestById.get(accepted.recordId);
              // Only clear dirty flag if the local record wasn't re-edited while in flight.
              if (currentRec && pushedRev !== undefined && currentRec.revision === pushedRev) {
                dirtySet.delete(accepted.recordId);
              }
            }

            for (const pulled of res.data.pull) {
              current.recordServerSeqs[pulled.recordId] = pulled.serverSeq;
            }
            for (const id of pulledMergeDirtyIds) {
              dirtySet.add(id);
            }

            current.lastKnownSeq = Math.max(current.lastKnownSeq, res.data.currentSeq);
            current.dirtyRecordIds = Array.from(dirtySet);
            current.lastSyncedAt = syncedAt;
            await this.saveStateRaw(current);
            return current;
          });

          if (updatedState.dirtyRecordIds.length > 0 && iteration + 1 < MAX_BATCH_ITERATIONS) {
            continue;
          }

          return {
            pushed: totalPushed,
            pulled: totalPulled,
            deduped: totalDeduped,
            currentSeq: updatedState.lastKnownSeq,
            lastSyncedAt: syncedAt,
          };
        }

        // 409 Conflict: merge pulled items against LATEST local records, update serverSeq map, retry
        if (conflictRetries >= MAX_CONFLICT_RETRIES) {
          throw new SyncConflictError(
            'Sync conflict persisted after maximum retry attempts',
            res.conflict.conflicts
          );
        }
        conflictRetries += 1;

        const pulledRecords = await this.decryptPullItems(
          keys.vaultKey,
          config.vaultId,
          res.conflict.pull
        );
        totalPulled += pulledRecords.length;
        const latestLocal = this.vaultService.getAllRecordsIncludingTombstones();
        const nowIso = new Date(this.platform.clock.now()).toISOString();
        const mergeResult = mergeVaultRecords(latestLocal, pulledRecords, nowIso);
        await this.vaultService.applySyncedRecords(mergeResult.merged);
        totalDeduped += mergeResult.dedupedCount;

        const pulledById = new Map(pulledRecords.map((r) => [r.id, r]));
        const mergedById = new Map(mergeResult.merged.map((r) => [r.id, r]));
        const pulledSeqIds = new Set(res.conflict.pull.map((p) => p.recordId));

        await this.runStateSerialized(async () => {
          const current = await this.getState();
          const dirtySet = new Set(current.dirtyRecordIds);

          for (const pulled of res.conflict.pull) {
            current.recordServerSeqs[pulled.recordId] = pulled.serverSeq;
          }
          for (const id of mergeResult.dirtyIds) {
            dirtySet.add(id);
          }

          for (const conflictId of res.conflict.conflicts) {
            // If a conflicted ID does not exist on the server, reset its baseSeq to 0 so retry succeeds.
            if (!pulledSeqIds.has(conflictId)) {
              delete current.recordServerSeqs[conflictId];
              dirtySet.add(conflictId);
              continue;
            }
            const pulledRec = pulledById.get(conflictId);
            const mergedRec = mergedById.get(conflictId);
            if (pulledRec && mergedRec && canonicalJson(pulledRec) === canonicalJson(mergedRec)) {
              dirtySet.delete(conflictId);
            } else {
              dirtySet.add(conflictId);
            }
          }

          current.lastKnownSeq = Math.max(current.lastKnownSeq, res.conflict.currentSeq);
          current.dirtyRecordIds = Array.from(dirtySet);
          await this.saveStateRaw(current);
        });
      }

      throw new SyncConflictError('Sync did not converge within maximum batch iterations');
    } finally {
      zeroize(masterKey);
      zeroizeDerivedKeys(keys);
    }
  }

  /**
   * Rotate the vault's 256-bit MasterKey, re-encrypting all records atomically on the server.
   * Other devices will receive `401 SyncAuthError` on their next sync and must re-pair.
   */
  rotateSyncKey(): Promise<{ recoveryKey: string; currentSeq: number }> {
    return this.runSyncOpSerialized(async () => {
      // Pull latest state first so expectedSeq matches server
      await this.runSyncLoopWithRecovery();

      const config = await this.requireConfig();
      const state = await this.runStateSerialized(() => this.getState());
      const oldMasterKey = base64UrlToBytes(config.masterKey);
      const newMasterKey = generateMasterKey();
      let oldKeys: DerivedSyncKeys | null = null;
      let newKeys: DerivedSyncKeys | null = null;

      try {
        oldKeys = await deriveSyncKeys(oldMasterKey);
        newKeys = await deriveSyncKeys(newMasterKey);

        const newAuthVerifier = await computeAuthVerifier(newKeys.authKey);
        const allRecords = this.vaultService.getAllRecordsIncludingTombstones();
        const rotatedRevisions = new Map<string, number>();
        const rotateItems: SyncRotateItem[] = [];
        for (const rec of allRecords) {
          const ciphertext = await encryptSyncRecord(newKeys.vaultKey, config.vaultId, rec);
          rotateItems.push({
            recordId: rec.id,
            clientRevision: rec.revision,
            ciphertext,
          });
          rotatedRevisions.set(rec.id, rec.revision);
        }

        const nextConfig: SyncConfig = {
          ...config,
          masterKey: bytesToBase64Url(newMasterKey),
        };

        // Write pending rotation backup BEFORE committing on the server to prevent lockout on crash.
        await this.platform.secureStorage.setSecret(
          SYNC_PENDING_ROTATION_STORAGE_KEY,
          JSON.stringify(nextConfig)
        );

        let rotated: { currentSeq: number };
        try {
          rotated = await this.client.rotateVaultKey({
            serverUrl: config.serverUrl,
            vaultId: config.vaultId,
            oldAuthKey: oldKeys.authKey,
            newAuthVerifier,
            expectedSeq: state.lastKnownSeq,
            records: rotateItems,
          });
        } catch (err) {
          await this.platform.secureStorage.deleteSecret(SYNC_PENDING_ROTATION_STORAGE_KEY);
          throw err;
        }

        const latestRecords = this.vaultService.getAllRecordsIncludingTombstones();
        const latestById = new Map(latestRecords.map((r) => [r.id, r]));

        await this.runStateSerialized(async () => {
          const currentState = await this.getState();
          const nextSeqMap: Record<string, number> = {};
          for (const rec of allRecords) {
            nextSeqMap[rec.id] = rotated.currentSeq;
          }

          // Preserve any records added or modified while `rotateVaultKey()` was in flight.
          const remainingDirty = new Set<string>();
          for (const id of currentState.dirtyRecordIds) {
            const currentRec = latestById.get(id);
            const rotatedRev = rotatedRevisions.get(id);
            if (!currentRec) {
              continue;
            }
            if (rotatedRev === undefined || currentRec.revision !== rotatedRev) {
              remainingDirty.add(id);
            }
          }
          for (const rec of latestRecords) {
            const rotatedRev = rotatedRevisions.get(rec.id);
            if (rotatedRev === undefined || rec.revision !== rotatedRev) {
              remainingDirty.add(rec.id);
            }
          }

          const nextState: SyncLocalState = {
            lastKnownSeq: rotated.currentSeq,
            recordServerSeqs: nextSeqMap,
            dirtyRecordIds: Array.from(remainingDirty),
            lastSyncedAt: new Date(this.platform.clock.now()).toISOString(),
          };

          await this.saveConfig(nextConfig);
          await this.saveStateRaw(nextState);
          await this.platform.secureStorage.deleteSecret(SYNC_PENDING_ROTATION_STORAGE_KEY);
        });

        const recoveryKey = encodeRecoveryKey(config.serverUrl, config.vaultId, newMasterKey);
        return { recoveryKey, currentSeq: rotated.currentSeq };
      } finally {
        zeroize(oldMasterKey);
        zeroize(newMasterKey);
        zeroizeDerivedKeys(oldKeys);
        zeroizeDerivedKeys(newKeys);
      }
    });
  }

  async disableSync(options?: { deleteRemote?: boolean }): Promise<void> {
    await this.runSyncOpSerialized(async () => {
      const config = await this.getConfig();
      if (config && options?.deleteRemote) {
        const masterKey = base64UrlToBytes(config.masterKey);
        let keys: DerivedSyncKeys | null = null;
        try {
          keys = await deriveSyncKeys(masterKey);
          await this.client.deleteVault(config.serverUrl, config.vaultId, keys.authKey);
        } finally {
          zeroize(masterKey);
          zeroizeDerivedKeys(keys);
        }
      }
      if (config && this.platform.syncTransport?.revokePermission) {
        await this.platform.syncTransport.revokePermission(config.serverUrl);
      }
      await this.clearLocalSyncState();
    });
  }

  private async clearLocalSyncStateUnlocked(): Promise<void> {
    await this.platform.secureStorage.deleteSecret(SYNC_CONFIG_STORAGE_KEY);
    await this.platform.secureStorage.deleteSecret(SYNC_STATE_STORAGE_KEY);
    await this.platform.secureStorage.deleteSecret(SYNC_PENDING_ROTATION_STORAGE_KEY);
  }

  /**
   * Drop pre-sync standalone tombstones before enabling, pairing, or restoring sync
   * so deletions made while standalone never destructively wipe live accounts on
   * already-synced devices (initial pairing/restore always merges the live superset).
   */
  private async pruneStandaloneTombstones(): Promise<string[]> {
    const allRecords = this.vaultService.getAllRecordsIncludingTombstones();
    const liveRecords = allRecords.filter((r) => r.deletedAt === null);
    if (liveRecords.length !== allRecords.length) {
      await this.vaultService.applySyncedRecords(liveRecords);
    }
    return liveRecords.map((r) => r.id);
  }

  async clearLocalSyncState(): Promise<void> {
    await this.runStateSerialized(() => this.clearLocalSyncStateUnlocked());
  }

  // --- Ephemeral ECDH P-256 Pairing (Host / Device 1) ---

  async startHostingPairing(): Promise<HostingPairingSession> {
    const config = await this.requireConfig();
    const masterKey = base64UrlToBytes(config.masterKey);
    let keys: DerivedSyncKeys | null = null;
    try {
      keys = await deriveSyncKeys(masterKey);
      const pairId = this.generateId();
      const hostToken = bytesToBase64Url(randomBytes(24));
      const hostTokenHash = await computePairTokenHash(hostToken);
      const keyPair = await generateEphemeralPairingKeyPair();
      const pk1B64 = bytesToBase64Url(keyPair.publicKeyRaw);

      const created = await this.client.createPairing({
        serverUrl: config.serverUrl,
        authKey: keys.authKey,
        pairId,
        hostTokenHash,
        pk1: pk1B64,
      });

      const pairingUri = encodePairingUri(config.serverUrl, pairId, keyPair.publicKeyRaw);
      return {
        pairId,
        serverUrl: config.serverUrl,
        pairingUri,
        expiresAt: created.expiresAt,
        hostToken,
        pk1Raw: keyPair.publicKeyRaw,
        privateKey: keyPair.privateKey,
      };
    } finally {
      zeroize(masterKey);
      zeroizeDerivedKeys(keys);
    }
  }

  async pollPairingJoin(session: HostingPairingSession): Promise<JoinedPairingInfo> {
    const status = await this.client.getPairingStatus(
      session.serverUrl,
      session.pairId,
      session.hostToken
    );
    if (status.status !== 'joined' || !status.pk2) {
      return {
        status: status.status,
        expiresAt: status.expiresAt,
      };
    }

    const pk2Raw = base64UrlToBytes(status.pk2);
    // Validate P-256 point via Web Crypto before deriving ECDH-backed SAS code
    await validateP256PublicKey(pk2Raw);
    const sasCode = await derivePairingSasCode({
      privateKey: session.privateKey,
      peerPublicKeyRaw: pk2Raw,
      pairId: session.pairId,
      pk1Raw: session.pk1Raw,
      pk2Raw,
    });
    return {
      status: 'joined',
      ...(status.deviceLabel !== undefined
        ? { deviceLabel: sanitizeDeviceLabel(status.deviceLabel) }
        : {}),
      sasCode,
      pk2Raw,
      expiresAt: status.expiresAt,
    };
  }

  async approvePairing(session: HostingPairingSession, pk2Raw: Uint8Array): Promise<void> {
    const config = await this.requireConfig();
    const masterKey = base64UrlToBytes(config.masterKey);
    try {
      const ciphertext = await encryptPairingPayload({
        privateKey: session.privateKey,
        peerPublicKeyRaw: pk2Raw,
        pairId: session.pairId,
        pk1Raw: session.pk1Raw,
        pk2Raw,
        vaultId: config.vaultId,
        masterKey,
      });
      await this.client.completePairing({
        serverUrl: session.serverUrl,
        pairId: session.pairId,
        hostToken: session.hostToken,
        ciphertext,
      });
    } finally {
      zeroize(masterKey);
    }
  }

  async rejectPairing(session: HostingPairingSession): Promise<void> {
    await this.client.deletePairing(session.serverUrl, session.pairId, session.hostToken);
  }

  /** Alias for `rejectPairing` (used by M6.2 UI modal close / expiry handlers). */
  async cancelPairing(session: HostingPairingSession): Promise<void> {
    await this.rejectPairing(session);
  }

  // --- Ephemeral ECDH P-256 Pairing (Joiner / Device 2) ---

  async joinPairing(pairingUri: string, deviceLabel: string): Promise<JoinerPairingSession> {
    const decoded = decodePairingUri(pairingUri);
    // Validate P-256 curve point before making any network request
    await validateP256PublicKey(decoded.pk1);

    const transport = this.platform.syncTransport!;
    const granted = await transport.requestPermission(decoded.serverUrl);
    if (!granted) {
      throw new SyncPairingError('Permission denied for sync server origin');
    }

    const keyPair = await generateEphemeralPairingKeyPair();
    const joinToken = bytesToBase64Url(randomBytes(24));
    const joinTokenHash = await computePairTokenHash(joinToken);
    const cleanLabel = sanitizeDeviceLabel(deviceLabel);

    const joined = await this.client.joinPairing({
      serverUrl: decoded.serverUrl,
      pairId: decoded.pairId,
      pk2: bytesToBase64Url(keyPair.publicKeyRaw),
      joinTokenHash,
      deviceLabel: cleanLabel,
    });

    const sasCode = await derivePairingSasCode({
      privateKey: keyPair.privateKey,
      peerPublicKeyRaw: decoded.pk1,
      pairId: decoded.pairId,
      pk1Raw: decoded.pk1,
      pk2Raw: keyPair.publicKeyRaw,
    });

    return {
      pairId: decoded.pairId,
      serverUrl: decoded.serverUrl,
      joinToken,
      sasCode,
      pk1Raw: decoded.pk1,
      pk2Raw: keyPair.publicKeyRaw,
      privateKey: keyPair.privateKey,
      expiresAt: joined.expiresAt,
    };
  }

  async pollPairingBlob(
    session: JoinerPairingSession
  ): Promise<{ status: 'waiting_approval' } | { status: 'completed'; syncResult: SyncNowResult }> {
    const res = await this.client.getPairingBlob(
      session.serverUrl,
      session.pairId,
      session.joinToken
    );
    if (res.status === 'waiting_approval') {
      return { status: 'waiting_approval' };
    }

    const payload = await decryptPairingPayload({
      privateKey: session.privateKey,
      peerPublicKeyRaw: session.pk1Raw,
      pairId: session.pairId,
      pk1Raw: session.pk1Raw,
      pk2Raw: session.pk2Raw,
      ciphertextB64: res.ciphertext,
    });
    let savedConfig = false;
    try {
      if (!this.vaultService.isUnlocked()) {
        throw new VaultLockedError('Vault must be unlocked to complete device pairing');
      }
      const nowIso = new Date(this.platform.clock.now()).toISOString();
      const liveLocalIds = await this.pruneStandaloneTombstones();
      await this.runStateSerialized(async () => {
        if (!this.vaultService.isUnlocked()) {
          throw new VaultLockedError('Vault must be unlocked to complete device pairing');
        }
        await this.saveConfig({
          serverUrl: session.serverUrl,
          vaultId: payload.vaultId,
          masterKey: bytesToBase64Url(payload.masterKey),
          enabledAt: nowIso,
        });
        await this.saveStateRaw({
          lastKnownSeq: 0,
          recordServerSeqs: {},
          dirtyRecordIds: liveLocalIds,
          lastSyncedAt: null,
        });
        savedConfig = true;
      });
      const syncResult = await this.syncNow();
      return { status: 'completed', syncResult };
    } catch (err) {
      if (savedConfig) {
        await this.runStateSerialized(async () => {
          await this.platform.secureStorage
            .deleteSecret(SYNC_CONFIG_STORAGE_KEY)
            .catch(() => undefined);
          await this.platform.secureStorage
            .deleteSecret(SYNC_STATE_STORAGE_KEY)
            .catch(() => undefined);
        });
      }
      throw err;
    } finally {
      zeroize(payload.masterKey);
    }
  }
}
