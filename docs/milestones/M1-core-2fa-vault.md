# Milestone M1 Specification: Core 2FA Engine, Crypto Vault & Brand Catalog (`packages/core`)

**Status:** `SPEC_READY`  
**Owner (Implementation):** Implementer Agent  
**Reviewer:** Neon  
**References:** [`docs/TECHNICAL_SCOPE.md`](../TECHNICAL_SCOPE.md) · [`docs/PRD.md`](../PRD.md) · [`AGENTS.md`](../../AGENTS.md)

---

## 1. Objective

Implement the complete, 100% pure TypeScript core engine in `packages/core` (`@everywhere-auth/core`) with zero DOM/Node/React/Electron/Capacitor dependencies:

1. **2FA Engine (`src/otp/`):** RFC 4648 Base32 codec, RFC 4226 HOTP, RFC 6238 TOTP (SHA-1/256/512, 6/7/8 digits, 64-bit timestamps), and `otpauth://` URI parser/serializer.
2. **Cryptographic Layer (`src/crypto/`):** Web Crypto `AES-256-GCM` with AAD, fixed-parameter `Argon2id` (`m=65536 KiB, t=3, p=1`) via `hash-wasm`, Web Crypto `HKDF-SHA256`, local PIN hashing/verification, local `vault.enc` envelope codec, and `.ewa` passphrase-encrypted export/import codec.
3. **Vault Domain & Services (`src/vault/`):** Zod schemas (`AccountRecord`, `VaultPayloadV1`, `VaultExportPayloadV1`), non-destructive import conflict analysis & resolution engine (`Overwrite`, `Keep Both` with `(2)`/`(3)` suffixing, `Skip`), and `VaultService` orchestrating encrypted storage, CRUD, soft-delete tombstones, HOTP counter increments, export/import, lock/wipe, and search/sort.
4. **Offline Brand Catalog (`src/brands/`):** Curated offline catalog of 60+ popular services with `24×24` SVG path data, brand hex colors, WCAG AA (`>= 4.5:1`) contrast helpers, issuer/domain/keyword matcher, and deterministic monogram fallback.

### Explicitly Out of Scope (Do NOT Implement in M1)
- Vite Web Worker wrapper for Argon2id (deferred to M2 in `apps/client`).
- React UI components, hooks, or modals (Milestone M2).
- Electron/Capacitor native adapters (Milestones M3 & M4).
- Multi-frame encrypted QR transfer (`qr-transfer.ts`) and `otpauth-migration://` Google Authenticator protobuf parser (Milestone M5).
- Phase 2 sync engine (`packages/core/src/sync/`) and sync server (Milestone M6).

---

## 2. Package Dependencies & Vitest Coverage Setup

### 2.1 `packages/core/package.json`

Add these dependencies and scripts (preserve `"exports": { ".": "./src/index.ts" }`):

```json
{
  "name": "@everywhere-auth/core",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts"
  },
  "dependencies": {
    "@everywhere-auth/platform": "workspace:*",
    "hash-wasm": "^4.12.0",
    "zod": "^3.24.0"
  },
  "devDependencies": {
    "@vitest/coverage-v8": "^3.1.0",
    "fast-check": "^3.23.0"
  },
  "scripts": {
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "test:coverage": "vitest run --coverage"
  }
}
```

> **Note:** Do **not** install `simple-icons` (too large for client bundles). Bundle curated SVG `path` (`d`) strings directly in `packages/core/src/brands/catalog.ts`.

### 2.2 `packages/core/vitest.config.ts`

Configure `@vitest/coverage-v8` with strict coverage thresholds (`>= 95%` lines/functions/statements, `>= 90%` branches on `src/**`):

```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/index.ts', 'src/**/index.ts'],
      thresholds: {
        lines: 95,
        functions: 95,
        statements: 95,
        branches: 90,
      },
    },
  },
});
```

---

## 3. Exact Files to Create or Modify

```text
packages/core/
├── package.json                         # Modify: add hash-wasm, zod, fast-check, @vitest/coverage-v8, test:coverage
├── vitest.config.ts                     # Modify: add v8 coverage thresholds
├── src/
│   ├── errors.ts                        # Typed CoreError hierarchy
│   ├── otp/
│   │   ├── base32.ts                    # RFC 4648 Base32 normalize/decode/encode
│   │   ├── hotp.ts                      # RFC 4226 HOTP via Web Crypto HMAC
│   │   ├── totp.ts                      # RFC 6238 TOTP + timing/countdown + code formatter
│   │   ├── otpauth-uri.ts               # otpauth:// parser & serializer
│   │   └── index.ts
│   ├── crypto/
│   │   ├── encoding.ts                  # Pure-JS Base64, randomBytes, zeroize, toBufferSource, canonicalJson
│   │   ├── kdf.ts                       # Fixed Argon2id (hash-wasm), HKDF-SHA256, local PIN hash/verify
│   │   ├── aead.ts                      # AES-256-GCM encrypt/decrypt with AAD
│   │   ├── vault-codec.ts               # Local vault.enc envelope encode/decode + VEK generation
│   │   ├── export-codec.ts              # .ewa passphrase-encrypted export/import codec
│   │   └── index.ts
│   ├── vault/
│   │   ├── schema.ts                    # Zod schemas & TS types (AccountRecord, VaultPayloadV1, etc.)
│   │   ├── import-merge.ts              # Conflict detection, Overwrite / Keep Both (2),(3) / Skip
│   │   ├── vault-service.ts             # Encrypted VaultService orchestrating PlatformAdapter
│   │   └── index.ts
│   ├── brands/
│   │   ├── contrast.ts                  # WCAG 2.1 luminance & contrast ratio helpers
│   │   ├── catalog.ts                   # 60+ offline popular services (SVG paths, hex colors, aliases, domains)
│   │   ├── matcher.ts                   # Priority brand matcher + deterministic monogram fallback
│   │   └── index.ts
│   └── index.ts                         # Modify: re-export all public APIs + CORE_SCHEMA_VERSION
└── test/
    ├── smoke.test.ts                    # Existing smoke test (keep passing)
    ├── base32.fuzz.test.ts              # Unit + fast-check property tests for Base32
    ├── rfc4226.test.ts                  # Official RFC 4226 Appendix D vectors + edge cases
    ├── rfc6238.test.ts                  # Official RFC 6238 Appendix B vectors + timing math + formatting
    ├── otpauth-uri.test.ts              # Parser/serializer round-trip & malformed URI tests
    ├── crypto-aead-kdf.test.ts          # AEAD, AAD tamper, Argon2id, HKDF, PIN hash/verify, Base64 tests
    ├── crypto-export.test.ts            # .ewa export/import, wrong passphrase, KDF tamper, zero-plaintext tests
    ├── vault-service.test.ts            # VaultService CRUD, tombstones, lock, wipe, zero-plaintext disk test
    ├── import-merge.test.ts             # Conflict detection + Overwrite/Keep Both (2)(3)/Skip + fast-check fuzz
    └── brand-matcher.test.ts            # Catalog >=60 check, WCAG AA >=4.5:1 all entries, matching & fallback
```

