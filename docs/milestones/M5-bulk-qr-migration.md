# Milestone M5 Specification: Bulk QR Migration & Security Audit Readiness

**Status:** `SPEC_READY`  
**Owner (Implementation):** Implementer Agent  
**Reviewer:** Neon  
**References:** [`docs/TECHNICAL_SCOPE.md`](../TECHNICAL_SCOPE.md) · [`docs/PRD.md`](../PRD.md) · [`docs/DESIGN_SYSTEM.md`](../DESIGN_SYSTEM.md) · [`AGENTS.md`](../../AGENTS.md)

---

## 1. Objective

Deliver **Phase 1 Release Candidate v1.0** readiness across all 5 OS targets (iOS, Android, macOS, Windows, Linux) by completing the remaining Phase 1 bulk-migration UX and comprehensive security audit verification:

1. **Google Authenticator `otpauth-migration://` Bulk Import Parser (`packages/core/src/otp/otpauth-migration.ts`):**
   - Implement a zero-dependency, strict, pure-TypeScript Protobuf v3 wire decoder (and round-trip encoder for testing) for `otpauth-migration://offline?data=<base64-protobuf>`.
   - Decode `MigrationPayload` (`otp_parameters`, `version`, `batch_size`, `batch_index`, `batch_id`) and `OtpParameters` (`secret`, `name`, `issuer`, `algorithm`, `digits`, `type`, `counter`) into validated `ExportedAccountRecord[]`, gracefully reporting unsupported entries (e.g., legacy `MD5`) in a `skipped` list rather than aborting an entire migration.
   - Provide `GoogleMigrationBatchAssembler` to accumulate multi-QR Google Authenticator exports (`batch_size > 1`) safely with duplicate detection, session-ID tracking, and size bounds.
2. **Offline Encrypted Multi-Frame QR Transfer (`packages/core/src/vault/qr-transfer.ts`):**
   - Reuse the existing audited **Argon2id (`m=65536 KiB, t=3, p=1`) + AES-256-GCM `.ewa`** envelope (`exportVaultToEwa` / `importVaultFromEwa` in the Vite Web Worker) — **zero custom cryptography** and **zero plaintext secrets** in any QR frame.
   - Generate CSPRNG 12-character unambiguous Transfer Codes (`XXXX-XXXX-XXXX`, 60 bits of entropy, or user-supplied passphrase >= 8 chars).
   - Frame encrypted `.ewa` bytes as `EWA1|<sessionId>|<index>/<total>|<crc32hex>|<base64url-chunk>` with immediate per-frame CRC-32 validation, out-of-order/duplicate tolerance, session-mismatch detection, size caps, and `zeroize()` memory hygiene.
3. **Offline QR SVG Renderer & Bulk Transfer / Migration UI (`packages/ui`):**
   - Add pure-ESM, zero-dependency QR matrix encoder **`uqr@^0.1.2`** to `packages/ui` and build an accessible high-contrast `<QrCodeSvg />` component (always rendering pure black modules on a white 4-module quiet zone even in Dark Mode).
   - Add **"Transfer via QR (Bulk)"** to `HamburgerMenu.tsx` opening `QrTransferModal.tsx` with two tabs:
     - **Send Vault:** Shows active account count, CSPRNG transfer code (with Regenerate + Copy + optional custom passphrase toggle), encrypts in the Argon2id Web Worker, and displays an animated multi-frame QR loop with Pause/Resume, Speed toggle (Normal / Slow), and Previous/Next frame stepping.
     - **Receive Vault:** Supports both live mobile camera scanning (`platform.camera.scanQrCode()`) and paste/manual payload entry (for desktop & accessible fallback), auto-detecting **both** `EWA1|...` encrypted multi-frame QR transfers and `otpauth-migration://` Google Authenticator export QRs, then routing directly into the existing **`ConflictDialog` + `commitImport()`** non-destructive merge flow.
   - Enhance `QrScannerView.tsx` (in `+ Add Account`) so scanning an `otpauth-migration://` QR code seamlessly hands off to `QrTransferModal` instead of throwing an invalid-scheme error.
4. **Deterministic Multi-Frame Test Harness (`packages/platform`, `apps/client`):**
   - Extend `MockPlatformControls` and `EwaTestBridge` with `setQrScanQueue(results: Array<string | null>)` (backwards-compatible with `setNextQrScanResult`) for deterministic multi-frame camera tests.
5. **Comprehensive Security Audit Suite, Dossier & CI Matrix Hardening:**
   - Add `packages/core/test/security-audit.test.ts` covering zero-plaintext canary sweeps across `vault.enc`, `.ewa`, and every `EWA1` QR frame; exhaustive tamper/downgrade tests; fixed-parameter Argon2id verification & timing benchmark; `zeroize()` memory hygiene; and `fast-check` fuzzing of Protobuf & QR frame parsers.
   - Add `e2e/web/qr-transfer-migration.spec.ts` (Desktop & Mobile) and extend `e2e/web/accessibility.spec.ts` with Axe WCAG AA Light & Dark checks on `QrTransferModal`.
   - Author `docs/SECURITY_AUDIT_CHECKLIST.md` mapping every threat model control and PRD NFR across all 5 OS platforms to exact code paths and automated tests.
   - Harden `.github/workflows/ci.yml` to enforce `packages/core` coverage checks and run Electron Desktop E2E (`xvfb-run`) on `ubuntu-latest`.

### Explicitly Out of Scope (Do NOT Implement in M5)
- Phase 2 Zero-Knowledge Multi-Device Sync (`services/sync-server`, `packages/core/src/sync/`) — deferred to Milestone M6.
- Phase 1.5 Optional Chrome MV3 Extension (`apps/extension`) — deferred/optional.
- Desktop webcam live video decoding (`getUserMedia` / WebRTC) — desktop receives QR transfers cleanly via paste / clipboard / `.ewa` file import, keeping zero camera permissions or media surface on desktop.
- Modifying `apps/desktop` main-process IPC or `apps/mobile` native iOS/Android code (all M3/M4 security controls remain untouched and must stay green).
- Adding any runtime dependency to `packages/core` (the Protobuf wire decoder, Base64URL, CRC-32, and QR framer are 100% pure TypeScript with zero new dependencies).

