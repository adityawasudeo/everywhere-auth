import type {
  SyncAcceptedItem,
  SyncPullItem,
  SyncPushItem,
  SyncRotateItem,
} from '@everywhere-auth/core/sync-server';

export interface VaultRow {
  vaultId: string;
  authVerifier: string;
  currentSeq: number;
  createdAt: number;
  updatedAt: number;
}

export type PairingStatus = 'waiting' | 'joined' | 'completed';

export interface PairingSessionRow {
  pairId: string;
  vaultId: string;
  hostTokenHash: string;
  joinTokenHash: string | null;
  pk1: string;
  pk2: string | null;
  deviceLabel: string | null;
  ciphertext: string | null;
  status: PairingStatus;
  expiresAt: number;
  createdAt: number;
}

export type CreateVaultResult = 'created' | 'exists' | 'quota_exceeded';

export type CreatePairingResult = 'created' | 'exists' | 'quota_exceeded';

export type JoinPairingResult =
  | { status: 'ok'; expiresAt: number }
  | { status: 'not_found' }
  | { status: 'expired' }
  | { status: 'conflict' };

export type SyncBatchResult =
  | {
      ok: true;
      currentSeq: number;
      accepted: SyncAcceptedItem[];
      pull: SyncPullItem[];
    }
  | {
      ok: false;
      reason: 'not_found';
    }
  | {
      ok: false;
      reason: 'quota_exceeded';
    }
  | {
      ok: false;
      reason: 'conflict';
      currentSeq: number;
      conflicts: string[];
      pull: SyncPullItem[];
    };

export type RotateVaultResult =
  { ok: true; currentSeq: number } | { ok: false; reason: 'not_found' | 'conflict' };

export type MaybePromise<T> = T | Promise<T>;

/** Storage-agnostic async-compatible repository contract (SQLite default, Postgres-ready). */
export interface SyncRepository {
  createVault(
    vaultId: string,
    authVerifier: string,
    maxVaults: number,
    nowMs: number
  ): MaybePromise<CreateVaultResult>;
  getVault(vaultId: string): MaybePromise<VaultRow | null>;
  getVaultByAuthVerifier(authVerifier: string): MaybePromise<VaultRow | null>;
  deleteVault(vaultId: string): MaybePromise<boolean>;

  syncBatch(params: {
    vaultId: string;
    lastKnownSeq: number;
    push: SyncPushItem[];
    maxVaultRecords: number;
    nowMs: number;
  }): MaybePromise<SyncBatchResult>;

  rotateVault(params: {
    vaultId: string;
    newAuthVerifier: string;
    expectedSeq: number;
    records: SyncRotateItem[];
    nowMs: number;
  }): MaybePromise<RotateVaultResult>;

  createPairingSession(params: {
    pairId: string;
    vaultId: string;
    hostTokenHash: string;
    pk1: string;
    expiresAt: number;
    maxActivePerVault: number;
    nowMs: number;
  }): MaybePromise<CreatePairingResult>;

  getPairingSession(pairId: string): MaybePromise<PairingSessionRow | null>;

  joinPairingSession(params: {
    pairId: string;
    pk2: string;
    joinTokenHash: string;
    deviceLabel: string;
    nowMs: number;
  }): MaybePromise<JoinPairingResult>;

  completePairingSession(params: {
    pairId: string;
    ciphertext: string;
    nowMs: number;
  }): MaybePromise<'ok' | 'not_found' | 'expired' | 'conflict'>;

  consumePairingBlob(params: {
    pairId: string;
    nowMs: number;
  }): MaybePromise<
    | { status: 'waiting_approval' }
    | { status: 'completed'; ciphertext: string }
    | { status: 'not_found' }
    | { status: 'expired' }
  >;

  deletePairingSession(pairId: string): MaybePromise<boolean>;
  purgeExpiredPairings(nowMs: number): MaybePromise<number>;
  close(): MaybePromise<void>;
}