---

## 4. Detailed Module Specifications

### 4.1 Error Hierarchy (`packages/core/src/errors.ts`)

All domain errors extend `CoreError`:

```ts
export type CoreErrorCode =
  | 'INVALID_BASE32'
  | 'INVALID_OTPAUTH_URI'
  | 'INVALID_OTP_PARAMS'
  | 'VAULT_CRYPTO_ERROR'
  | 'INVALID_PASSPHRASE_OR_CORRUPT_FILE'
  | 'WEAK_PASSPHRASE'
  | 'UNSUPPORTED_SCHEMA_VERSION'
  | 'VAULT_LOCKED'
  | 'ACCOUNT_NOT_FOUND'
  | 'INVALID_ACCOUNT'
  | 'INVALID_IMPORT_RESOLUTION';

export class CoreError extends Error {
  readonly code: CoreErrorCode;
  constructor(code: CoreErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
    this.code = code;
  }
}
```

Export concrete subclasses:
- `InvalidBase32Error(message: string, invalidChar?: string)` (`readonly invalidChar?: string`, code `'INVALID_BASE32'`)
- `InvalidOtpAuthUriError(message: string)` (`'INVALID_OTPAUTH_URI'`)
- `InvalidOtpParamsError(message: string)` (`'INVALID_OTP_PARAMS'`)
- `VaultCryptoError(message: string, options?: { cause?: unknown })` (`'VAULT_CRYPTO_ERROR'`)
- `InvalidPassphraseOrCorruptFileError(message?: string, options?: { cause?: unknown })` (`'INVALID_PASSPHRASE_OR_CORRUPT_FILE'`)
- `WeakPassphraseError(message?: string)` (`'WEAK_PASSPHRASE'`)
- `UnsupportedSchemaVersionError(version: number | string)` (`'UNSUPPORTED_SCHEMA_VERSION'`)
- `VaultLockedError(message?: string)` (`'VAULT_LOCKED'`)
- `AccountNotFoundError(id: string)` (`'ACCOUNT_NOT_FOUND'`)
- `InvalidAccountError(message: string)` (`'INVALID_ACCOUNT'`)
- `InvalidImportResolutionError(message: string)` (`'INVALID_IMPORT_RESOLUTION'`)

---

### 4.2 OTP Engine (`packages/core/src/otp/`)

#### `base32.ts`
- Alphabet: `ABCDEFGHIJKLMNOPQRSTUVWXYZ234567`.
- `export const RECOMMENDED_MIN_SECRET_BYTES = 10;` (80 bits per RFC 4226 §4).
- `normalizeBase32(input: string): string`:
  1. Remove all ASCII whitespace (`/\s+/g`) and hyphens (`/-/g`), convert `.toUpperCase()`.
  2. Strip trailing `=` padding (`replace(/=+$/, '')`).
  3. Reject empty string -> throw `InvalidBase32Error('Base32 secret must not be empty')`.
  4. Validate every character against `/^[A-Z2-7]+$/`. On failure, find the first invalid character `ch` and throw `new InvalidBase32Error(\`Invalid Base32 character: "\${ch}"\`, ch)`.
  5. Reject non-canonical RFC 4648 lengths where `normalized.length % 8` is `1`, `3`, or `6` (these cannot encode valid whole octets) -> throw `InvalidBase32Error('Invalid Base32 length')`.
  6. Return canonical unpadded uppercase string.
- `decodeBase32(input: string): Uint8Array`:
  - Calls `normalizeBase32(input)`.
  - Decodes 5-bit symbols into `Uint8Array` (discarding trailing `< 8` zero bits).
  - Throws `InvalidBase32Error` if resulting byte length is `0`.
- `encodeBase32(bytes: Uint8Array, options?: { padding?: boolean }): string`:
  - Default `padding = false`. Encodes any `Uint8Array` (`bytes.length === 0` returns `''`). If `padding: true`, pads with `=` to a multiple of 8 characters.
- `isWeakSecretLength(secret: Uint8Array | string): boolean`:
  - Returns `true` if decoded byte length `< RECOMMENDED_MIN_SECRET_BYTES` (`10`).

#### `hotp.ts`
- Types:
  ```ts
  export type OtpType = 'totp' | 'hotp';
  export type HashAlgorithm = 'SHA-1' | 'SHA-256' | 'SHA-512';
  export type OtpDigits = 6 | 7 | 8;

  export interface HotpParams {
    secret: Uint8Array | string;
    counter: bigint | number;
    algorithm?: HashAlgorithm; // default 'SHA-1'
    digits?: OtpDigits;        // default 6
  }
  ```
- Validation:
  - If `secret` is `string`, decode via `decodeBase32(secret)`. If `Uint8Array`, verify `secret.byteLength > 0` (else throw `InvalidOtpParamsError`).
  - `counter`: if `number`, must be `Number.isSafeInteger(counter) && counter >= 0`; if `bigint`, must satisfy `counter >= 0n && counter <= 0xffff_ffff_ffff_ffffn`. Otherwise throw `InvalidOtpParamsError`.
  - `digits`: must be `6 | 7 | 8`. `algorithm`: must be `'SHA-1' | 'SHA-256' | 'SHA-512'`.
- Implementation:
  - Encode `counter` into an 8-byte `ArrayBuffer` using `new DataView(buf).setBigUint64(0, BigInt(counter), false)` (big-endian).
  - Convert key bytes using `toBufferSource(keyBytes)` so strict TypeScript 5.8 accepts `BufferSource` cleanly with zero `as any` casts.
  - Compute `HMAC` via `globalThis.crypto.subtle.importKey('raw', keySource, { name: 'HMAC', hash: { name: algorithm } }, false, ['sign'])` and `globalThis.crypto.subtle.sign('HMAC', cryptoKey, counterBuf)`.
  - Dynamic truncation:
    - `const offset = hmac[hmac.length - 1]! & 0x0f;`
    - 31-bit integer: `((hmac[offset]! & 0x7f) << 24) | ((hmac[offset + 1]! & 0xff) << 16) | ((hmac[offset + 2]! & 0xff) << 8) | (hmac[offset + 3]! & 0xff)`
    - `(binaryCode % 10 ** digits).toString().padStart(digits, '0')`.