---

## 2. Package Dependencies & Configuration Updates

### 2.1 `packages/ui/package.json`
Add a single pure-ESM, zero-dependency QR encoder to `dependencies`:
```json
"uqr": "^0.1.2"
```
*(No `@types/uqr` needed — `uqr` ships full TypeScript declarations. Zero DOM, Node, or Canvas dependencies; compiles cleanly in Vite, Vitest/jsdom, Electron, and Capacitor.)*

### 2.2 Strict Boundary Check (`AGENTS.md`)
- `packages/core`: **ZERO** new dependencies. Must continue to pass all `eslint.config.mjs` boundary rules (no `Buffer`, `btoa`, `atob`, `process`, `window`, `document`, `node:*`, `react`, `electron`, `@capacitor/*`).
- `packages/platform`: **ZERO** new dependencies.
- `packages/ui`: Only `uqr` added (pure TypeScript math; zero platform/DOM/network calls).

---

## 3. Exact Files to Create or Modify

```text
packages/core/src/
├── errors.ts                                         # Modify: add INVALID_MIGRATION_URI & INVALID_QR_TRANSFER_FRAME error codes + classes
├── crypto/
│   └── encoding.ts                                   # Modify: add bytesToBase64Url & base64UrlToBytes (strict RFC 4648 §5, canonical trailing-bit check)
├── otp/
│   ├── otpauth-migration.ts                          # Create: zero-dep Protobuf decoder/encoder for otpauth-migration:// + GoogleMigrationBatchAssembler
│   └── index.ts                                      # Modify: export otpauth-migration.ts
└── vault/
    ├── qr-transfer.ts                                # Create: CSPRNG transfer code, CRC-32, EWA1 framing & QrTransferAssembler with zeroize()
    └── index.ts                                      # Modify: export qr-transfer.ts

packages/core/test/
├── otpauth-migration.test.ts                         # Create: unit + multi-batch + fuzz tests for Google Authenticator migration parser
├── qr-transfer.test.ts                               # Create: unit + CRC/tamper/out-of-order/session-mismatch/zeroize + fuzz tests
└── security-audit.test.ts                            # Create: comprehensive zero-plaintext, tamper/downgrade, KDF timing, memory hygiene suite

packages/platform/src/
└── mock-adapter.ts                                   # Modify: add setQrScanQueue(results) to MockPlatformControls (backwards-compatible)

packages/platform/test/
└── mock-adapter.test.ts                              # Modify: add test covering setQrScanQueue FIFO consumption

packages/ui/
├── package.json                                      # Modify: add "uqr": "^0.1.2"
├── src/
│   ├── context/
│   │   └── VaultContext.tsx                          # Modify: add previewDirectImport(accounts) reusing analyzeImport()
│   ├── components/
│   │   ├── QrCodeSvg.tsx                             # Create: offline uqr SVG renderer with white quiet zone
│   │   ├── QrTransferModal.tsx                       # Create: Send (animated encrypted QR) & Receive (EWA1 + otpauth-migration://) modal
│   │   ├── HamburgerMenu.tsx                         # Modify: add "Transfer via QR (Bulk)" button (data-testid="menu-qr-transfer")
│   │   ├── QrScannerView.tsx                         # Modify: detect otpauth-migration:// and hand off via optional onMigrationScanned callback
│   │   ├── AddAccountFlow.tsx                        # Modify: thread optional onMigrationScanned callback
│   │   └── Icons.tsx                                 # Modify: add PauseIcon, PlayIcon, ChevronLeftIcon, ChevronRightIcon if needed
│   ├── App.tsx                                       # Modify: wire QrTransferModal state (reset on lock) + menu action + scanner handoff
│   └── index.ts                                      # Modify: export QrCodeSvg and QrTransferModal
└── test/
    └── qr-transfer-and-migration.test.tsx            # Create: RTL component tests for Send/Receive EWA1 & otpauth-migration:// + ConflictDialog

apps/client/src/
└── test-bridge.ts                                    # Modify: expose setQrScanQueue(results) on EwaTestBridge

e2e/web/
├── qr-transfer-migration.spec.ts                     # Create: Playwright E2E (Desktop + Mobile) for EWA1 QR transfer + Google migration + zero-network
└── accessibility.spec.ts                             # Modify: include QrTransferModal (Send + Receive) in Axe Light & Dark scans

docs/
└── SECURITY_AUDIT_CHECKLIST.md                       # Create: Phase 1 v1.0 RC Security Audit Readiness Dossier

.github/workflows/
└── ci.yml                                            # Modify: add core test:coverage check & Electron E2E job on ubuntu-latest (xvfb-run)
```

---

## 4. Detailed Architecture & Module Specifications

### 4.1 Core Error Types (`packages/core/src/errors.ts`)

Add two error codes to `CoreErrorCode`:
- `'INVALID_MIGRATION_URI'`
- `'INVALID_QR_TRANSFER_FRAME'`

Add two `CoreError` subclasses:
```ts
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
```

---

### 4.2 Base64URL Codec (`packages/core/src/crypto/encoding.ts`)

Add strict unpadded RFC 4648 §5 Base64URL helpers using pure TypeScript (no `btoa`/`atob`/`Buffer`):

```ts
/** Encode bytes into unpadded RFC 4648 §5 Base64URL (`A-Za-z0-9-_`). */
export function bytesToBase64Url(bytes: Uint8Array): string;

/** Decode unpadded (or properly padded) RFC 4648 §5 Base64URL into bytes, rejecting invalid chars and non-canonical trailing bits. */
export function base64UrlToBytes(input: string): Uint8Array;
```
- **Rules:**
  - Reject whitespace inside Base64URL strings (strict `^[A-Za-z0-9_-]*={0,2}$`, reject `length % 4 === 1`).
  - Enforce RFC 4648 §3.5 canonical trailing-bit check (identical to `base64ToBytes`), throwing `VaultCryptoError` on malformed input or non-zero trailing bits.

