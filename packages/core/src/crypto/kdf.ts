import { argon2id } from 'hash-wasm';
import { VaultCryptoError, WeakPassphraseError } from '../errors.js';
import {
  base64ToBytes,
  bytesToBase64,
  constantTimeEqual,
  randomBytes,
  zeroize,
} from './encoding.js';
export { deriveHkdfKey } from './hkdf.js';

/** Fixed OWASP Argon2id parameters (locked across all platforms). */
export const ARGON2ID_PARAMS = {
  memoryKiB: 65536,
  iterations: 3,
  parallelism: 1,
  hashLength: 32,
} as const;

export const ARGON2ID_SALT_BYTES = 16;

export interface PinHashRecord {
  algorithm: 'argon2id';
  salt: string;
  hash: string;
}

/** Derive a 32-byte key from a passphrase and 16-byte salt using fixed-parameter Argon2id. */
export async function deriveArgon2idKey(passphrase: string, salt: Uint8Array): Promise<Uint8Array> {
  if (salt.byteLength !== ARGON2ID_SALT_BYTES) {
    throw new VaultCryptoError(
      `Argon2id salt must be ${ARGON2ID_SALT_BYTES} bytes; got ${salt.byteLength}`
    );
  }

  return argon2id({
    password: passphrase,
    salt,
    parallelism: ARGON2ID_PARAMS.parallelism,
    iterations: ARGON2ID_PARAMS.iterations,
    memorySize: ARGON2ID_PARAMS.memoryKiB,
    hashLength: ARGON2ID_PARAMS.hashLength,
    outputType: 'binary',
  });
}

/** Hash a local App Lock PIN using Argon2id with a 16-byte salt. */
export async function hashPin(pin: string, salt?: Uint8Array): Promise<PinHashRecord> {
  if (pin.length === 0) {
    throw new WeakPassphraseError('PIN must not be empty');
  }
  const actualSalt = salt ?? randomBytes(ARGON2ID_SALT_BYTES);
  const derived = await deriveArgon2idKey(pin, actualSalt);
  try {
    return {
      algorithm: 'argon2id',
      salt: bytesToBase64(actualSalt),
      hash: bytesToBase64(derived),
    };
  } finally {
    zeroize(derived);
  }
}

/** Verify a local App Lock PIN against a stored `PinHashRecord` in constant time. */
export async function verifyPin(pin: string, record: PinHashRecord): Promise<boolean> {
  if (
    !record ||
    typeof record !== 'object' ||
    pin.length === 0 ||
    record.algorithm !== 'argon2id'
  ) {
    return false;
  }

  let saltBytes: Uint8Array;
  let expectedHash: Uint8Array;
  try {
    saltBytes = base64ToBytes(record.salt);
    expectedHash = base64ToBytes(record.hash);
  } catch {
    return false;
  }

  try {
    if (
      saltBytes.byteLength !== ARGON2ID_SALT_BYTES ||
      expectedHash.byteLength !== ARGON2ID_PARAMS.hashLength
    ) {
      return false;
    }

    const derived = await deriveArgon2idKey(pin, saltBytes);
    try {
      return constantTimeEqual(derived, expectedHash);
    } finally {
      zeroize(derived);
    }
  } finally {
    zeroize(expectedHash);
  }
}