#### `totp.ts`
- Constants: `DEFAULT_TOTP_PERIOD = 30`, `MIN_TOTP_PERIOD = 1`, `MAX_TOTP_PERIOD = 300`.
- Interfaces:
  ```ts
  export interface TotpTiming {
    counter: bigint;
    period: number;
    remainingMs: number;
    remainingSeconds: number;
    progress: number;
    periodStartMs: number;
    periodEndMs: number;
  }

  export interface TotpParams {
    secret: Uint8Array | string;
    nowMs: number;
    period?: number;           // default 30, integer in [1, 300]
    t0Seconds?: number;        // default 0, finite integer
    algorithm?: HashAlgorithm; // default 'SHA-1'
    digits?: OtpDigits;        // default 6
  }

  export interface TotpResult extends TotpTiming {
    code: string;
  }
  ```
- `computeTotpTiming(nowMs: number, period = 30, t0Seconds = 0): TotpTiming`:
  - Validate `Number.isFinite(nowMs)`, `Number.isInteger(period) && period >= 1 && period <= 300`, `Number.isInteger(t0Seconds)`.
  - `const periodMs = period * 1000;`
  - `const t0Ms = t0Seconds * 1000;`
  - `const nowSec = Math.floor(nowMs / 1000);`
  - `const step = Math.floor((nowSec - t0Seconds) / period);`
  - Require `step >= 0` (else throw `InvalidOtpParamsError('Timestamp precedes T0 epoch')`).
  - `const periodStartMs = t0Ms + step * periodMs;`
  - `const periodEndMs = periodStartMs + periodMs;`
  - `const remainingMs = periodEndMs - nowMs;` (clamped/guaranteed in `(0, periodMs]`)
  - `const remainingSeconds = Math.ceil(remainingMs / 1000);`
  - `const progress = remainingMs / periodMs;`
  - Return `{ counter: BigInt(step), period, remainingMs, remainingSeconds, progress, periodStartMs, periodEndMs }`.
- `generateTotp(params: TotpParams): Promise<TotpResult>`:
  - Computes timing via `computeTotpTiming`, computes `code` via `generateHotp`, returns `{ code, ...timing }`.
- `formatOtpCode(code: string): string`:
  - 6 digits -> `"123 456"`, 7 digits -> `"123 4567"`, 8 digits -> `"1234 5678"`, otherwise returns `code` unchanged.

#### `otpauth-uri.ts`
- Interfaces:
  ```ts
  export interface ParsedOtpAuthUri {
    type: OtpType;
    issuer: string;
    accountId: string;
    secret: string; // canonical unpadded uppercase Base32
    algorithm: HashAlgorithm;
    digits: OtpDigits;
    period: number; // default 30
    counter?: number; // present when type === 'hotp'
    label: string;
  }
  ```
- `parseOtpAuthUri(rawUri: string): ParsedOtpAuthUri`:
  - Trim input. Parse with `new URL(trimmed)` inside `try/catch` -> throw `InvalidOtpAuthUriError`.
  - Protocol must be `'otpauth:'` (case-insensitive).
  - Host (`url.hostname.toLowerCase()`) must be `'totp'` or `'hotp'`.
  - Raw path segment: strip leading `'/'`. Decode with `decodeURIComponent` (catch `URIError` -> `InvalidOtpAuthUriError`). Must be non-empty.
  - Label split on first `':'`:
    - If `':'` exists: `labelIssuer = label.slice(0, idx).trim()`, `accountId = label.slice(idx + 1).trim()`.
    - Else: `labelIssuer = ''`, `accountId = label.trim()`.
  - Query params:
    - `secret`: required, validate & normalize via `normalizeBase32` (rethrow or wrap into `InvalidOtpAuthUriError`? Wait: throw `InvalidOtpAuthUriError` with clear message, or preserve `cause`).
    - `issuer`: optional trimmed string; if non-empty, overrides `labelIssuer`; else fallback to `labelIssuer`.
    - `algorithm`: optional; map case-insensitively: `SHA1` / `SHA-1` -> `'SHA-1'`, `SHA256` / `SHA-256` -> `'SHA-256'`, `SHA512` / `SHA-512` -> `'SHA-512'`; reject unknown values with `InvalidOtpAuthUriError`. Default `'SHA-1'`.
    - `digits`: optional; must parse to `6`, `7`, or `8` (strict regex `/^\d+$/`). Default `6`.
    - `period`: optional (for TOTP); strict positive integer in `[1, 300]`. Default `30`.
    - `counter`: required when `type === 'hotp'`, strict non-negative safe integer (`/^\d+$/`). Ignored/omitted for TOTP.
- `serializeOtpAuthUri(params: Omit<ParsedOtpAuthUri, 'label'>): string`:
  - Validates/normalizes `secret` via `normalizeBase32`.
  - Label: if `issuer` and `accountId`, `${encodeURIComponent(issuer)}:${encodeURIComponent(accountId)}`; else `encodeURIComponent(accountId || issuer || 'Account')`.
  - Query params: `secret`, `issuer` (if non-empty), `algorithm` (`SHA1`/`SHA256`/`SHA512` without hyphen per Google Key URI convention), `digits`, and `period` (if `totp`) or `counter` (if `hotp`).

---

### 4.3 Cryptographic Layer (`packages/core/src/crypto/`)

> **Strict TS 5.8 Web Crypto Guidance:** Always pass `toBufferSource(bytes)` (which returns `Uint8Array<ArrayBuffer>`) into `crypto.subtle.*` calls to avoid `Uint8Array<ArrayBufferLike>` assignability errors without using `any`.
> **No Node `Buffer` or `window.btoa`:** Implement pure-JS RFC 4648 Base64 in `encoding.ts` so `packages/core` remains 100% runtime-agnostic (Node, Web Worker, WKWebView, Android WebView, Electron).

#### `encoding.ts`
- `bytesToBase64(bytes: Uint8Array): string`
- `base64ToBytes(base64: string): Uint8Array` — strips whitespace, validates valid Base64 alphabet & length (throws `VaultCryptoError` on malformed Base64).
- `utf8ToBytes(text: string): Uint8Array` / `bytesToUtf8(bytes: Uint8Array): string` (using `TextEncoder` / `TextDecoder('utf-8', { fatal: true })`).
- `toBufferSource(bytes: Uint8Array): Uint8Array<ArrayBuffer>` — returns an `ArrayBuffer`-backed copy (`new Uint8Array(bytes.byteLength)` with `.set(bytes)`).
- `randomBytes(length: number): Uint8Array` — uses `globalThis.crypto.getRandomValues(new Uint8Array(length))`.
- `zeroize(bytes: Uint8Array): void` — overwrites buffer with `0`.
- `constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean` — returns `false` if lengths differ, otherwise XOR-accumulates all bytes without early exit.
- `canonicalJson(value: unknown): string` — recursively sorts object keys lexicographically and serializes via `JSON.stringify` for deterministic AAD binding.