---

### 4.3 Google Authenticator `otpauth-migration://` Parser (`packages/core/src/otp/otpauth-migration.ts`)

#### Constants & Caps
```ts
export const MAX_MIGRATION_URI_LENGTH = 64 * 1024; // 64 KiB
export const MAX_MIGRATION_PAYLOAD_BYTES = 48 * 1024; // 48 KiB
export const MAX_MIGRATION_ACCOUNTS_PER_BATCH = 500;
export const MAX_MIGRATION_BATCH_SIZE = 100;
export const MAX_MIGRATION_TOTAL_ACCOUNTS = 2_000;
```

#### Public Types & Functions
```ts
export interface SkippedMigrationEntry {
  index: number;
  name: string;
  issuer: string;
  reason: string;
}

export interface ParsedMigrationBatch {
  version: number;
  batchSize: number;
  batchIndex: number;
  batchId: number;
  accounts: ExportedAccountRecord[];
  skipped: SkippedMigrationEntry[];
}

export interface MigrationBatchAddResult {
  status: 'accepted' | 'duplicate' | 'batch_mismatch';
  batchId: number;
  batchIndex: number;
  batchSize: number;
  receivedCount: number;
  isComplete: boolean;
  totalAccounts: number;
  totalSkipped: number;
}

export function isOtpAuthMigrationUri(raw: string): boolean;

export function parseOtpAuthMigrationUri(rawUri: string): ParsedMigrationBatch;

/** Serialize accounts into an `otpauth-migration://offline?data=...` URI (for testing & interop). */
export function serializeOtpAuthMigrationUri(options: {
  accounts: readonly ExportedAccountRecord[];
  version?: number;
  batchSize?: number;
  batchIndex?: number;
  batchId?: number;
}): string;

export class GoogleMigrationBatchAssembler {
  addUri(rawUri: string): MigrationBatchAddResult;
  getProgress(): {
    batchId: number | null;
    batchSize: number;
    receivedIndices: number[];
    isComplete: boolean;
    totalAccounts: number;
    totalSkipped: number;
  };
  /** Returns all accounts accumulated so far (ordered by batchIndex ascending). */
  getAccounts(): ExportedAccountRecord[];
  getSkipped(): SkippedMigrationEntry[];
  reset(): void;
}
```

#### Parsing & Security Rules
1. **`isOtpAuthMigrationUri(raw)`:** Returns `true` iff `raw.trim().toLowerCase().startsWith('otpauth-migration://')`.
2. **URI Validation:**
   - Reject `trimmed.length > MAX_MIGRATION_URI_LENGTH`.
   - Parse via `new URL(trimmed)`. Verify `url.protocol.toLowerCase() === 'otpauth-migration:'`, `url.hostname.toLowerCase() === 'offline'`, and `url.username === '' && url.password === '' && url.port === ''`.
   - Extract raw `data` query parameter **without** letting `URLSearchParams` convert `+` to space (reuse same raw query extraction pattern as `otpauth-uri.ts`).
   - Percent-decode `data` (`decodeURIComponent`). If the decoded value contains spaces (from naive URL encoding of `+`), normalize spaces back to `+` only if strict Base64 characters otherwise match, OR accept standard Base64 (`+`, `/`, `=`) and Base64URL (`-`, `_`, unpadded). Reject any other characters with `InvalidMigrationUriError`.
   - Decode bytes; reject empty or `bytes.byteLength > MAX_MIGRATION_PAYLOAD_BYTES`.
3. **Minimal Protobuf v3 Wire Decoder (No External Deps):**
   - Implement `readVarint(buf, offset): { value: bigint; nextOffset: number }`:
     - Maximum 10 bytes (standard 64-bit Protobuf varint). Reject truncated varints and > 10-byte varints (DoS guard).
     - Decode as unsigned 64-bit `bigint`; convert signed `int32` fields (`version`, `batch_size`, `batch_index`, `batch_id`) cleanly via `BigInt.asIntN(32, value)`.
   - Implement `skipField(buf, offset, wireType)`:
     - `0` (varint): advance past varint.
     - `1` (64-bit): check `offset + 8 <= buf.length`, advance 8.
     - `2` (length-delimited): read length varint, check non-negative safe int & `nextOffset + len <= buf.length`, advance `len`.
     - `5` (32-bit): check `offset + 4 <= buf.length`, advance 4.
     - Any other wire type (`3`, `4`, `6`, `7`): throw `InvalidMigrationUriError('Unsupported protobuf wire type')`.
   - **Outer `MigrationPayload` fields:**
     - Field `1` (wireType `2`): decode `OtpParameters` sub-message; enforce `entries.length <= MAX_MIGRATION_ACCOUNTS_PER_BATCH`.
     - Field `2` (wireType `0`): `version` (default `1`; reject `< 0`).
     - Field `3` (wireType `0`): `batch_size` (default `1`; must be integer in `[1, MAX_MIGRATION_BATCH_SIZE]`).
     - Field `4` (wireType `0`): `batch_index` (default `0`; must be integer in `[0, batchSize - 1]`).
     - Field `5` (wireType `0`): `batch_id` (default `0`, 32-bit signed integer).
   - **Inner `OtpParameters` fields:**
     - Field `1` (wireType `2`): raw `secret` bytes (must be `1..512` bytes; encode via `encodeBase32(secretBytes)`). If missing/empty/oversized, record in `skipped` with reason `'Missing or invalid secret key'`.
     - Field `2` (wireType `2`): UTF-8 `name` string (reject invalid UTF-8).
     - Field `3` (wireType `2`): UTF-8 `issuer` string (reject invalid UTF-8).
     - Field `4` (wireType `0`): `algorithm` enum: `0|1 → 'SHA-1'`, `2 → 'SHA-256'`, `3 → 'SHA-512'`, `4 → skip ('Unsupported algorithm: MD5')`, other → skip (`'Unsupported algorithm'`).
     - Field `5` (wireType `0`): `digits` enum: `0|1 → 6`, `2 → 8`, other → skip (`'Unsupported digit count'`).
     - Field `6` (wireType `0`): `type` enum: `0|2 → 'totp'`, `1 → 'hotp'`, other → skip (`'Unsupported OTP type'`).
     - Field `7` (wireType `0`): `counter` (`int64`; must be `>= 0` and `<= Number.MAX_SAFE_INTEGER` for HOTP, else skip `'Invalid HOTP counter'`).
   - **Identity Normalization:**
     - Split `name` on first `:` if present (`labelIssuer` + `accountId`); prefer non-empty Field 3 `issuer`, falling back to `labelIssuer`.
     - Clamp `issuer` (`MAX_ISSUER_LENGTH`), `accountId` (`MAX_ACCOUNT_ID_LENGTH`), and `displayName` (`(issuer || accountId || 'Account').slice(0, MAX_DISPLAY_NAME_LENGTH)`).
     - Populate `otpauthUri` via `serializeOtpAuthUri(...)` and default `period: 30`.
   - If `accounts.length === 0 && skipped.length === 0`, throw `InvalidMigrationUriError('Migration QR contains no accounts')`.
   - Zeroize temporary raw `secret` byte slices after Base32 encoding.

---

### 4.4 Offline Encrypted Multi-Frame QR Transfer (`packages/core/src/vault/qr-transfer.ts`)

#### Constants & Caps
```ts
export const QR_TRANSFER_PROTOCOL_VERSION = 'EWA1' as const;
export const DEFAULT_QR_CHUNK_BYTES = 280;
export const MIN_QR_CHUNK_BYTES = 64;
export const MAX_QR_CHUNK_BYTES = 600;
export const MAX_QR_TRANSFER_FRAMES = 200;
export const MAX_QR_TRANSFER_BYTES = 128 * 1024; // 128 KiB
export const TRANSFER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // 32 unambiguous chars (5 bits/char)
export const TRANSFER_CODE_LENGTH = 12; // 60 bits CSPRNG entropy
```

#### Public Types & Functions
```ts
export interface QrTransferFrame {
  version: 'EWA1';
  sessionId: string; // 8 lowercase hex chars
  index: number;     // 1-based [1..total]
  total: number;     // [1..MAX_QR_TRANSFER_FRAMES]
  checksum: string;  // 8 lowercase hex chars (IEEE CRC-32)
  chunk: Uint8Array;
  raw: string;       // "EWA1|<sessionId>|<index>/<total>|<checksum>|<base64url>"
}

