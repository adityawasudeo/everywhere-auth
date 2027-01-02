import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  SyncAcceptedItem,
  SyncPullItem,
  SyncPushItem,
  SyncRotateItem,
} from '@everywhere-auth/core/sync-server';
import type {
  CreatePairingResult,
  CreateVaultResult,
  JoinPairingResult,
  PairingSessionRow,
  PairingStatus,
  RotateVaultResult,
  SyncBatchResult,
  SyncRepository,
  VaultRow,
} from './repository.js';

interface RawVaultRow {
  vault_id: string;
  auth_verifier: string;
  current_seq: number;
  created_at: number;
  updated_at: number;
}

interface RawRecordRow {
  record_id: string;
  server_seq: number;
  client_revision: number;
  ciphertext: string;
}

interface RawPairingRow {
  pair_id: string;
  vault_id: string;
  host_token_hash: string;
  join_token_hash: string | null;
  pk1: string;
  pk2: string | null;
  device_label: string | null;
  ciphertext: string | null;
  status: PairingStatus;
  expires_at: number;
  created_at: number;
}

function mapVault(row: RawVaultRow): VaultRow {
  return {
    vaultId: row.vault_id,
    authVerifier: row.auth_verifier,
    currentSeq: row.current_seq,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRecord(row: RawRecordRow): SyncPullItem {
  return {
    recordId: row.record_id,
    serverSeq: row.server_seq,
    clientRevision: row.client_revision,
    ciphertext: row.ciphertext,
  };
}

function mapPairing(row: RawPairingRow): PairingSessionRow {
  return {
    pairId: row.pair_id,
    vaultId: row.vault_id,
    hostTokenHash: row.host_token_hash,
    joinTokenHash: row.join_token_hash,
    pk1: row.pk1,
    pk2: row.pk2,
    deviceLabel: row.device_label,
    ciphertext: row.ciphertext,
    status: row.status,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

/**
 * `node:sqlite` (`DatabaseSync`) WAL-mode repository implementation.
 * Zero native C++ build dependencies on Node >= 22.13.
 */
export class SqliteSyncRepository implements SyncRepository {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.migrate();
  }

  private safeRollback(): void {
    try {
      this.db.exec('ROLLBACK;');
    } catch {
      // Transaction was already auto-rolled back by SQLite
    }
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS vaults (
        vault_id TEXT PRIMARY KEY,
        auth_verifier TEXT NOT NULL,
        current_seq INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_vaults_auth_verifier
        ON vaults(auth_verifier);

      CREATE TABLE IF NOT EXISTS sync_records (
        vault_id TEXT NOT NULL,
        record_id TEXT NOT NULL,
        server_seq INTEGER NOT NULL,
        client_revision INTEGER NOT NULL,
        ciphertext TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (vault_id, record_id),
        FOREIGN KEY (vault_id) REFERENCES vaults(vault_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_sync_records_vault_seq
        ON sync_records(vault_id, server_seq);

      CREATE TABLE IF NOT EXISTS pairing_sessions (
        pair_id TEXT PRIMARY KEY,
        vault_id TEXT NOT NULL,
        host_token_hash TEXT NOT NULL,
        join_token_hash TEXT,
        pk1 TEXT NOT NULL,
        pk2 TEXT,
        device_label TEXT,
        ciphertext TEXT,
        status TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (vault_id) REFERENCES vaults(vault_id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_pairing_expires
        ON pairing_sessions(expires_at);

      CREATE INDEX IF NOT EXISTS idx_pairing_vault_id
        ON pairing_sessions(vault_id);
    `);
  }

  createVault(
    vaultId: string,
    authVerifier: string,
    maxVaults: number,
    nowMs: number
  ): CreateVaultResult {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const existing = this.db
        .prepare(`SELECT 1 AS found FROM vaults WHERE vault_id = ? OR auth_verifier = ? LIMIT 1`)
        .get(vaultId, authVerifier) as { found: number } | undefined;
      if (existing) {
        this.safeRollback();
        return 'exists';
      }

      const countRow = this.db.prepare(`SELECT COUNT(*) AS cnt FROM vaults`).get() as {
        cnt: number;
      };
      if (countRow.cnt >= maxVaults) {
        this.safeRollback();
        return 'quota_exceeded';
      }

      this.db
        .prepare(
          `INSERT INTO vaults (vault_id, auth_verifier, current_seq, created_at, updated_at)
           VALUES (?, ?, 0, ?, ?)`
        )
        .run(vaultId, authVerifier, nowMs, nowMs);
      this.db.exec('COMMIT;');
      return 'created';
    } catch (err) {
      this.safeRollback();
      throw err;
    }
  }

  getVault(vaultId: string): VaultRow | null {
    const stmt = this.db.prepare(
      `SELECT vault_id, auth_verifier, current_seq, created_at, updated_at
       FROM vaults WHERE vault_id = ?`
    );
    const row = stmt.get(vaultId) as RawVaultRow | undefined;
    return row ? mapVault(row) : null;
  }

  getVaultByAuthVerifier(authVerifier: string): VaultRow | null {
    const stmt = this.db.prepare(
      `SELECT vault_id, auth_verifier, current_seq, created_at, updated_at
       FROM vaults WHERE auth_verifier = ?`
    );
    const row = stmt.get(authVerifier) as RawVaultRow | undefined;
    return row ? mapVault(row) : null;
  }

  deleteVault(vaultId: string): boolean {
    const stmt = this.db.prepare(`DELETE FROM vaults WHERE vault_id = ?`);
    const result = stmt.run(vaultId);
    return Number(result.changes) > 0;
  }

  syncBatch(params: {
    vaultId: string;
    lastKnownSeq: number;
    push: SyncPushItem[];
    maxVaultRecords: number;
    nowMs: number;
  }): SyncBatchResult {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const vaultRow = this.db
        .prepare(`SELECT vault_id, current_seq FROM vaults WHERE vault_id = ?`)
        .get(params.vaultId) as { vault_id: string; current_seq: number } | undefined;
      if (!vaultRow) {
        this.safeRollback();
        return { ok: false, reason: 'not_found' };
      }

      const selectSeq = this.db.prepare(
        `SELECT server_seq FROM sync_records WHERE vault_id = ? AND record_id = ?`
      );
      const conflicts: string[] = [];
      let newRecordsCount = 0;

      for (const item of params.push) {
        const existing = selectSeq.get(params.vaultId, item.recordId) as
          { server_seq: number } | undefined;
        const existingSeq = existing ? existing.server_seq : 0;
        if (!existing) {
          newRecordsCount += 1;
        }
        if (existingSeq !== item.baseSeq) {
          conflicts.push(item.recordId);
        }
      }

      if (conflicts.length > 0) {
        const pull = this.queryConflictPull(params.vaultId, params.lastKnownSeq, conflicts);
        this.safeRollback();
        return {
          ok: false,
          reason: 'conflict',
          currentSeq: vaultRow.current_seq,
          conflicts,
          pull,
        };
      }

      if (newRecordsCount > 0) {
        const countRow = this.db
          .prepare(`SELECT COUNT(*) AS cnt FROM sync_records WHERE vault_id = ?`)
          .get(params.vaultId) as { cnt: number };
        if (countRow.cnt + newRecordsCount > params.maxVaultRecords) {
          this.safeRollback();
          return { ok: false, reason: 'quota_exceeded' };
        }
      }

      let nextSeq = vaultRow.current_seq;
      const accepted: SyncAcceptedItem[] = [];
      const pushedIds = new Set<string>();
      const upsert = this.db.prepare(
        `INSERT INTO sync_records (vault_id, record_id, server_seq, client_revision, ciphertext, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(vault_id, record_id) DO UPDATE SET
           server_seq = excluded.server_seq,
           client_revision = excluded.client_revision,
           ciphertext = excluded.ciphertext,
           updated_at = excluded.updated_at`
      );

      for (const item of params.push) {
        nextSeq += 1;
        upsert.run(
          params.vaultId,
          item.recordId,
          nextSeq,
          item.clientRevision,
          item.ciphertext,
          params.nowMs
        );
        accepted.push({ recordId: item.recordId, serverSeq: nextSeq });
        pushedIds.add(item.recordId);
      }

      if (params.push.length > 0) {
        this.db
          .prepare(`UPDATE vaults SET current_seq = ?, updated_at = ? WHERE vault_id = ?`)
          .run(nextSeq, params.nowMs, params.vaultId);
      }

      const rawPull = this.db
        .prepare(
          `SELECT record_id, server_seq, client_revision, ciphertext
           FROM sync_records
           WHERE vault_id = ? AND server_seq > ?
           ORDER BY server_seq ASC`
        )
        .all(params.vaultId, params.lastKnownSeq) as unknown as RawRecordRow[];

      const pull = rawPull.filter((row) => !pushedIds.has(row.record_id)).map(mapRecord);

      this.db.exec('COMMIT;');
      return {
        ok: true,
        currentSeq: nextSeq,
        accepted,
        pull,
      };
    } catch (err) {
      this.safeRollback();
      throw err;
    }
  }

  private queryConflictPull(
    vaultId: string,
    lastKnownSeq: number,
    conflictIds: string[]
  ): SyncPullItem[] {
    const byId = new Map<string, SyncPullItem>();
    const sinceRows = this.db
      .prepare(
        `SELECT record_id, server_seq, client_revision, ciphertext
         FROM sync_records
         WHERE vault_id = ? AND server_seq > ?
         ORDER BY server_seq ASC`
      )
      .all(vaultId, lastKnownSeq) as unknown as RawRecordRow[];
    for (const row of sinceRows) {
      byId.set(row.record_id, mapRecord(row));
    }

    const selectOne = this.db.prepare(
      `SELECT record_id, server_seq, client_revision, ciphertext
       FROM sync_records
       WHERE vault_id = ? AND record_id = ?`
    );
    for (const id of conflictIds) {
      if (!byId.has(id)) {
        const row = selectOne.get(vaultId, id) as RawRecordRow | undefined;
        if (row) {
          byId.set(row.record_id, mapRecord(row));
        }
      }
    }
    return Array.from(byId.values()).sort((a, b) => a.serverSeq - b.serverSeq);
  }

  rotateVault(params: {
    vaultId: string;
    newAuthVerifier: string;
    expectedSeq: number;
    records: SyncRotateItem[];
    nowMs: number;
  }): RotateVaultResult {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const vaultRow = this.db
        .prepare(`SELECT vault_id, current_seq FROM vaults WHERE vault_id = ?`)
        .get(params.vaultId) as { vault_id: string; current_seq: number } | undefined;
      if (!vaultRow) {
        this.safeRollback();
        return { ok: false, reason: 'not_found' };
      }
      if (vaultRow.current_seq !== params.expectedSeq) {
        this.safeRollback();
        return { ok: false, reason: 'conflict' };
      }

      const nextSeq = vaultRow.current_seq + 1;
      this.db
        .prepare(
          `UPDATE vaults
           SET auth_verifier = ?, current_seq = ?, updated_at = ?
           WHERE vault_id = ?`
        )
        .run(params.newAuthVerifier, nextSeq, params.nowMs, params.vaultId);

      // Invalidate any active pairing sessions bound to the revoked key
      this.db.prepare(`DELETE FROM pairing_sessions WHERE vault_id = ?`).run(params.vaultId);

      this.db.prepare(`DELETE FROM sync_records WHERE vault_id = ?`).run(params.vaultId);

      const insert = this.db.prepare(
        `INSERT INTO sync_records (vault_id, record_id, server_seq, client_revision, ciphertext, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      );
      for (const rec of params.records) {
        insert.run(
          params.vaultId,
          rec.recordId,
          nextSeq,
          rec.clientRevision,
          rec.ciphertext,
          params.nowMs
        );
      }

      this.db.exec('COMMIT;');
      return { ok: true, currentSeq: nextSeq };
    } catch (err) {
      this.safeRollback();
      throw err;
    }
  }

  createPairingSession(params: {
    pairId: string;
    vaultId: string;
    hostTokenHash: string;
    pk1: string;
    expiresAt: number;
    maxActivePerVault: number;
    nowMs: number;
  }): CreatePairingResult {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      this.db
        .prepare(`DELETE FROM pairing_sessions WHERE vault_id = ? AND expires_at <= ?`)
        .run(params.vaultId, params.nowMs);

      const existing = this.db
        .prepare(`SELECT 1 AS found FROM pairing_sessions WHERE pair_id = ? LIMIT 1`)
        .get(params.pairId) as { found: number } | undefined;
      if (existing) {
        this.safeRollback();
        return 'exists';
      }

      const activeRow = this.db
        .prepare(`SELECT COUNT(*) AS cnt FROM pairing_sessions WHERE vault_id = ?`)
        .get(params.vaultId) as { cnt: number };
      if (activeRow.cnt >= params.maxActivePerVault) {
        this.safeRollback();
        return 'quota_exceeded';
      }

      this.db
        .prepare(
          `INSERT INTO pairing_sessions
             (pair_id, vault_id, host_token_hash, pk1, status, expires_at, created_at)
           VALUES (?, ?, ?, ?, 'waiting', ?, ?)`
        )
        .run(
          params.pairId,
          params.vaultId,
          params.hostTokenHash,
          params.pk1,
          params.expiresAt,
          params.nowMs
        );
      this.db.exec('COMMIT;');
      return 'created';
    } catch (err) {
      this.safeRollback();
      throw err;
    }
  }

  getPairingSession(pairId: string): PairingSessionRow | null {
    const row = this.db
      .prepare(
        `SELECT pair_id, vault_id, host_token_hash, join_token_hash, pk1, pk2,
                device_label, ciphertext, status, expires_at, created_at
         FROM pairing_sessions WHERE pair_id = ?`
      )
      .get(pairId) as RawPairingRow | undefined;
    return row ? mapPairing(row) : null;
  }

  joinPairingSession(params: {
    pairId: string;
    pk2: string;
    joinTokenHash: string;
    deviceLabel: string;
    nowMs: number;
  }): JoinPairingResult {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const row = this.getPairingSession(params.pairId);
      if (!row) {
        this.safeRollback();
        return { status: 'not_found' };
      }
      if (row.expiresAt <= params.nowMs) {
        this.db.prepare(`DELETE FROM pairing_sessions WHERE pair_id = ?`).run(params.pairId);
        this.db.exec('COMMIT;');
        return { status: 'expired' };
      }
      if (row.status !== 'waiting') {
        this.safeRollback();
        return { status: 'conflict' };
      }
      this.db
        .prepare(
          `UPDATE pairing_sessions
           SET pk2 = ?, join_token_hash = ?, device_label = ?, status = 'joined'
           WHERE pair_id = ?`
        )
        .run(params.pk2, params.joinTokenHash, params.deviceLabel, params.pairId);
      this.db.exec('COMMIT;');
      return { status: 'ok', expiresAt: row.expiresAt };
    } catch (err) {
      this.safeRollback();
      throw err;
    }
  }

  completePairingSession(params: {
    pairId: string;
    ciphertext: string;
    nowMs: number;
  }): 'ok' | 'not_found' | 'expired' | 'conflict' {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const row = this.getPairingSession(params.pairId);
      if (!row) {
        this.safeRollback();
        return 'not_found';
      }
      if (row.expiresAt <= params.nowMs) {
        this.db.prepare(`DELETE FROM pairing_sessions WHERE pair_id = ?`).run(params.pairId);
        this.db.exec('COMMIT;');
        return 'expired';
      }
      if (row.status !== 'joined') {
        this.safeRollback();
        return 'conflict';
      }
      this.db
        .prepare(
          `UPDATE pairing_sessions
           SET ciphertext = ?, status = 'completed'
           WHERE pair_id = ?`
        )
        .run(params.ciphertext, params.pairId);
      this.db.exec('COMMIT;');
      return 'ok';
    } catch (err) {
      this.safeRollback();
      throw err;
    }
  }

  consumePairingBlob(params: {
    pairId: string;
    nowMs: number;
  }):
    | { status: 'waiting_approval' }
    | { status: 'completed'; ciphertext: string }
    | { status: 'not_found' }
    | { status: 'expired' } {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const row = this.getPairingSession(params.pairId);
      if (!row) {
        this.safeRollback();
        return { status: 'not_found' };
      }
      if (row.expiresAt <= params.nowMs) {
        this.db.prepare(`DELETE FROM pairing_sessions WHERE pair_id = ?`).run(params.pairId);
        this.db.exec('COMMIT;');
        return { status: 'expired' };
      }
      if (row.status !== 'completed' || !row.ciphertext) {
        this.safeRollback();
        return { status: 'waiting_approval' };
      }
      const ciphertext = row.ciphertext;
      // Single-use: immediately delete row upon delivering the pairing blob
      this.db.prepare(`DELETE FROM pairing_sessions WHERE pair_id = ?`).run(params.pairId);
      this.db.exec('COMMIT;');
      return { status: 'completed', ciphertext };
    } catch (err) {
      this.safeRollback();
      throw err;
    }
  }

  deletePairingSession(pairId: string): boolean {
    const result = this.db.prepare(`DELETE FROM pairing_sessions WHERE pair_id = ?`).run(pairId);
    return Number(result.changes) > 0;
  }

  purgeExpiredPairings(nowMs: number): number {
    const result = this.db.prepare(`DELETE FROM pairing_sessions WHERE expires_at <= ?`).run(nowMs);
    return Number(result.changes);
  }

  close(): void {
    this.db.close();
  }
}
