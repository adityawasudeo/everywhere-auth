import type { PlatformAdapter } from '@everywhere-auth/platform';
import { matchBrand } from '../brands/matcher.js';
import { AES_GCM_KEY_BYTES } from '../crypto/aead.js';
import { base64ToBytes, bytesToBase64, zeroize } from '../crypto/encoding.js';
import { exportVaultToEwa, importVaultFromEwa } from '../crypto/export-codec.js';
import { decodeVaultEnvelope, encodeVaultEnvelope, generateVek } from '../crypto/vault-codec.js';
import {
  AccountNotFoundError,
  InvalidAccountError,
  VaultCryptoError,
  VaultLockedError,
} from '../errors.js';
import { normalizeBase32 } from '../otp/base32.js';
import { DEFAULT_TOTP_PERIOD, MAX_TOTP_PERIOD, MIN_TOTP_PERIOD } from '../otp/totp.js';
import {
  analyzeImport,
  applyImportMerge,
  type ConflictResolutionAction,
  type ImportAnalysis,
  type ImportSummary,
} from './import-merge.js';
import {
  AccountRecordSchema,
  MAX_ACCOUNT_ID_LENGTH,
  MAX_DISPLAY_NAME_LENGTH,
  MAX_ISSUER_LENGTH,
  MAX_VAULT_ACCOUNTS,
  type AccountRecord,
  type CreateAccountInput,
  type UpdateAccountInput,
  type VaultPayloadV1,
} from './schema.js';

export const VEK_STORAGE_KEY = 'ewa_vek_v1';

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

function cloneAccount(account: AccountRecord): AccountRecord {
  return { ...account };
}

function cloneVault(vault: VaultPayloadV1): VaultPayloadV1 {
  return {
    schemaVersion: vault.schemaVersion,
    vaultId: vault.vaultId,
    accounts: vault.accounts.map(cloneAccount),
  };
}

function compareIsoStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Encrypted vault service orchestrating `PlatformAdapter` storage, CRUD, and `.ewa` backups. */
export class VaultService {
  private readonly platform: PlatformAdapter;
  private readonly generateId: () => string;
  private vek: Uint8Array | null = null;
  private vault: VaultPayloadV1 | null = null;
  private mutationQueue: Promise<void> = Promise.resolve();

  constructor(platform: PlatformAdapter, options?: { idGenerator?: () => string }) {
    this.platform = platform;
    this.generateId = options?.idGenerator ?? (() => globalThis.crypto.randomUUID());
  }

  private runSerialized<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutationQueue.then(fn, fn);
    this.mutationQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  isUnlocked(): boolean {
    return this.vek !== null && this.vault !== null;
  }

  /** Load or initialize the VEK and encrypted vault from platform storage. */
  async initialize(): Promise<VaultPayloadV1> {
    const existingVekB64 = await this.platform.secureStorage.getSecret(VEK_STORAGE_KEY);
    const encryptedBytes = await this.platform.vaultStorage.readEncryptedVault();

    if (existingVekB64 === null && encryptedBytes !== null) {
      throw new VaultCryptoError('Encrypted vault exists but VEK is missing from secure storage');
    }

    const vek = existingVekB64 === null ? generateVek() : base64ToBytes(existingVekB64);
    try {
      if (vek.byteLength !== AES_GCM_KEY_BYTES) {
        throw new VaultCryptoError(`Invalid VEK length: expected ${AES_GCM_KEY_BYTES} bytes`);
      }

      if (existingVekB64 === null) {
        await this.platform.secureStorage.setSecret(VEK_STORAGE_KEY, bytesToBase64(vek));
      }

      let loadedVault: VaultPayloadV1;
      if (encryptedBytes === null) {
        loadedVault = {
          schemaVersion: 1,
          vaultId: this.generateId(),
          accounts: [],
        };
        const encoded = await encodeVaultEnvelope(loadedVault, vek);
        await this.platform.vaultStorage.writeEncryptedVault(encoded);
      } else {
        loadedVault = await decodeVaultEnvelope(encryptedBytes, vek);
      }

      if (this.vek !== null) {
        zeroize(this.vek);
      }
      this.vek = vek;
      this.vault = loadedVault;
      return cloneVault(loadedVault);
    } catch (err) {
      zeroize(vek);
      throw err;
    }
  }