export interface QrTransferFrameAddResult {
  status: 'accepted' | 'duplicate' | 'session_mismatch';
  sessionId: string;
  index: number;
  total: number;
  receivedCount: number;
  isComplete: boolean;
}

export interface QrTransferProgress {
  sessionId: string | null;
  total: number;
  receivedIndices: number[]; // sorted 1-based indices
  receivedCount: number;
  isComplete: boolean;
}

/** Generate a CSPRNG 12-char transfer code formatted as `XXXX-XXXX-XXXX` (60 bits entropy). */
export function generateTransferCode(): string;

/** Normalize a user-typed transfer code or passphrase (strips spaces/hyphens for 12-char codes, preserves custom passphrases verbatim). */
export function normalizeTransferCode(input: string, isAutoGeneratedCode: boolean): string;

/** Return true if a raw QR string begins with the `EWA1|` transfer frame prefix. */
export function isQrTransferFrame(raw: string): boolean;

/** Compute IEEE 802.3 CRC-32 as an 8-char lowercase hex string (integrity pre-check only; AEAD provides authenticity). */
export function crc32Hex(input: Uint8Array): string;

/** Split an encrypted `.ewa` payload into `EWA1` QR frames. Throws if empty or exceeds MAX_QR_TRANSFER_BYTES / MAX_QR_TRANSFER_FRAMES. */
export function encodeQrTransferFrames(
  encryptedEwaBytes: Uint8Array,
  options?: { chunkByteSize?: number; sessionId?: string }
): QrTransferFrame[];

/** Parse and CRC-verify a single `EWA1` QR frame string. Throws `InvalidQrTransferFrameError` on any format/range/CRC error. */
export function parseQrTransferFrame(raw: string): QrTransferFrame;