#### `kdf.ts`
- Export fixed OWASP constants (locked in `docs/PROGRESS.md` Decision #4):
  ```ts
  export const ARGON2ID_PARAMS = {
    memoryKiB: 65536,
    iterations: 3,
    parallelism: 1,
    hashLength: 32,
  } as const;

  export const ARGON2ID_SALT_BYTES = 16;
  ```
- `deriveArgon2idKey(passphrase: string, salt: Uint8Array): Promise<Uint8Array>`:
  - Validates `salt.byteLength === ARGON2ID_SALT_BYTES` (16 bytes).
  - Calls `argon2id` from `hash-wasm` with fixed `ARGON2ID_PARAMS` (`memorySize: 65536, iterations: 3, parallelism: 1, hashLength: 32, outputType: 'binary'`).
  - Returns a 32-byte `Uint8Array`.
- `deriveHkdfKey(ikm: Uint8Array, salt: Uint8Array, info: string, lengthBytes = 32): Promise<Uint8Array>`:
  - Uses Web Crypto `HKDF` with `SHA-256` (`importKey('raw', ..., 'HKDF', false, ['deriveBits'])` + `deriveBits`).
  - Validates `ikm.byteLength > 0` and `lengthBytes >= 16 && lengthBytes <= 64`.
- Local App PIN helpers (used by M2 App Lock):
  - `export interface PinHashRecord { algorithm: 'argon2id'; salt: string; hash: string; }`
  - `hashPin(pin: string, salt?: Uint8Array): Promise<PinHashRecord>`: validates non-empty PIN, derives 32-byte Argon2id key with 16-byte salt (random if omitted), returns Base64 `salt` and `hash`.
  - `verifyPin(pin: string, record: PinHashRecord): Promise<boolean>`: derives key from `pin` + decoded `record.salt`, compares against decoded `record.hash` via `constantTimeEqual`, zeroizes derived key in `finally`.

#### `aead.ts`
- Constants: `AES_GCM_KEY_BYTES = 32`, `AES_GCM_IV_BYTES = 12`, `AES_GCM_TAG_BITS = 128`.
- `encryptAesGcm(key: Uint8Array, plaintext: Uint8Array, aad?: Uint8Array): Promise<{ iv: Uint8Array; ciphertext: Uint8Array }>`:
  - Validates `key.byteLength === 32`.
  - Generates fresh 12-byte random IV via `randomBytes(12)`.
  - Imports raw key as `AES-GCM` (`extractable: false`, `['encrypt']`), encrypts with `tagLength: 128` and optional `additionalData`.
  - Returns `{ iv, ciphertext }`.
- `decryptAesGcm(key: Uint8Array, iv: Uint8Array, ciphertext: Uint8Array, aad?: Uint8Array): Promise<Uint8Array>`:
  - Validates `key.byteLength === 32`, `iv.byteLength === 12`, `ciphertext.byteLength >= 16`.
  - Decrypts via Web Crypto `AES-GCM`; catches `OperationError`/any crypto error and throws `VaultCryptoError('AES-GCM authentication failed', { cause })`.

#### `vault-codec.ts` (Local `vault.enc` Codec)
- Envelope format (`VaultEnvelopeV1`):
  ```ts
  export interface VaultEnvelopeV1 {
    format: 'everywhere-auth-vault';
    version: 1;
    vaultId: string;
    cipher: {
      name: 'AES-256-GCM';
      iv: string; // base64 (12 bytes)
    };
    ciphertext: string; // base64 (ciphertext + 16-byte GCM tag)
  }
  ```
- `generateVek(): Uint8Array` -> `randomBytes(32)`.
- `encodeVaultEnvelope(payload: VaultPayloadV1, vek: Uint8Array): Promise<Uint8Array>`:
  - Validates `payload` against `VaultPayloadV1Schema` and `vek.byteLength === 32`.
  - Builds header `{ format: 'everywhere-auth-vault', version: 1, vaultId: payload.vaultId, cipher: { name: 'AES-256-GCM', iv: bytesToBase64(iv) } }`.
  - Note: Generate `iv` first (or pass custom `iv` helper internally to `encryptAesGcm` — actually even cleaner: let `aead.ts` accept an optional `iv?: Uint8Array` parameter defaulted to `randomBytes(12)` so AAD can bind the exact `cipher.iv` field cleanly!).
  - AAD = `utf8ToBytes(canonicalJson({ format, version, vaultId, cipher }))`.
  - Encrypts UTF-8 JSON of `payload` with `vek`, `iv`, and `aad`.
  - Returns UTF-8 JSON bytes of `VaultEnvelopeV1`.
- `decodeVaultEnvelope(bytes: Uint8Array, vek: Uint8Array): Promise<VaultPayloadV1>`:
  - Decodes UTF-8 JSON, checks `format === 'everywhere-auth-vault'`.
  - If `typeof parsed.version === 'number' && parsed.version !== 1`, throws `UnsupportedSchemaVersionError(parsed.version)`.
  - Validates `VaultEnvelopeV1` with Zod; verifies decoded `iv.byteLength === 12`.
  - Recomputes exact AAD `utf8ToBytes(canonicalJson({ format, version, vaultId, cipher }))`.
  - Decrypts via `decryptAesGcm`; parses JSON and validates via `VaultPayloadV1Schema`.
  - Verifies `payload.vaultId === envelope.vaultId` (throws `VaultCryptoError` on mismatch).

#### `export-codec.ts` (`.ewa` Encrypted Backup Export/Import Codec)
- Constants: `MIN_EXPORT_PASSPHRASE_LENGTH = 8`, `EXPORT_FORMAT_ID = 'everywhere-auth-export'`, `EXPORT_FORMAT_VERSION = 1`.
- Envelope format (matches `docs/TECHNICAL_SCOPE.md` §7.1 verbatim):
  ```ts
  export interface EwaExportEnvelopeV1 {
    format: 'everywhere-auth-export';
    version: 1;
    kdf: {
      name: 'argon2id';
      memoryKiB: 65536;
      iterations: 3;
      parallelism: 1;
      salt: string; // base64 (16 bytes)
    };
    cipher: {
      name: 'AES-256-GCM';
      iv: string; // base64 (12 bytes)
    };
    ciphertext: string; // base64
  }
  ```
- `exportVaultToEwa(accounts: readonly AccountRecord[], passphrase: string, clock: ClockProvider): Promise<Uint8Array>`:
  - If `passphrase.length < MIN_EXPORT_PASSPHRASE_LENGTH`, throw `WeakPassphraseError`.
  - Filter active accounts (`a.deletedAt === null`).
  - Map each active account to `ExportedAccountRecord` (all active account fields + generated `otpauthUri` via `serializeOtpAuthUri`).
  - Build `VaultExportPayloadV1`: `{ schemaVersion: 1, exportedAt: new Date(clock.now()).toISOString(), accounts: exportedAccounts }`.
  - Generate 16-byte `salt` and 12-byte `iv`.
  - Derive 32-byte key via `deriveArgon2idKey(passphrase, salt)`.
  - In `try / finally` (always calling `zeroize(derivedKey)`):
    - Build `header = { format: 'everywhere-auth-export', version: 1, kdf: { name: 'argon2id', memoryKiB: 65536, iterations: 3, parallelism: 1, salt: bytesToBase64(salt) }, cipher: { name: 'AES-256-GCM', iv: bytesToBase64(iv) } }`.
    - `aad = utf8ToBytes(canonicalJson(header))`.
    - Encrypt UTF-8 JSON of `VaultExportPayloadV1` via `encryptAesGcm(derivedKey, plaintext, iv, aad)`.
    - Return UTF-8 JSON bytes of `{ ...header, ciphertext: bytesToBase64(ciphertext) }`.
- `importVaultFromEwa(bytes: Uint8Array, passphrase: string): Promise<VaultExportPayloadV1>`:
  - Parse UTF-8 JSON; on invalid UTF-8/JSON or missing `format === 'everywhere-auth-export'`, throw `InvalidPassphraseOrCorruptFileError`.
  - If `typeof parsed.version === 'number' && parsed.version !== 1`, throw `UnsupportedSchemaVersionError(parsed.version)`.
  - Validate envelope with Zod, **strictly requiring** `kdf.name === 'argon2id'`, `kdf.memoryKiB === 65536`, `kdf.iterations === 3`, `kdf.parallelism === 1` (rejecting any KDF downgrade or memory-DoS tampering with `InvalidPassphraseOrCorruptFileError`).
  - Decode `salt` (must be 16 bytes) and `iv` (must be 12 bytes) and `ciphertext`.
  - Derive 32-byte key via `deriveArgon2idKey(passphrase, salt)`.
  - In `try / finally` (always `zeroize(derivedKey)`):
    - Recompute canonical AAD from `{ format, version, kdf, cipher }`.
    - Decrypt via `decryptAesGcm`; catch `VaultCryptoError` and rethrow `InvalidPassphraseOrCorruptFileError`.
    - Parse decrypted JSON & validate with `VaultExportPayloadV1Schema`; normalize secrets; throw `InvalidPassphraseOrCorruptFileError` on invalid inner schema.

---

### 4.4 Vault Domain, Conflict Engine & VaultService (`packages/core/src/vault/`)

#### `schema.ts`
Define strict Zod schemas and matching TypeScript interfaces aligned with `docs/TECHNICAL_SCOPE.md` §6.1:

```ts
export interface AccountRecord {
  id: string;
  displayName: string;
  issuer: string;
  accountId: string;
  secret: string; // normalized unpadded uppercase Base32
  type: OtpType;
  algorithm: HashAlgorithm;
  digits: OtpDigits;
  period: number; // 1..300, default 30
  counter?: number; // required when type === 'hotp'
  brandSlug?: string;
  customColor?: string; // #RRGGBB
  createdAt: string; // ISO-8601 UTC
  updatedAt: string; // ISO-8601 UTC
  deletedAt: string | null;
  revision: number; // integer >= 1
}

export interface VaultPayloadV1 {
  schemaVersion: 1;
  vaultId: string;
  accounts: AccountRecord[];
}

export interface ExportedAccountRecord {
  id?: string;
  displayName: string;
  issuer: string;
  accountId: string;
  secret: string;
  type: OtpType;
  algorithm: HashAlgorithm;
  digits: OtpDigits;
  period: number;
  counter?: number;
  brandSlug?: string;
  customColor?: string;
  otpauthUri?: string;
}

export interface VaultExportPayloadV1 {
  schemaVersion: 1;
  exportedAt: string;
  accounts: ExportedAccountRecord[];
}

export interface CreateAccountInput {
  displayName: string;
  issuer?: string;
  accountId?: string;
  secret: string;
  type?: OtpType;           // default 'totp'
  algorithm?: HashAlgorithm; // default 'SHA-1'
  digits?: OtpDigits;       // default 6
  period?: number;          // default 30
  counter?: number;         // default 0 when type === 'hotp'
  brandSlug?: string;
  customColor?: string;
}

export interface UpdateAccountInput {
  displayName?: string;
  issuer?: string;
  accountId?: string;
  brandSlug?: string | null;
  customColor?: string | null;
}
```

Validation rules enforced by Zod / service:
- `displayName`: trimmed, non-empty (`min(1)`, `max(120)`).
- `secret`: valid Base32 via `normalizeBase32`.
- `period`: integer in `[1, 300]`.
- `counter`: if `type === 'hotp'`, must be non-negative safe integer (`default 0`).
- `customColor`: if provided, must match `/^#[0-9A-Fa-f]{6}$/`.

#### `import-merge.ts`
Implements non-destructive import conflict detection and resolution per `docs/TECHNICAL_SCOPE.md` §7.2 & `docs/PRD.md`:

```ts
export type ConflictReason = 'exact_secret' | 'identity' | 'id';
export type ConflictResolutionAction = 'overwrite' | 'keep_both' | 'skip';

export interface ImportConflict {
  importIndex: number;
  imported: ExportedAccountRecord;
  existing: AccountRecord;
  reason: ConflictReason;
}

export interface ImportAnalysis {
  nonConflicting: ExportedAccountRecord[];
  conflicts: ImportConflict[];
}

export interface ImportSummary {
  added: number;
  overwritten: number;
  keptBoth: number;
  skipped: number;
}
```

1. `analyzeImport(existingAccounts: readonly AccountRecord[], importedAccounts: readonly ExportedAccountRecord[]): ImportAnalysis`:
   - Consider only **active** existing accounts (`deletedAt === null`).
   - Normalize each imported candidate's `secret` via `normalizeBase32`.
   - For each imported account at index `importIndex`, check active existing accounts in priority order:
     1. **`exact_secret`:** `imp.secret === ex.secret && imp.type === ex.type && imp.digits === ex.digits && imp.period === ex.period`
     2. **`identity`:** normalized lowercase `(imp.issuer.trim().toLowerCase(), imp.accountId.trim().toLowerCase())` equals `(ex.issuer.trim().toLowerCase(), ex.accountId.trim().toLowerCase())` AND at least one of `issuer` or `accountId` is non-empty (so two blank-issuer/blank-accountId entries with different secrets don't false-conflict).
     3. **`id`:** `imp.id !== undefined && imp.id === ex.id`.
   - If matched, push to `conflicts`; else push to `nonConflicting`.
2. `generateUniqueDisplayName(baseName: string, takenLowerNames: ReadonlySet<string>): string`:
   - Given `base = baseName.trim()`, try `${base} (2)`, `${base} (3)`, `${base} (4)`, ... until a candidate whose `.toLowerCase()` is NOT in `takenLowerNames` is found.
   - Example:
     - `"GitHub"` exists -> `"GitHub (2)"`
     - `"GitHub"` and `"GitHub (2)"` exist -> `"GitHub (3)"`
     - `"GitHub"` and `"GitHub (3)"` exist -> `"GitHub (2)"` (fills lowest unused `>= 2` or never collides).
3. `applyImportMerge(existingAccounts: readonly AccountRecord[], analysis: ImportAnalysis, resolutions: ReadonlyMap<number, ConflictResolutionAction>, clock: ClockProvider, idGenerator?: () => string): { accounts: AccountRecord[]; summary: ImportSummary }`:
   - Pure and immutable (deep-clones `existingAccounts` before producing next array; preserves tombstoned records untouched).
   - Validates every `conflict.importIndex` in `analysis.conflicts` has a resolution in `resolutions` — if any is missing, throws `InvalidImportResolutionError` (enforcing atomic confirmation).
   - Initializes `takenLowerNames` with all active existing accounts' `displayName.trim().toLowerCase()`.
   - Processes `nonConflicting`: creates new `AccountRecord` with fresh UUID (`idGenerator ?? () => globalThis.crypto.randomUUID()`), `createdAt = updatedAt = nowIso`, `deletedAt = null`, `revision = 1`, records `displayName.toLowerCase()` in `takenLowerNames`, increments `summary.added`.
   - Processes `conflicts`:
     - `'overwrite'`: updates matching existing record in-place (preserving `existing.id`, `existing.createdAt`, bumping `revision: existing.revision + 1`, `updatedAt: nowIso`, updating `displayName`, `issuer`, `accountId`, `secret`, `type`, `algorithm`, `digits`, `period`, `counter`, `brandSlug`, `customColor`), increments `summary.overwritten`.
     - `'keep_both'`: leaves existing record untouched, generates unique suffixed name via `generateUniqueDisplayName(conflict.imported.displayName, takenLowerNames)`, adds it to `takenLowerNames`, creates new `AccountRecord` with fresh UUID, `revision: 1`, `createdAt = updatedAt = nowIso`, `deletedAt = null`, increments `summary.keptBoth`.
     - `'skip'`: leaves existing record untouched, increments `summary.skipped`.

#### `vault-service.ts`
`export const VEK_STORAGE_KEY = 'ewa_vek_v1';`

`export class VaultService`:
- Constructor: `constructor(platform: PlatformAdapter, options?: { idGenerator?: () => string })`.
- Holds in-memory `vek: Uint8Array | null` and `vault: VaultPayloadV1 | null` only while unlocked.
- Methods:
  - `isUnlocked(): boolean`
  - `initialize(): Promise<VaultPayloadV1>`:
    - Reads `VEK_STORAGE_KEY` from `platform.secureStorage`.
    - If missing: generates 32-byte VEK via `generateVek()`, stores Base64 in `platform.secureStorage.setSecret(VEK_STORAGE_KEY, ...)`.
    - Reads encrypted vault via `platform.vaultStorage.readEncryptedVault()`.
    - If missing: creates empty `VaultPayloadV1` (`schemaVersion: 1`, fresh `vaultId`, `accounts: []`), encrypts & writes to `vaultStorage`.
    - Else: decodes via `decodeVaultEnvelope(bytes, vek)`.
    - Returns a defensive clone of the loaded `VaultPayloadV1`.
  - `lock(): void`: zeroizes in-memory `vek` copy (`zeroize(this.vek)`), sets `this.vek = null` and `this.vault = null`.
  - `listAccounts(options?: { query?: string; sortBy?: 'displayName' | 'issuer' | 'createdAt' }): AccountRecord[]`:
    - Throws `VaultLockedError` if locked.
    - Returns defensive clones of active (`deletedAt === null`) accounts, optionally filtered by case-insensitive substring match against `displayName`, `issuer`, or `accountId`, and sorted (`displayName` default ascending via `localeCompare`).
  - `getAccount(id: string): AccountRecord | null`: active account clone or `null`.
  - `addAccount(input: CreateAccountInput): Promise<AccountRecord>`:
    - Validates `displayName` & normalizes `secret`.
    - If `brandSlug` is omitted, checks `matchBrand({ issuer, accountId, displayName })` and stores `matched.slug ?? undefined`.
    - Appends new `AccountRecord` (`revision: 1`, `deletedAt: null`, timestamps from `platform.clock.now()`), persists encrypted vault, returns clone.
  - `updateAccount(id: string, patch: UpdateAccountInput): Promise<AccountRecord>`:
    - Throws `AccountNotFoundError` if missing or soft-deleted.
    - Updates allowed fields, bumps `revision` & `updatedAt`, persists, returns clone.
  - `deleteAccount(id: string): Promise<void>`:
    - Throws `AccountNotFoundError` if missing or already deleted.
    - Sets `deletedAt = nowIso`, `updatedAt = nowIso`, bumps `revision` (tombstone for Phase 2 sync), persists.
  - `incrementHotpCounter(id: string): Promise<AccountRecord>`:
    - Throws `AccountNotFoundError` if missing/deleted; throws `InvalidAccountError` if `type !== 'hotp'`.
    - Increments `counter = (account.counter ?? 0) + 1`, bumps `revision` & `updatedAt`, persists, returns clone.
  - `exportEncrypted(passphrase: string): Promise<Uint8Array>`:
    - Throws `VaultLockedError` if locked.
    - Delegates to `exportVaultToEwa(this.vault.accounts, passphrase, this.platform.clock)`.
  - `previewImport(ewaBytes: Uint8Array, passphrase: string): Promise<ImportAnalysis>`:
    - Throws `VaultLockedError` if locked.
    - Decrypts via `importVaultFromEwa` and runs `analyzeImport` WITHOUT mutating vault state!
  - `commitImport(analysis: ImportAnalysis, resolutions: ReadonlyMap<number, ConflictResolutionAction>): Promise<ImportSummary>`:
    - Throws `VaultLockedError` if locked.
    - Runs `applyImportMerge`, persists updated encrypted vault, returns `ImportSummary`.
  - `wipeAllData(): Promise<void>`:
    - Calls `lock()`, `await platform.vaultStorage.deleteVault()`, and `await platform.secureStorage.clearAll()`.

---

### 4.5 Offline Brand Catalog & Matcher (`packages/core/src/brands/`)

#### `contrast.ts`
- `hexToRgb(hex: string): { r: number; g: number; b: number }` (validates `#RRGGBB`).
- `getRelativeLuminance(hex: string): number` (W3C WCAG 2.1 formula with `0.03928` / `0.04045` sRGB linearization).
- `getContrastRatio(hex1: string, hex2: string): number` (`(L1 + 0.05) / (L2 + 0.05)` in `[1, 21]`).
- `pickContrastingForeground(backgroundHex: string): '#FFFFFF' | '#111827'` — returns whichever of `#FFFFFF` or `#111827` yields higher contrast ratio against `backgroundHex`.

#### `catalog.ts`
```ts
export interface BrandDefinition {
  slug: string;
  name: string;
  aliases: readonly string[];
  domains: readonly string[];
  keywords: readonly string[];
  backgroundColor: string;          // #RRGGBB
  foregroundColor: '#FFFFFF' | '#111827';
  svgPath: string;                  // Valid SVG path 'd' for viewBox="0 0 24 24"
}
```

Requirements for `BRAND_CATALOG`:
- Must include **at least 60 popular services**, explicitly including all services called out in the PRD & Technical Scope:
  - **Email & Productivity:** Gmail (`gmail`), Google (`google`), Outlook (`outlook`), Microsoft (`microsoft`), Apple (`apple`), Proton (`proton`), Fastmail (`fastmail`), Yahoo (`yahoo`), Zoho (`zoho`), Notion (`notion`), Dropbox (`dropbox`), Evernote (`evernote`), Zoom (`zoom`), Adobe (`adobe`)
  - **Developer & Cloud:** GitHub (`github`), GitLab (`gitlab`), Bitbucket (`bitbucket`), AWS (`aws`), Cloudflare (`cloudflare`), DigitalOcean (`digitalocean`), Vercel (`vercel`), Netlify (`netlify`), Heroku (`heroku`), Supabase (`supabase`), Firebase (`firebase`), Docker (`docker`), npm (`npm`), PyPI (`pypi`), Linear (`linear`), Jira (`jira`), Atlassian (`atlassian`), Figma (`figma`), Tailscale (`tailscale`), Sentry (`sentry`), Datadog (`datadog`), Namecheap (`namecheap`), GoDaddy (`godaddy`)
  - **Social & Communication:** Instagram (`instagram`), Facebook (`facebook`), Meta (`meta`), Discord (`discord`), Slack (`slack`), Reddit (`reddit`), X / Twitter (`x`), LinkedIn (`linkedin`), Twitch (`twitch`), TikTok (`tiktok`), Snapchat (`snapchat`), Telegram (`telegram`), WhatsApp (`whatsapp`)
  - **Security & Identity:** Bitwarden (`bitwarden`), 1Password (`1password`), Okta (`okta`), Auth0 (`auth0`), Dashlane (`dashlane`)
  - **Commerce, Finance & Crypto:** Amazon (`amazon`), Stripe (`stripe`), PayPal (`paypal`), Shopify (`shopify`), Coinbase (`coinbase`), Kraken (`kraken`), Binance (`binance`), Robinhood (`robinhood`), Wise (`wise`), Cash App (`cashapp`)
  - **Gaming, AI & Lifestyle:** Steam (`steam`), Epic Games (`epicgames`), Nintendo (`nintendo`), PlayStation (`playstation`), Xbox (`xbox`), Spotify (`spotify`), OpenAI (`openai`), Anthropic (`anthropic`), Uber (`uber`), Airbnb (`airbnb`), NVidia (`nvidia`)
- **WCAG AA Guarantee:** Every entry's `foregroundColor` MUST satisfy `getContrastRatio(entry.backgroundColor, entry.foregroundColor) >= 4.5`. (If a raw brand color has `< 4.5` with `#FFFFFF`, use `#111827` if that gives `>= 4.5`, or slightly adjust the brand background hex so `>= 4.5` is guaranteed!)
- **Valid Offline SVG Paths:** Every `svgPath` must be a non-empty, valid `24×24` SVG path (`d` string starting with `M` or `m`) representing a clean, recognizable vector icon for that brand (no external URLs, no `<script>` or HTML).

#### `matcher.ts`
```ts
export interface BrandMatchInput {
  brandSlug?: string;
  issuer?: string;
  accountId?: string;
  displayName?: string;
}

export interface ResolvedBrand {
  slug: string | null;
  name: string;
  backgroundColor: string;
  foregroundColor: '#FFFFFF' | '#111827';
  svgPath: string | null;
  monogram: string;
  matched: boolean;
}
```

`matchBrand(input: BrandMatchInput): ResolvedBrand`:
1. If `input.brandSlug` matches a catalog `slug` (case-insensitive), return that brand (`matched: true`).
2. Normalize `issuer` (`trim().toLowerCase()`): check exact match against `entry.slug` or `entry.aliases`.
3. Extract email domain from `input.accountId` (if `@` present, take part after last `@`, lowercased): check exact match against `entry.domains` (e.g., `alice@gmail.com` -> `gmail`, `bob@outlook.com` / `bob@hotmail.com` / `bob@live.com` -> `outlook`).
4. Substring keyword/alias match (longest/first match) on normalized `issuer`, then on normalized `displayName` (use word-boundary-aware matching so short aliases like `"x"` don't false-match `"example"` or `"dropbox"`!).
5. **Deterministic Fallback (`matched: false`):**
   - Hash seed string `(issuer || displayName || accountId || '?').trim().toLowerCase()` with deterministic FNV-1a 32-bit hash -> map to a curated palette of 16 rich, WCAG-AA-verified hex colors (so every fallback color looks polished and guarantees `>= 4.5:1` contrast with `pickContrastingForeground`).
   - Compute 1–2 uppercase character `monogram` from `(issuer || displayName || accountId || '?')` (e.g. `"Acme Corp"` -> `"AC"`, `"MyBank"` -> `"MY"`, `"A"` -> `"A"`).
   - Return `{ slug: null, name: issuer || displayName || 'Account', backgroundColor, foregroundColor, svgPath: null, monogram, matched: false }`.

---

## 5. Required Automated Tests

All tests MUST be deterministic (use `ControllableTestClock` and `createMockPlatformAdapter()` from `@everywhere-auth/platform` — never rely on `Date.now()` for OTP assertions!).

1. **`test/base32.fuzz.test.ts`:**
   - Standard RFC 4648 test vectors (`""`, `"f"`, `"fo"`, `"foo"`, `"foob"`, `"fooba"`, `"foobar"`).
   - Normalization: spaces, hyphens, lowercase, omitted padding, valid padding.
   - Error cases: empty string, invalid chars (`0`, `1`, `8`, `9`, `!`) verifying `InvalidBase32Error.invalidChar`, invalid canonical lengths (`1`, `3`, `6` mod 8).
   - `isWeakSecretLength` (< 10 bytes vs >= 10 bytes).
   - `fast-check` property test: `decodeBase32(encodeBase32(bytes))` round-trips any non-empty `Uint8Array` (both padded and unpadded), and formatting with random spaces/hyphens/mixed-case decodes identically.
2. **`test/rfc4226.test.ts`:**
   - All 10 official RFC 4226 Appendix D vectors (`counter = 0..9`, secret = ASCII `"12345678901234567890"`, SHA-1, 6 digits -> `755224`, `287082`, `359152`, `969429`, `338314`, `254676`, `287922`, `162583`, `399871`, `520489`).
   - 64-bit `bigint` counter support (beyond `2^32`).
   - Invalid params (`counter < 0`, non-integer counter, invalid digits/algorithm, empty secret).
3. **`test/rfc6238.test.ts`:**
   - All 18 official RFC 6238 Appendix B vectors (all 6 timestamps `59`, `1111111109`, `1111111111`, `1234567890`, `2000000000`, `20000000000` × `SHA-1`, `SHA-256`, `SHA-512`, 8 digits).
   - `computeTotpTiming` boundary accuracy (`t = 0ms`, `t = 29_999ms`, `t = 30_000ms`, `t = 59_000ms`, custom `period = 60`, non-zero `t0Seconds`).
   - `formatOtpCode` for 6, 7, and 8 digits.
4. **`test/otpauth-uri.test.ts`:**
   - TOTP & HOTP valid URIs, URL-encoded labels (`issuer%3Auser%40example.com`), space after colon (`Example: alice@example.com`), query `issuer` overriding label prefix, case-insensitive `algorithm` (`sha256`, `SHA-512`), `digits=8`, `period=60`, `counter=42`.
   - Round-trip `parseOtpAuthUri(serializeOtpAuthUri(...))`.
   - Malformed URIs: wrong scheme, unknown type, missing secret, invalid Base32 secret, missing HOTP counter, invalid digits (`5`, `9`), invalid period (`0`, `301`), malformed percent encoding.
5. **`test/crypto-aead-kdf.test.ts`:**
   - `bytesToBase64` / `base64ToBytes` round-trip & malformed Base64 rejection.
   - `encryptAesGcm` / `decryptAesGcm` round-trip, unique random IVs per encryption, wrong key failure, tampered ciphertext failure, tampered IV failure, tampered AAD failure.
   - `deriveArgon2idKey` produces deterministic 32-byte key for identical passphrase+salt and different key for different passphrase or salt.
   - `deriveHkdfKey` produces domain-separated keys for different `info` strings (`vault-key` vs `auth-key`).
   - `hashPin` / `verifyPin` accepts matching PIN and rejects wrong PIN.
6. **`test/crypto-export.test.ts`:**
   - `.ewa` export/import round-trip preserving active accounts and excluding tombstoned (`deletedAt !== null`) accounts.
   - **Zero-plaintext assertion (Security Invariant #3):** inspect raw exported `.ewa` UTF-8 bytes and assert none of the plaintext secrets, display names, issuers, or account IDs appear anywhere in the file!
   - Wrong passphrase throws `InvalidPassphraseOrCorruptFileError`.
   - Weak passphrase (`< 8` chars) throws `WeakPassphraseError`.
   - Tampering with `kdf.memoryKiB` / `kdf.iterations` / `kdf.salt` / `cipher.iv` / `ciphertext` throws `InvalidPassphraseOrCorruptFileError`.
   - Unsupported `version: 2` throws `UnsupportedSchemaVersionError`.
7. **`test/vault-service.test.ts`:**
   - `initialize()` generates VEK in `secureStorage`, creates encrypted `vault.enc` in `vaultStorage`, and reloads persisted accounts across fresh `VaultService` instances sharing the same `MockPlatformAdapter`.
   - **Zero-plaintext disk assertion (Security Invariant #3):** read raw `vaultStorage.readEncryptedVault()` bytes after adding accounts and assert plaintext secret, accountId, issuer, and displayName do NOT appear anywhere in the ciphertext bytes!
   - `addAccount`, `updateAccount`, `deleteAccount` (verifies soft-delete tombstone persists internally while `listAccounts` hides it), `incrementHotpCounter`, `listAccounts` search & sort.
   - `lock()` prevents subsequent operations (`VaultLockedError`).
   - `previewImport` does not mutate vault; `commitImport` persists merged accounts; `wipeAllData` removes both vault and `secureStorage` secrets.
   - Tampering with `vault.enc` `vaultId` or ciphertext fails decryption (`VaultCryptoError`).
8. **`test/import-merge.test.ts`:**
   - Non-destructive merge of non-conflicting accounts.
   - Conflict detection on `exact_secret`, `identity` (case-insensitive issuer+accountId), and `id`.
   - Resolution actions: `overwrite` (preserves id/createdAt, bumps revision), `keep_both` producing `(2)`, `(3)`, `(4)` sequentially across repeated imports and within a single batch, `skip` leaves existing unchanged.
   - Missing resolution throws `InvalidImportResolutionError` (atomic guarantee).
   - `fast-check` property test: `applyImportMerge` never mutates input arrays and all active `keep_both` display names are pairwise distinct case-insensitively.
9. **`test/brand-matcher.test.ts`:**
   - `BRAND_CATALOG.length >= 60`, all `slug`s unique, all `backgroundColor` valid `#RRGGBB`, all `svgPath` valid non-empty SVG paths.
   - **Automated WCAG AA Contrast Check:** asserts `getContrastRatio(b.backgroundColor, b.foregroundColor) >= 4.5` for **every** entry in `BRAND_CATALOG`.
   - Exact issuer matching (Gmail, Google, Outlook, Microsoft, GitHub, Instagram, Facebook, AWS, etc.).
   - Email domain matching (`alice@gmail.com` -> `gmail`, `bob@outlook.com` -> `outlook`, `carol@hotmail.com` -> `outlook`).
   - Word-boundary keyword matching (e.g., `"Dropbox"` must NOT false-match `"x"`!).
   - Deterministic fallback for unknown services: consistent color & monogram across calls, and WCAG AA contrast `>= 4.5`.

---

## 6. Verification Commands & Exit Criteria

The implementer **must** run every command below and confirm all exit with code `0`:

```bash
pnpm install
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @everywhere-auth/core test:coverage
pnpm test
pnpm build
pnpm test:e2e
```

### Exit Criteria Checklist
- [ ] All files in Section 3 created cleanly; `packages/core` exports all public types, functions, and errors from `src/index.ts`.
- [ ] 100% pass on all 10 RFC 4226 vectors and all 18 RFC 6238 vectors.
- [ ] `pnpm --filter @everywhere-auth/core test:coverage` passes all configured thresholds (`>= 95%` lines/functions/statements, `>= 90%` branches).
- [ ] Zero-plaintext assertions pass for both `vault.enc` and `.ewa` exports.
- [ ] All 60+ brands pass automated WCAG AA (`>= 4.5:1`) contrast tests.
- [ ] Zero ESLint architectural boundary violations (no DOM/Node/React/Electron/Capacitor imports or globals in `packages/core`).
- [ ] `docs/PROGRESS.md` updated: `M1` status set to `READY_FOR_REVIEW` with command output summary.