  /**
   * Initialize or unlock the vault using a caller-supplied 256-bit VEK
   * (used when the VEK is managed externally, e.g. passphrase-wrapped + session-cached).
   * Does NOT read or write `VEK_STORAGE_KEY` in `secureStorage`.
   */
  async initializeWithVek(vekBytes: Uint8Array): Promise<VaultPayloadV1> {
    if (vekBytes.byteLength !== AES_GCM_KEY_BYTES) {
      throw new VaultCryptoError(`Invalid VEK length: expected ${AES_GCM_KEY_BYTES} bytes`);
    }

    const vek = new Uint8Array(vekBytes);
    try {
      const encryptedBytes = await this.platform.vaultStorage.readEncryptedVault();
      let loadedVault: VaultPayloadV1;
      if (encryptedBytes === null) {
        loadedVault = {
          schemaVersion: 1,
          vaultId: this.generateId(),
          accounts: [],
        };
        const encoded = await encodeVaultEnvelope(loadedVault, vek);
        await this.platform.vaultStorage.writeEncryptedVault(encoded);
      } else {
        loadedVault = await decodeVaultEnvelope(encryptedBytes, vek);
      }

      if (this.vek !== null) {
        zeroize(this.vek);
      }
      this.vek = vek;
      this.vault = loadedVault;
      return cloneVault(loadedVault);
    } catch (err) {
      zeroize(vek);
      throw err;
    }
  }

  /**
   * Returns a fresh copy of the active 256-bit VEK while unlocked.
   * Callers MUST zeroize the returned buffer after wrapping or caching.
   */
  exportVekCopy(): Uint8Array {
    const { vek } = this.requireUnlocked();
    return new Uint8Array(vek);
  }

  /** Zeroize in-memory VEK and clear unlocked vault state. */
  lock(): void {
    if (this.vek !== null) {
      zeroize(this.vek);
      this.vek = null;
    }
    this.vault = null;
  }

  private requireUnlocked(): { vek: Uint8Array; vault: VaultPayloadV1 } {
    if (this.vek === null || this.vault === null) {
      throw new VaultLockedError();
    }
    return { vek: this.vek, vault: this.vault };
  }

  private async commitVault(nextVault: VaultPayloadV1, vek: Uint8Array): Promise<void> {
    const encoded = await encodeVaultEnvelope(nextVault, vek);
    await this.platform.vaultStorage.writeEncryptedVault(encoded);
    this.vault = nextVault;
  }

  listAccounts(options?: {
    query?: string;
    sortBy?: 'displayName' | 'issuer' | 'createdAt';
  }): AccountRecord[] {
    const { vault } = this.requireUnlocked();
    const query = options?.query?.trim().toLowerCase() ?? '';
    const sortBy = options?.sortBy ?? 'displayName';

    const filtered = vault.accounts.filter((account) => {
      if (account.deletedAt !== null) {
        return false;
      }
      if (!query) {
        return true;
      }
      return (
        account.displayName.toLowerCase().includes(query) ||
        account.issuer.toLowerCase().includes(query) ||
        account.accountId.toLowerCase().includes(query)
      );
    });

    filtered.sort((a, b) => {
      if (sortBy === 'issuer') {
        return (
          a.issuer.localeCompare(b.issuer) ||
          a.displayName.localeCompare(b.displayName) ||
          compareIsoStrings(a.id, b.id)
        );
      }
      if (sortBy === 'createdAt') {
        return compareIsoStrings(a.createdAt, b.createdAt) || compareIsoStrings(a.id, b.id);
      }
      return a.displayName.localeCompare(b.displayName) || compareIsoStrings(a.id, b.id);
    });

    return filtered.map(cloneAccount);
  }

  getAccount(id: string): AccountRecord | null {
    const { vault } = this.requireUnlocked();
    const found = vault.accounts.find((a) => a.id === id && a.deletedAt === null);
    return found ? cloneAccount(found) : null;
  }

  getVaultId(): string {
    const { vault } = this.requireUnlocked();
    return vault.vaultId;
  }

  /** Return clones of all vault records, including soft-deleted sync tombstones. */
  getAllRecordsIncludingTombstones(): AccountRecord[] {
    const { vault } = this.requireUnlocked();
    return vault.accounts.map(cloneAccount);
  }

  /**
   * Atomically persist a full merged set of account records (active + tombstones)
   * without bumping revisions, used by `SyncService` after delta merge.
   */
  applySyncedRecords(records: AccountRecord[]): Promise<void> {
    return this.runSerialized(async () => {
      const { vek, vault } = this.requireUnlocked();
      if (records.length > MAX_VAULT_ACCOUNTS) {
        throw new InvalidAccountError(
          `Synced vault exceeds maximum ${MAX_VAULT_ACCOUNTS} accounts`
        );
      }
      const seenIds = new Set<string>();
      const validated: AccountRecord[] = [];
      for (const record of records) {
        const parsed = AccountRecordSchema.safeParse(record);
        if (!parsed.success) {
          throw new InvalidAccountError(
            `Invalid synced record: ${parsed.error.issues[0]?.message ?? 'schema validation failed'}`
          );
        }
        if (seenIds.has(parsed.data.id)) {
          throw new InvalidAccountError(
            `Duplicate account ID in synced records: ${parsed.data.id}`
          );
        }
        seenIds.add(parsed.data.id);
        validated.push(
          parsed.data.deletedAt !== null ? { ...parsed.data, secret: '' } : parsed.data
        );
      }
      await this.commitVault({ ...vault, accounts: validated }, vek);
    });
  }