/** Stateful out-of-order reassembler for `EWA1` encrypted QR frames. */
export class QrTransferAssembler {
  addFrame(raw: string): QrTransferFrameAddResult;
  getProgress(): QrTransferProgress;
  /** Reassemble all received frames in 1..total order into encrypted `.ewa` bytes. Throws if incomplete. */
  assemble(): Uint8Array;
  /** Scrub all buffered chunk byte arrays in place and reset session state. */
  zeroize(): void;
}
```

#### Critical Security & Correctness Details
1. **Unbiased Transfer Code Generation:**
   - `TRANSFER_CODE_ALPHABET.length === 32` (exact power of 2). Use `randomBytes(TRANSFER_CODE_LENGTH)` and map `byte & 0x1f` (zero modulo bias!) → 60 bits of uniform CSPRNG entropy.
   - Format as `XXXX-XXXX-XXXX` for display. When `isAutoGeneratedCode === true`, `normalizeTransferCode` strips ASCII whitespace and `-` and uppercases so `abcd 2345 efgh` matches `ABCD-2345-EFGH`. When `isAutoGeneratedCode === false` (custom passphrase), do NOT strip characters or change case — pass the exact user passphrase directly to Argon2id!
2. **Strict Frame Wire Format:**
   - Exact regex: `/^EWA1\|([0-9a-f]{8})\|([1-9]\d{0,2})\/([1-9]\d{0,2})\|([0-9a-f]{8})\|([A-Za-z0-9_-]+)$/`
   - Enforce `1 <= total <= MAX_QR_TRANSFER_FRAMES` and `1 <= index <= total`.
   - Compute CRC-32 over UTF-8 bytes of `${sessionId}|${index}/${total}|${base64urlChunk}` and compare to `checksum`; mismatch throws `InvalidQrTransferFrameError('QR frame checksum mismatch')`.
   - Decode `base64urlChunk` via `base64UrlToBytes`; reject empty chunk or chunk > `MAX_QR_CHUNK_BYTES`.
3. **Assembler Invariants:**
   - On first valid frame, lock `sessionId` and `total`.
   - Subsequent frame with different `sessionId` or different `total` returns `{ status: 'session_mismatch', ... }` without mutating state.
   - Duplicate `index` with identical chunk bytes returns `{ status: 'duplicate', ... }`; duplicate `index` with conflicting chunk bytes throws `InvalidQrTransferFrameError('Conflicting duplicate QR frame')`.
   - Enforce cumulative received bytes `<= MAX_QR_TRANSFER_BYTES`.
   - `zeroize()` overwrites every stored `Uint8Array` chunk with `0` (`zeroize(chunk)`) before clearing the `Map`.

---

### 4.5 MockPlatformAdapter & TestBridge Extension (`packages/platform`, `apps/client`)

1. **`packages/platform/src/mock-adapter.ts`:**
   - Replace single `let nextQrScanResult: string | null = null` with `let qrScanQueue: Array<string | null> = []`.
   - `setNextQrScanResult(result: string | null)`: sets `qrScanQueue = result === null ? [] : [result]` (wait — if someone explicitly passes `null`, `scanQrCode()` returns `null` when queue is empty anyway, preserving 100% existing behavior!).
   - Add `setQrScanQueue(results: Array<string | null>): void` to `MockPlatformControls`: sets `qrScanQueue = [...results]`.
   - `camera.scanQrCode()`: returns `qrScanQueue.length > 0 ? (qrScanQueue.shift() ?? null) : null`.
2. **`apps/client/src/test-bridge.ts`:**
   - Expose `setQrScanQueue(results: Array<string | null>): void` on `EwaTestBridge` delegating to `adapter.mockControls.setQrScanQueue(results)`.

---

### 4.6 Shared UI Components (`packages/ui`)

#### 1. `packages/ui/src/context/VaultContext.tsx`
Add `previewDirectImport(importedAccounts: readonly ExportedAccountRecord[]): ImportAnalysis` to `VaultContextValue`:
```ts
const previewDirectImport = useCallback(
  (importedAccounts: readonly ExportedAccountRecord[]) => {
    if (!vaultService.isUnlocked()) {
      throw new VaultLockedError();
    }
    const activeAccounts = vaultService.listAccounts({ sortBy: 'displayName' });
    return analyzeImport(activeAccounts, importedAccounts);
  },
  [vaultService]
);
```

#### 2. `packages/ui/src/components/QrCodeSvg.tsx`
- Uses `encode(value, { ecc: 'M', border: 4 })` from `uqr`.
- Renders a crisp `<svg role="img" aria-label={label} data-testid={testId} viewBox={...} shapeRendering="crispEdges">` inside an **always-white** rounded container (`bg-white p-3 rounded-2xl border border-border-subtle`) with pure `#000000` `<path>` modules (coalescing dark modules into a single SVG `d` path for optimal performance!).
- Guarantees scanability in both Light and Dark themes and passes WCAG AA Axe checks cleanly.

#### 3. `packages/ui/src/components/QrTransferModal.tsx`
Props:
```ts
export interface QrTransferModalProps {
  isOpen: boolean;
  initialTab?: 'send' | 'receive';
  initialPayload?: string | null;
  onClose: () => void;
  onImported: (summary: ImportSummary) => void;
  onNotify: (message: string) => void;
}
```
- Uses `<Modal isOpen={isOpen} onClose={resetAndClose} labelledBy="qr-transfer-title" maxWidthClass="max-w-lg" testId="qr-transfer-modal">`.
- **Tab Bar** (`role="tablist"`):
  - `Send Vault` (`data-testid="qr-tab-send"`)
  - `Receive Vault` (`data-testid="qr-tab-receive"`)
- **Send Vault Tab:**
  - If `accounts.length === 0`: displays empty-state message ("Add at least one account before transferring your vault via QR.").
  - **Setup state:**
    - Toggle between **Auto-generated Transfer Code** (default: 12-char `XXXX-XXXX-XXXX` with `Regenerate` button, `data-testid="qr-transfer-code"`) and **Custom Passphrase** (min 8 chars, `autoComplete="off"`, `spellCheck={false}`).
    - Button **"Generate Encrypted QR"** (`data-testid="qr-generate-button"`): encrypts active accounts via `exportEncrypted(secret)` (using Argon2id Web Worker!) and calls `encodeQrTransferFrames(ewaBytes)`, zeroizing `ewaBytes` immediately after framing!
  - **Display / Playback state:**
    - Renders `<QrCodeSvg value={frames[activeIndex]!.raw} ... />` with `data-testid="qr-transfer-svg"` and `data-frame-raw={frames[activeIndex]!.raw}`?
      - **SECURITY NOTE:** Do NOT put raw secrets in DOM attributes — wait, `frames[activeIndex]!.raw` IS **AES-256-GCM ciphertext** (`EWA1|...`, zero plaintext!), and exposing `data-frame-index` + `data-frame-total` + a collapsible/copyable "Copy frame text" or `data-frame-payload` (encrypted ciphertext only!) allows both manual desktop-to-desktop transfer AND deterministic Playwright E2E verification without any plaintext leakage! Even better: include a clean **"Copy Frame Text"** button (`data-testid="qr-copy-frame"`) and `data-frame-index={activeIndex + 1}` / `data-frame-total={frames.length}` on the QR container (and keep ciphertext in `data-frame-ciphertext` only if needed, OR let E2E click Copy Frame Text / step frames!). Putting `data-frame-index`, `data-frame-total`, and a **"Copy current frame"** button (which writes the encrypted `EWA1|...` string via `platform.clipboard.copySensitive` or lets user copy for offline bridge) is super practical AND makes E2E 100% realistic!
    - Playback controls:
      - Auto-cycles via `setInterval` at `330ms` (Normal) or `650ms` (Slow) when `frames.length > 1` and `!isPaused`.
      - **Prev** (`data-testid="qr-prev-frame"`), **Pause / Resume** (`data-testid="qr-toggle-play"`), **Next** (`data-testid="qr-next-frame"`), Speed toggle (**Normal / Slow**), and label `Frame X of N` (`data-testid="qr-frame-counter"`).
    - Prominent **Transfer Code** card (when auto-generated) showing `XXXX-XXXX-XXXX` with **Copy Code** button (`data-testid="qr-copy-code"`).
    - Clear security notice: *"Every QR frame is encrypted with Argon2id + AES-256-GCM. The receiving device needs both the QR frames and the transfer code."*
