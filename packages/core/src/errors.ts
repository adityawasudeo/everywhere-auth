export type CoreErrorCode =
  | 'INVALID_BASE32'
  | 'INVALID_OTPAUTH_URI'
  | 'INVALID_MIGRATION_URI'
  | 'INVALID_QR_TRANSFER_FRAME'
  | 'INVALID_OTP_PARAMS'
  | 'VAULT_CRYPTO_ERROR'
  | 'INVALID_PASSPHRASE_OR_CORRUPT_FILE'
  | 'WEAK_PASSPHRASE'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'VAULT_LOCKED'
  | 'ACCOUNT_NOT_FOUND'
  | 'INVALID_ACCOUNT'
  | 'INVALID_IMPORT_RESOLUTION'
  | 'SYNC_ERROR'
  | 'SYNC_AUTH_ERROR'
  | 'SYNC_CONFLICT_ERROR'
  | 'SYNC_PAIRING_ERROR'
  | 'INVALID_RECOVERY_KEY'
  | 'SYNC_NETWORK_ERROR';

/** Base error class for all domain errors in `@everywhere-auth/core`. */
export class CoreError extends Error {
  readonly code: CoreErrorCode;

  constructor(code: CoreErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}

export class InvalidBase32Error extends CoreError {
  readonly invalidChar?: string;

  constructor(message: string, invalidChar?: string) {
    super('INVALID_BASE32', message);
    this.invalidChar = invalidChar;
  }
}

export class InvalidOtpAuthUriError extends CoreError {
  constructor(message: string, options?: { cause?: unknown }) {
    super('INVALID_OTPAUTH_URI', message, options);
  }
}

export class InvalidMigrationUriError extends CoreError {
  constructor(message: string, options?: { cause?: unknown }) {
    super('INVALID_MIGRATION_URI', message, options);
  }
}

export class InvalidQrTransferFrameError extends CoreError {
  constructor(message: string, options?: { cause?: unknown }) {
    super('INVALID_QR_TRANSFER_FRAME', message, options);
  }
}

export class InvalidOtpParamsError extends CoreError {
  constructor(message: string) {
    super('INVALID_OTP_PARAMS', message);
  }
}

export class VaultCryptoError extends CoreError {
  constructor(message: string, options?: { cause?: unknown }) {
    super('VAULT_CRYPTO_ERROR', message, options);
  }
}

export class InvalidPassphraseOrCorruptFileError extends CoreError {
  constructor(
    message = 'Invalid passphrase or corrupted export file',
    options?: { cause?: unknown }
  ) {
    super('INVALID_PASSPHRASE_OR_CORRUPT_FILE', message, options);
  }
}

export class WeakPassphraseError extends CoreError {
  constructor(message = 'Passphrase does not meet minimum length requirements') {
    super('WEAK_PASSPHRASE', message);
  }
}

export class UnsupportedSchemaVersionError extends CoreError {
  constructor(version: number | string) {
    super('UNSUPPORTED_SCHEMA_VERSION', `Unsupported schema version: ${String(version)}`);
  }
}

export class VaultLockedError extends CoreError {
  constructor(message = 'Vault is locked; initialize or unlock before accessing accounts') {
    super('VAULT_LOCKED', message);
  }
}

export class AccountNotFoundError extends CoreError {
  constructor(id: string) {
    super('ACCOUNT_NOT_FOUND', `Account not found: ${id}`);
  }
}

export class InvalidAccountError extends CoreError {
  constructor(message: string) {
    super('INVALID_ACCOUNT', message);
  }
}

export class InvalidImportResolutionError extends CoreError {
  constructor(message: string) {
    super('INVALID_IMPORT_RESOLUTION', message);
  }
}

export class SyncError extends CoreError {
  constructor(message: string, code: CoreErrorCode = 'SYNC_ERROR', options?: { cause?: unknown }) {
    super(code, message, options);
  }
}

export class SyncAuthError extends SyncError {
  constructor(message = 'Sync authentication failed', options?: { cause?: unknown }) {
    super(message, 'SYNC_AUTH_ERROR', options);
  }
}

export class SyncConflictError extends SyncError {
  readonly conflicts: string[];

  constructor(
    message = 'Sync conflict could not be resolved after retries',
    conflicts: string[] = [],
    options?: { cause?: unknown }
  ) {
    super(message, 'SYNC_CONFLICT_ERROR', options);
    this.conflicts = conflicts;
  }
}

export class SyncPairingError extends SyncError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, 'SYNC_PAIRING_ERROR', options);
  }
}

export class InvalidRecoveryKeyError extends SyncError {
  constructor(message = 'Invalid sync recovery key', options?: { cause?: unknown }) {
    super(message, 'INVALID_RECOVERY_KEY', options);
  }
}

export class SyncNetworkError extends SyncError {
  readonly status?: number;

  constructor(message: string, status?: number, options?: { cause?: unknown }) {
    super(message, 'SYNC_NETWORK_ERROR', options);
    this.status = status;
  }
}