  addAccount(input: CreateAccountInput): Promise<AccountRecord> {
    return this.runSerialized(async () => {
      const { vek, vault } = this.requireUnlocked();

      const displayName = input.displayName.trim();
      if (!displayName || displayName.length > MAX_DISPLAY_NAME_LENGTH) {
        throw new InvalidAccountError(
          `Account displayName must be between 1 and ${MAX_DISPLAY_NAME_LENGTH} characters`
        );
      }

      const issuer = (input.issuer ?? '').trim();
      if (issuer.length > MAX_ISSUER_LENGTH) {
        throw new InvalidAccountError(`Account issuer must be at most ${MAX_ISSUER_LENGTH} chars`);
      }

      const accountId = (input.accountId ?? '').trim();
      if (accountId.length > MAX_ACCOUNT_ID_LENGTH) {
        throw new InvalidAccountError(
          `Account accountId must be at most ${MAX_ACCOUNT_ID_LENGTH} chars`
        );
      }

      const secret = normalizeBase32(input.secret);
      const type = input.type ?? 'totp';
      const algorithm = input.algorithm ?? 'SHA-1';
      const digits = input.digits ?? 6;
      const period = input.period ?? DEFAULT_TOTP_PERIOD;

      if (!Number.isInteger(period) || period < MIN_TOTP_PERIOD || period > MAX_TOTP_PERIOD) {
        throw new InvalidAccountError(
          `Period must be an integer between ${MIN_TOTP_PERIOD} and ${MAX_TOTP_PERIOD}`
        );
      }

      let counter: number | undefined;
      if (type === 'hotp') {
        counter = input.counter ?? 0;
        if (!Number.isSafeInteger(counter) || counter < 0) {
          throw new InvalidAccountError('HOTP counter must be a non-negative safe integer');
        }
      }

      if (input.customColor !== undefined && !HEX_COLOR_RE.test(input.customColor)) {
        throw new InvalidAccountError('customColor must be a #RRGGBB hex string');
      }

      let brandSlug = input.brandSlug?.trim() || undefined;
      if (brandSlug === undefined) {
        const matched = matchBrand({ issuer, accountId, displayName });
        if (matched.slug !== null) {
          brandSlug = matched.slug;
        }
      }

      const nowIso = new Date(this.platform.clock.now()).toISOString();
      const candidate: AccountRecord = {
        id: this.generateId(),
        displayName,
        issuer,
        accountId,
        secret,
        type,
        algorithm,
        digits,
        period,
        ...(counter !== undefined ? { counter } : {}),
        ...(brandSlug !== undefined ? { brandSlug } : {}),
        ...(input.customColor !== undefined ? { customColor: input.customColor } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
        deletedAt: null,
        revision: 1,
      };

      const parsed = AccountRecordSchema.safeParse(candidate);
      if (!parsed.success) {
        throw new InvalidAccountError(
          `Invalid account fields: ${parsed.error.issues[0]?.message ?? 'schema validation failed'}`
        );
      }

      const record = parsed.data;
      const nextVault: VaultPayloadV1 = {
        ...vault,
        accounts: [...vault.accounts, record],
      };
      await this.commitVault(nextVault, vek);
      return cloneAccount(record);
    });
  }

  updateAccount(id: string, patch: UpdateAccountInput): Promise<AccountRecord> {
    return this.runSerialized(async () => {
      const { vek, vault } = this.requireUnlocked();
      const idx = vault.accounts.findIndex((a) => a.id === id && a.deletedAt === null);
      if (idx === -1) {
        throw new AccountNotFoundError(id);
      }

      const current = vault.accounts[idx]!;
      let displayName = current.displayName;
      if (patch.displayName !== undefined) {
        displayName = patch.displayName.trim();
        if (!displayName || displayName.length > MAX_DISPLAY_NAME_LENGTH) {
          throw new InvalidAccountError(
            `Account displayName must be between 1 and ${MAX_DISPLAY_NAME_LENGTH} characters`
          );
        }
      }

      const issuer = patch.issuer !== undefined ? patch.issuer.trim() : current.issuer;
      if (issuer.length > MAX_ISSUER_LENGTH) {
        throw new InvalidAccountError(`Account issuer must be at most ${MAX_ISSUER_LENGTH} chars`);
      }

      const accountId = patch.accountId !== undefined ? patch.accountId.trim() : current.accountId;
      if (accountId.length > MAX_ACCOUNT_ID_LENGTH) {
        throw new InvalidAccountError(
          `Account accountId must be at most ${MAX_ACCOUNT_ID_LENGTH} chars`
        );
      }

      let brandSlug = current.brandSlug;
      if (patch.brandSlug === null) {
        brandSlug = undefined;
      } else if (patch.brandSlug !== undefined) {
        brandSlug = patch.brandSlug.trim() || undefined;
      }

      let customColor = current.customColor;
      if (patch.customColor === null) {
        customColor = undefined;
      } else if (patch.customColor !== undefined) {
        if (!HEX_COLOR_RE.test(patch.customColor)) {
          throw new InvalidAccountError('customColor must be a #RRGGBB hex string');
        }
        customColor = patch.customColor;
      }

      const nowIso = new Date(this.platform.clock.now()).toISOString();
      const candidate: AccountRecord = {
        ...current,
        displayName,
        issuer,
        accountId,
        createdAt: current.createdAt,
        updatedAt: nowIso,
        revision: current.revision + 1,
      };

      if (brandSlug !== undefined) {
        candidate.brandSlug = brandSlug;
      } else {
        delete candidate.brandSlug;
      }

      if (customColor !== undefined) {
        candidate.customColor = customColor;
      } else {
        delete candidate.customColor;
      }

      const parsed = AccountRecordSchema.safeParse(candidate);
      if (!parsed.success) {
        throw new InvalidAccountError(
          `Invalid account update: ${parsed.error.issues[0]?.message ?? 'schema validation failed'}`
        );
      }

      const updated = parsed.data;
      const nextAccounts = vault.accounts.slice();
      nextAccounts[idx] = updated;
      await this.commitVault({ ...vault, accounts: nextAccounts }, vek);
      return cloneAccount(updated);
    });
  }

  deleteAccount(id: string): Promise<void> {
    return this.runSerialized(async () => {
      const { vek, vault } = this.requireUnlocked();
      const idx = vault.accounts.findIndex((a) => a.id === id && a.deletedAt === null);
      if (idx === -1) {
        throw new AccountNotFoundError(id);
      }

      const current = vault.accounts[idx]!;
      const nowIso = new Date(this.platform.clock.now()).toISOString();
      const nextAccounts = vault.accounts.slice();
      // Scrub live 2FA secret when converting to a Phase 2 sync tombstone
      nextAccounts[idx] = {
        ...current,
        secret: '',
        deletedAt: nowIso,
        updatedAt: nowIso,
        revision: current.revision + 1,
      };

      await this.commitVault({ ...vault, accounts: nextAccounts }, vek);
    });
  }

  incrementHotpCounter(id: string): Promise<AccountRecord> {
    return this.runSerialized(async () => {
      const { vek, vault } = this.requireUnlocked();
      const idx = vault.accounts.findIndex((a) => a.id === id && a.deletedAt === null);
      if (idx === -1) {
        throw new AccountNotFoundError(id);
      }

      const current = vault.accounts[idx]!;
      if (current.type !== 'hotp') {
        throw new InvalidAccountError(`Account ${id} is not an HOTP account`);
      }

      const nowIso = new Date(this.platform.clock.now()).toISOString();
      const updated: AccountRecord = {
        ...current,
        counter: (current.counter ?? 0) + 1,
        updatedAt: nowIso,
        revision: current.revision + 1,
      };

      const nextAccounts = vault.accounts.slice();
      nextAccounts[idx] = updated;
      await this.commitVault({ ...vault, accounts: nextAccounts }, vek);
      return cloneAccount(updated);
    });
  }

  async exportEncrypted(passphrase: string): Promise<Uint8Array> {
    const { vault } = this.requireUnlocked();
    return exportVaultToEwa(vault.accounts, passphrase, this.platform.clock);
  }

  async previewImport(ewaBytes: Uint8Array, passphrase: string): Promise<ImportAnalysis> {
    const { vault } = this.requireUnlocked();
    const payload = await importVaultFromEwa(ewaBytes, passphrase);
    return analyzeImport(vault.accounts, payload.accounts);
  }

  commitImport(
    analysis: ImportAnalysis,
    resolutions: ReadonlyMap<number, ConflictResolutionAction>
  ): Promise<ImportSummary> {
    return this.runSerialized(async () => {
      const { vek, vault } = this.requireUnlocked();
      const { accounts, summary } = applyImportMerge(
        vault.accounts,
        analysis,
        resolutions,
        this.platform.clock,
        this.generateId
      );
      await this.commitVault({ ...vault, accounts }, vek);
      return summary;
    });
  }

  async wipeAllData(): Promise<void> {
    this.lock();
    try {
      await this.platform.vaultStorage.deleteVault();
    } finally {
      await this.platform.secureStorage.clearAll();
    }
  }
}