- **Receive Vault Tab:**
  - **Capture state:**
    - If `platform.capabilities.hasLiveQrScanner`: primary **"Scan QR Frame"** button (`data-testid="qr-receive-scan"`) calling `platform.camera.scanQrCode()`.
    - On **all platforms** (default open on Desktop, collapsible or visible below scan on Mobile): a clean **Paste QR Payload / Migration URI** form (`<textarea>` or `<input>` with `data-testid="qr-receive-input"`, `autoComplete="off"`, `spellCheck={false}`) + **"Add Scanned Payload"** button (`data-testid="qr-receive-submit"`).
    - Also accepts `initialPayload` prop (when routed from `QrScannerView` after scanning an `otpauth-migration://` URI) and ingests it automatically on open!
    - **Smart Payload Routing:**
      - If `isQrTransferFrame(trimmed)`: feeds into `QrTransferAssembler`.
        - Shows progress bar + `X / N frames received` (`data-testid="qr-receive-progress"`).
        - On `duplicate`: shows subtle non-error info note `"Frame X already captured"`.
        - On `session_mismatch`: shows alert with **"Reset & Start New Transfer"** button.
        - On invalid/tampered CRC: shows `role="alert"` (`data-testid="qr-receive-error"`) `"Invalid or corrupted QR frame"`.
        - When `isComplete`: assembles encrypted `.ewa` bytes, zeroizes assembler, and transitions to **Unlock / Transfer Code** step!
      - Else if `isOtpAuthMigrationUri(trimmed)`: feeds into `GoogleMigrationBatchAssembler`.
        - Shows progress (`X of N Google Authenticator QR codes scanned`, `Y accounts ready`).
        - If any entries were skipped (e.g., MD5), displays a clear warning list naming skipped entries & reasons.
        - When `isComplete` (e.g., `batchSize === 1` immediately, or all batches received): calls `previewDirectImport(assembler.getAccounts())` and transitions straight to **Resolve Conflicts** step! If `batchSize > 1` and partially scanned, also provides **"Import X scanned accounts now"** button.
      - Else: shows clear error `"Unrecognized QR payload. Scan an Everywhere Auth transfer QR (EWA1) or Google Authenticator export QR (otpauth-migration://)."`
  - **Transfer Code / Passphrase step (for `EWA1`):**
    - Input for Transfer Code or Custom Passphrase (`data-testid="qr-receive-code"`, `autoComplete="off"`, `spellCheck={false}`), with Show/Hide toggle.
    - Auto-detects 12-char transfer code normalization vs custom passphrase: if `code` matches `/^[A-HJ-NP-Z2-9\s-]{12,}$/i` (12 valid transfer-code chars after stripping spaces/hyphens), try normalized transfer code first; if custom passphrase fails/differs, allow trying exact input cleanly! Specifically:
      - In `Send Vault`: when auto-generated, encrypt with `normalizeTransferCode(code, true)` (12 uppercase chars without hyphens); when custom, encrypt with raw custom passphrase.
      - In `Receive Vault`: provide a checkbox/mode or try exact passphrase when user checks "Custom passphrase", or even cleaner: let `Receive Vault` have a simple toggle **"Auto-generated code (XXXX-XXXX-XXXX)"** vs **"Custom passphrase"** (defaulting to auto-generated code; if decryption fails on auto-generated normalization AND input differs from raw, show wrong-code error cleanly without double-Argon2id delay!). Even simpler & better UX: in `Send Vault`, encrypt with the exact normalized code (`ABCD-EFGH-JKLM` → `ABCDEFGHJKLM`), and in `Receive Vault` show a toggle or hint `"Enter the 12-character transfer code (hyphens optional) or custom passphrase"` — if input after stripping spaces/hyphens is 12 chars of `TRANSFER_CODE_ALPHABET` AND contains only hyphens/spaces/alphanumerics, normalize it; wait: what if someone's custom passphrase happens to be 12 uppercase chars? A simple segmented toggle (**Transfer Code** vs **Custom Passphrase**, matching Send!) guarantees 100% determinism with zero ambiguity!
    - On wrong code/passphrase: displays `role="alert"` (`data-testid="qr-receive-error"`) `"Incorrect transfer code or corrupted transfer. Please try again or cancel."`, clears input, focuses input, and retains encrypted bytes for retry!
    - On success: zeroizes reassembled encrypted bytes, clears code state, and transitions to **Resolve Conflicts** step!
  - **Resolve Conflicts step (shared by both `EWA1` and `otpauth-migration://`):**
    - Reuses `<ConflictDialog />` verbatim when `analysis.conflicts.length > 0` (supporting `Overwrite`, `Keep Both (2)/(3)`, `Skip`, and Apply to all), or clean summary confirmation when `conflicts.length === 0`.
    - Calls `commitImport(analysis, resolutions)`, invokes `onImported(summary)`, scrubs all memory/state, and closes!
  - **Memory Hygiene:** On close, tab switch, vault lock, or unmount, zeroize `QrTransferAssembler`, zeroize any `reassembledBytes: Uint8Array`, reset `GoogleMigrationBatchAssembler`, clear all frames, transfer codes, passphrases, and `analysis` from React state!

#### 4. `HamburgerMenu.tsx`, `QrScannerView.tsx`, `AddAccountFlow.tsx`, `App.tsx`
- **`HamburgerMenu.tsx`:** Add `onQrTransfer: () => void` prop and menu item `"Transfer via QR (Bulk)"` (`data-testid="menu-qr-transfer"`).
- **`QrScannerView.tsx`:** Accept optional `onMigrationScanned?: (rawUri: string) => void`. When `raw` is scanned and `isOtpAuthMigrationUri(raw)` is true, invoke `onMigrationScanned(raw)` instead of calling `parseOtpAuthUri(raw)`.
- **`AddAccountFlow.tsx`:** Accept optional `onMigrationScanned?: (rawUri: string) => void` and forward to `QrScannerView`.
- **`App.tsx`:** Manage `isQrTransferOpen`, `qrTransferInitialTab`, `qrTransferInitialPayload`, reset all on lock (`status !== 'unlocked'`), wire `HamburgerMenu` → `onQrTransfer`, wire `AddAccountFlow` → `onMigrationScanned` (closes Add modal, opens `QrTransferModal` on `'receive'` with `initialPayload`), and render `<QrTransferModal />`.

---

### 4.7 Security Audit Readiness Dossier (`docs/SECURITY_AUDIT_CHECKLIST.md`)

Create a clear, structured v1.0 RC audit checklist documenting:
1. **Cryptographic Architecture & Invariants:** RFC 4226/6238, Web Crypto AES-256-GCM + AAD, fixed Argon2id (`m=65536 KiB, t=3, p=1` via `hash-wasm` Web Worker), HKDF-SHA256, zero custom crypto, transfer code entropy (60-bit CSPRNG + Argon2id), `zeroize()` hygiene.
2. **NFR 1 (Offline-First & Zero Telemetry):** Strict CSP (`connect-src 'none'`), Electron `network-guard.ts`, Android manifest stripping (`INTERNET`, `ACCESS_NETWORK_STATE`, `datatransport`), iOS `disableTransitiveTelemetry()` (`GDTCORRegistrar`), zero external font/icon fetches, Playwright 0-request assertions.
3. **NFR 2 (Clean Uninstall & Zero Plaintext Persistence):** Local `vault.enc` AES-GCM + atomic writes, Electron `safeStorage` + NSIS `${ifNot} ${isUpdated}` + Linux `postrm` + macOS Wipe, iOS `ewa_install_sentinel_v1` + `isProtectedDataAvailable` + `whenUnlockedThisDeviceOnly` + `isExcludedFromBackup`, Android `allowBackup="false"` + `data_extraction_rules.xml` + Android Keystore.
4. **Platform Hardening Matrix:** Electron (`@electron/fuses`, sandbox, contextIsolation, `app://` symlink/CSP guard, IPC Zod schemas), iOS (WKWebView `isInspectable=false`, privacy overlay, `UIPasteboard` `.localOnly`+`.expirationDate`), Android (`FLAG_SECURE`, WebView hardening, `EXTRA_IS_SENSITIVE`, native `clearSensitiveIfMatching` + `clearPrimaryClip()`).
5. **Automated Evidence Map:** Exact test files and verification commands proving each control.

---

### 4.8 CI Matrix Hardening (`.github/workflows/ci.yml`)

Update `.github/workflows/ci.yml` while keeping CI fast and reliable:
1. In `quality-and-tests`: add `pnpm --filter @everywhere-auth/core test:coverage` on `ubuntu-latest` (or all matrix OSes) to enforce `>= 95%` core test coverage continuously.
2. Add an `e2e-electron` job on `ubuntu-latest` (`needs: quality-and-tests`) that runs:
   - `pnpm install --frozen-lockfile`
   - `pnpm build`
   - `xvfb-run --auto-servernum pnpm test:e2e:electron`
   - Uploads `playwright-report/` artifact on failure.

---

## 5. Required Automated Tests

### 5.1 `packages/core/test/otpauth-migration.test.ts` (Vitest + `fast-check`)
1. Round-trip `serializeOtpAuthMigrationUri` → `parseOtpAuthMigrationUri` across TOTP/HOTP, SHA-1/SHA-256/SHA-512, 6/8 digits, colon-in-name (`Issuer:alice@example.com`), explicit issuer override, and Unicode labels.
2. Known Google Authenticator protobuf byte vector verification (hand-crafted raw Protobuf bytes verifying exact field tags `1..7`, raw secret bytes → Base32, enum mappings `0/1/2/3`, default omitted fields).
3. Multi-batch migration (`GoogleMigrationBatchAssembler`): 3-batch export added out of order (`2`, `0`, `1`), duplicate batch handling, `batch_mismatch` handling, ordered `getAccounts()`.
4. Graceful skipping of unsupported entries (e.g., `algorithm = 4 (MD5)`, empty secret) while importing valid sibling accounts; throws `InvalidMigrationUriError` when URI scheme/host/base64/protobuf is malformed or yields 0 accounts and 0 skipped.
5. `fast-check` fuzz test: arbitrary byte arrays and strings never throw unhandled exceptions (only `InvalidMigrationUriError`) and never hang.

### 5.2 `packages/core/test/qr-transfer.test.ts` (Vitest + `fast-check`)
1. `generateTransferCode()`: verifies `XXXX-XXXX-XXXX` format, strictly uses `TRANSFER_CODE_ALPHABET` (no `0/O/1/I`), and generates unique codes across calls.
2. `encodeQrTransferFrames` → `QrTransferAssembler` round-trip with real `exportVaultToEwa` + `importVaultFromEwa` across small (1 frame) and large (10+ frames) vaults.
3. Out-of-order frame assembly, idempotent duplicates, conflicting duplicate rejection, session mismatch detection, CRC-32 mismatch rejection (single-char flip in any segment), bounds enforcement (`> MAX_QR_TRANSFER_FRAMES`, `> MAX_QR_TRANSFER_BYTES`).
4. `QrTransferAssembler.zeroize()` overwrites buffered chunk arrays in place with `0` and resets progress.
5. `fast-check` fuzz test on `parseQrTransferFrame` and `base64UrlToBytes`.

### 5.3 `packages/core/test/security-audit.test.ts` (Vitest)
1. **Zero-Plaintext Canary Audit:** Creates vault with distinctive canary secrets/emails/issuers/displayNames, inspects raw `vault.enc` bytes, `.ewa` export bytes, and **every single `EWA1` QR frame string** — asserts zero occurrences of raw UTF-8, Base32, Base64, Base64URL, or hex encodings of any canary!
2. **Exhaustive Tamper & Downgrade Suite:**
   - Tampering `vault.enc` header/IV/ciphertext/tag fails with `VaultCryptoError`.
   - Tampering `.ewa` KDF params (`memoryKiB: 1024`, `iterations: 1`, `parallelism: 2`), salt, IV, ciphertext, tag, or adding extra keys fails with `InvalidPassphraseOrCorruptFileError`.
   - Tampering an `EWA1` QR frame payload fails immediately at CRC check; forging a valid CRC over a tampered ciphertext chunk STILL fails AES-256-GCM authentication on `importVaultFromEwa`!
3. **KDF Fixed-Parameter & Timing Benchmark:**
   - Asserts `ARGON2ID_PARAMS` equals `{ memoryKiB: 65536, iterations: 3, parallelism: 1, keyLength: 32 }` and measures a real Argon2id derivation completes within `< 5000ms` (with deterministic output check for fixed passphrase + salt).
4. **Memory Hygiene:** Verifies `VaultService.lock()` refuses subsequent reads (`VaultLockedError`), soft-deleted tombstones scrub secrets (`secret === ''`), and `QrTransferAssembler.zeroize()` zeros all buffers.

### 5.4 `packages/platform/test/mock-adapter.test.ts`
- Verify `setQrScanQueue(['a', 'b', null])` yields `'a'`, `'b'`, `null`, `null` in FIFO order and `setNextQrScanResult` remains backwards-compatible.

### 5.5 `packages/ui/test/qr-transfer-and-migration.test.tsx` (Vitest + RTL)
1. **Send Vault:** Renders QR SVG (`data-testid="qr-transfer-svg"`), cycles frames, supports Pause/Resume and Next/Prev stepping, displays transfer code, and clears state on close.
2. **Receive `EWA1` Multi-Frame QR:** Feeds frames out-of-order (via paste and via mobile camera `setQrScanQueue`), rejects tampered frame with error, handles wrong transfer code retry, decrypts with right code, resolves conflict via `ConflictDialog` (`Keep Both (2)`), and commits to vault.
3. **Receive Google Authenticator `otpauth-migration://`:** Parses multi-account migration URI (including skipped MD5 entry warning), resolves duplicate via `ConflictDialog`, and commits to vault.
4. **Mobile `QrScannerView` Handoff:** Scanning an `otpauth-migration://` URI from `+ Add Account` automatically opens `QrTransferModal` in Receive mode and stages the migration.

### 5.6 `e2e/web/qr-transfer-migration.spec.ts` & `e2e/web/accessibility.spec.ts` (Playwright + Axe)
1. **Desktop & Mobile E2E (`qr-transfer-migration.spec.ts`):**
   - Full encrypted multi-frame QR transfer round-trip: add 2 accounts → open `Transfer via QR (Bulk)` → Generate Encrypted QR → assert QR SVG visible, frame counter increments, zero plaintext secret/email in SVG/frame payload → capture frames & transfer code → open Receive tab → submit tampered frame (error), submit frames out of order + duplicate → submit wrong transfer code (error + retry) → submit right transfer code → resolve conflicts (`Keep Both (2)` + `Overwrite`) → verify imported accounts & live RFC TOTP codes → assert **0 external network requests**.
   - Google Authenticator `otpauth-migration://` bulk import (single + multi-batch) on both Desktop (paste) and Mobile (camera queue via `__EWA_TEST__.setQrScanQueue`) + `+ Add Account` QR scanner handoff.
2. **Accessibility (`accessibility.spec.ts`):**
   - Add `QrTransferModal` (Send & Receive views) to both Light and Dark mode `@axe-core/playwright` scans asserting **0 WCAG AA violations**.

---

## 6. Exact Verification Commands & Pass Criteria

The Implementer **must** run every command below and confirm all pass with exit code `0`:

1. `pnpm install` — installs `uqr@^0.1.2` cleanly and updates `pnpm-lock.yaml`.
2. `pnpm format:check` — Prettier clean across all files.
3. `pnpm lint` — ESLint clean, including all strict `packages/core`, `packages/platform`, `packages/ui`, and `apps/client` boundary rules.
4. `pnpm typecheck` — TypeScript strict check passes across all 6 workspace packages.
5. `pnpm --filter @everywhere-auth/core test:coverage` — 100% pass and **>= 95% statements/lines, >= 90% branches, >= 95% functions**.
6. `pnpm test` — 100% pass across all 6 packages (`core`, `platform`, `ui`, `client`, `desktop`, `mobile`).
7. `pnpm build` — builds `apps/client/dist` (0 `__EWA_TEST__`, CSP `connect-src 'none'`), `apps/desktop`, and copies into `apps/mobile`.
8. `pnpm test:e2e` — 100% pass across Desktop & Mobile viewports, including `qr-transfer-migration.spec.ts` and Axe Light/Dark accessibility checks.
9. `pnpm test:e2e:electron` — 100% pass against Electron desktop app.
10. `pnpm --filter @everywhere-auth/mobile ios:build:sim` — `** BUILD SUCCEEDED **`.
11. `pnpm --filter @everywhere-auth/mobile android:build:debug` — `BUILD SUCCESSFUL`.

When complete, update `docs/PROGRESS.md` setting `M5` to `READY_FOR_REVIEW`, recording all verified command outputs and any minor caveats.
