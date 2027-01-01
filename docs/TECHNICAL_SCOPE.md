# Everywhere Auth — Technical Scope & Architecture Specification

**Status:** Draft v1.0  
**Source PRD:** [`docs/PRD.md`](./PRD.md)  
**Target Platforms:** Mobile (iOS, Android) & Desktop (macOS, Windows, Linux)  
**Primary Stack:** TypeScript + React (Shared UI & Core) · Electron (Desktop) · Capacitor (Mobile)  

---

## Table of Contents

1. [Executive Summary & Design Principles](#1-executive-summary--design-principles)
2. [Requirements Traceability Matrix](#2-requirements-traceability-matrix)
3. [Cross-Platform Architecture & Code Reuse Strategy](#3-cross-platform-architecture--code-reuse-strategy)
4. [Monorepo Directory Structure](#4-monorepo-directory-structure)
5. [2FA Algorithm & Protocol Specification](#5-2fa-algorithm--protocol-specification)
6. [Data Model, Local Vault & Security Design](#6-data-model-local-vault--security-design)
7. [Export, Import & Conflict Resolution Specification](#7-export-import--conflict-resolution-specification)
8. [User Journeys & UX Engineering Details](#8-user-journeys--ux-engineering-details)
9. [Zero-Knowledge Multi-Device Sync (Phase 2)](#9-zero-knowledge-multi-device-sync-phase-2)
10. [Platform-Specific Adapters & OS Hardening](#10-platform-specific-adapters--os-hardening)
11. [Phased Implementation Plan](#11-phased-implementation-plan)
12. [Automated Testing, Verification & Test Harnesses](#12-automated-testing-verification--test-harnesses)
13. [CI/CD, Packaging & Release Pipeline](#13-cicd-packaging--release-pipeline)
14. [Risks, Trade-Offs & Mitigations](#14-risks-trade-offs--mitigations)

---

## 1. Executive Summary & Design Principles

**Everywhere Auth** is a standalone-first, cross-platform two-factor authentication (2FA) application targeting iOS, Android, macOS, Windows, and Linux from a single TypeScript codebase.

### Core Architectural Decisions

| Decision Area | Choice | Rationale |
| :--- | :--- | :--- |
| **Cross-Platform Stack** | **TypeScript + React** wrapped in **Electron** (Desktop) and **Capacitor** (iOS/Android) | Achieves ~95% code reuse across all 5 OS targets. Single Vite UI bundle runs in both Electron and Capacitor. Enables standard Playwright E2E and Electron automated UX testing without native UI rewrites. |
| **Cryptographic Runtime** | **Web Crypto API (`crypto.subtle`)** + **`hash-wasm`** (WASM Argon2id) | Zero native C++ compilation dependencies; identical primitives across Node, Electron, iOS WKWebView, and Android WebView, with fast (~0.3–1.2s) fixed-parameter Argon2id (`m=64 MiB, t=3, p=1`) on all platforms. |
| **Local Security Model** | **OS Secure Storage** (Keychain / Android Keystore / Windows DPAPI / Linux `libsecret`) + **AES-256-GCM Encrypted Vault** + **Optional Biometric/PIN App Lock** | Balances low daily friction with strong at-rest encryption and hardware-backed key wrapping. |
| **Sync Rollout** | **Phased:** Phase 1 standalone + encrypted file/QR export-import; Phase 2 opt-in self-hostable **Zero-Knowledge E2EE Sync Server** | Strictly preserves standalone, offline-first NFRs in v1 while designing the data model (UUIDs, tombstones, revision clocks) to support zero-knowledge sync cleanly in Phase 2. |

### Non-Negotiable Principles

1. **Offline-First & Zero Telemetry:** In standalone mode, the application makes **zero** outbound network requests (enforced at runtime via Content Security Policy `connect-src 'none'`).
2. **Secrets Never Persist in Plaintext:** TOTP/HOTP secrets exist in memory only while computing codes or editing an entry; disk storage and exports are always authenticated ciphertext (AES-256-GCM).
3. **Clean Uninstall Guarantee:** Uninstalling the app leaves no recoverable secrets behind, explicitly accounting for OS-specific persistence pitfalls (iOS Keychain persistence, Android Auto Backup, Electron userData directories).
4. **Deterministic Testability:** Every time-sensitive, camera-dependent, or OS-backed behavior sits behind a strict interface (`PlatformAdapter` + `ClockProvider`) so the entire UX can be verified deterministically in automated test harnesses.

---

## 2. Requirements Traceability Matrix

| PRD Requirement | Phase | Technical Realization | Verification Method |
| :--- | :--- | :--- | :--- |
| Works on Android, iOS, Windows, Linux, macOS | Phase 1 | Shared React UI + Electron (Win/Mac/Linux) + Capacitor (iOS/Android) | Matrix CI builds + Electron & Mobile E2E |
| Runs on multiple devices simultaneously | Phase 1 | Deterministic time-based OTP (RFC 6238); identical secrets yield identical codes on all devices without coordination | Cross-device RFC vector & clock-synced E2E tests |
| Standalone, no central server dependency; keys never leave device unless user initiates | Phase 1 | Local encrypted vault only; strict CSP `connect-src 'none'`; no analytics/telemetry | Automated network-interception E2E test asserting 0 requests |
| Deleting app cleans up all secrets | Phase 1 | Android `allowBackup="false"` + Keystore wipe; iOS install-sentinel purge + `NSURLIsExcludedFromBackupKey`; Electron uninstaller cleanup + in-app "Wipe All Data" | Platform integration tests & uninstall checklists |
| Add account: Mobile QR scan w/ manual fallback; Desktop direct to manual form | Phase 1 | Platform capability detection (`capabilities.hasLiveQrScanner`); mobile opens QR camera sheet with "Enter manually" CTA; desktop opens manual form directly (plus optional `otpauth://` paste / QR image drop) | Playwright mobile & desktop viewport E2E + Maestro mobile test |
| Add account: Set display name, live code + countdown preview, hit Add | Phase 1 | Real-time reactive TOTP preview bound to form state once a valid Base32 secret is entered; smooth progress bar | Component test + frozen-clock Playwright E2E |
| List accounts: Grid view, popular service icons & matching brand colors, account ID & display name below logo | Phase 1 | Bundled offline SVG brand catalog (`simple-icons` subset + curated color/contrast map) with deterministic monogram fallback | Unit tests for brand matcher + Playwright visual regression |
| Account detail: Click account to see generated code + visual countdown timer | Phase 1 | Interactive tile expansion / modal detail view with large formatted code (`123 456`), one-click copy (with auto-clear), and animated linear/circular countdown bar | Playwright E2E with clock-stepping verifying rollover |
| Export credentials: Menu entry -> passphrase -> encrypted standard file -> download | Phase 1 | Hamburger menu -> Export modal -> Passphrase + confirmation -> Authenticated encrypted export container -> Native save/share dialog | Unit crypto round-trip + disk-grep plaintext check + E2E |
| Import credentials: Menu entry -> select file -> passphrase -> retry/cancel on wrong passphrase -> non-destructive merge -> Overwrite vs Keep Both `(2)`, `(3)` | Phase 1 | File picker -> Decrypt & validate schema -> Conflict detection -> Per-item / batch conflict resolver modal -> Automatic `(2)`, `(3)` suffix generator | Property-based & unit conflict tests + full E2E import flows |
| Delete account: Hamburger menu + double confirmation | Phase 1 | Accessible via hamburger menu ("Manage / Delete Accounts") & account menu -> Two-step confirmation modal (Step 1: confirm intent; Step 2: irreversible warning & explicit confirm action) | Playwright E2E verifying cancel at step 1/2 preserves account, confirm removes it |
| Bulk migrate to new device | Phase 1 | Encrypted export/import file + Encrypted multi-frame QR transfer (offline phone-to-desktop / phone-to-phone) | Unit chunking/reassembly tests + E2E |
| Auto-sync across devices with zero server visibility | Phase 2 | Opt-in self-hostable zero-knowledge sync server; Argon2id -> HKDF split (`VaultKey` vs `AuthKey`); per-record AES-256-GCM blobs with tombstones | Integration tests inspecting server DB asserting zero plaintext leakage |

---

## 3. Cross-Platform Architecture & Code Reuse Strategy

### High-Level Component Architecture

```mermaid
flowchart TB
    subgraph Shared["Shared TypeScript Packages (~95% of Codebase)"]
        UI["packages/ui\nReact 19 · Tailwind CSS · Accessible Components\nAccountGrid · CodeModal · AddAccount · Import/Export · AppLock"]
        CORE["packages/core\nRFC 6238 TOTP · RFC 4226 HOTP · Base32 · otpauth:// Parser\nVault Crypto (AES-256-GCM / Argon2id) · Brand Catalog · Sync Engine"]
        PLAT["packages/platform\nPlatformAdapter Interfaces · ClockProvider · MockAdapters"]
    end

    UI --> CORE
    UI --> PLAT
    CORE --> PLAT

    subgraph Runtime["Single Vite Web Bundle (apps/client)"]
        BUNDLE["apps/client\nVite Build · Runtime Platform Bootstrap"]
    end

    BUNDLE --> UI

    subgraph Shells["Thin Native / Desktop Shells (~5% of Codebase)"]
        DESKTOP["apps/desktop (Electron)\nMain Process · Typed Preload IPC\nsafeStorage · Native Dialogs · Auto-Updater"]
        MOBILE["apps/mobile (Capacitor)\niOS (WKWebView) · Android (WebView)\nMLKit QR · Keychain/Keystore · Biometrics · Share"]
        EXT["apps/extension (Phase 1.5)\nStandalone Chrome MV3 Side Panel\nchrome.storage.local + Optional Passphrase VEK Wrap"]
        WEB["Web Test Harness\nBrowser + MockPlatformAdapter\nPlaywright E2E & Visual Regression"]
    end

    DESKTOP --> BUNDLE
    MOBILE --> BUNDLE
    EXT --> BUNDLE
    WEB --> BUNDLE

    subgraph Phase2["Phase 2 (Optional / Opt-In)"]
        SYNC["services/sync-server\nZero-Knowledge Encrypted Blob Relay\nDocker · SQLite / PostgreSQL"]
    end

    CORE -. "Opt-In E2EE Deltas Only" .-> SYNC
```

### How ~95% Code Reuse Is Achieved

1. **Zero Platform Imports in `packages/core` and `packages/ui`:** Neither package may import `electron`, `@capacitor/*`, or Node `fs`. ESLint `no-restricted-imports` rules enforce this strictly at build time.
2. **Single Frontend Build Artifact:** `apps/client` compiles `packages/ui` + `packages/core` via Vite into a static `dist/` folder.
   - `apps/desktop` (Electron) loads `apps/client/dist/index.html` inside a sandboxed `BrowserWindow` and injects `ElectronPlatformAdapter` via a typed `preload.ts` bridge.
   - `apps/mobile` (Capacitor) copies `apps/client/dist/` into the iOS and Android shells (`cap sync`) and instantiates `CapacitorPlatformAdapter`.
   - Automated Web E2E tests serve `apps/client` directly with `MockPlatformAdapter`.
3. **Responsive Adaptive UX:** Instead of building separate mobile and desktop component trees, `packages/ui` uses responsive Tailwind breakpoints + `platform.capabilities` flags (e.g., `hasLiveQrScanner`, `isTouchPrimary`, `windowControlsStyle`) to adapt layouts and entry flows seamlessly.

---

## 4. Monorepo Directory Structure

Managed with **pnpm workspaces** and **Turborepo** for fast incremental builds, type-checking, and parallel test execution.

```text
everywhere-auth/
├── docs/
│   ├── PRD.md
│   └── TECHNICAL_SCOPE.md
├── packages/
│   ├── core/                          # 100% pure TypeScript, zero DOM/OS dependencies
│   │   ├── src/
│   │   │   ├── otp/
│   │   │   │   ├── base32.ts          # RFC 4648 Base32 decode/encode & normalization
│   │   │   │   ├── hotp.ts            # RFC 4226 HOTP (Web Crypto HMAC-SHA1/256/512)
│   │   │   │   ├── totp.ts            # RFC 6238 TOTP + time-step & remaining-ms math
│   │   │   │   ├── otpauth-uri.ts     # otpauth:// & otpauth-migration:// parser/serializer
│   │   │   │   └── index.ts
│   │   │   ├── crypto/
│   │   │   │   ├── kdf.ts             # Fixed-param Argon2id (hash-wasm) & Web Crypto HKDF-SHA256
│   │   │   │   ├── aead.ts            # AES-256-GCM encrypt/decrypt with AAD
│   │   │   │   ├── vault-codec.ts     # Local vault.enc binary/JSON envelope codec
│   │   │   │   └── export-codec.ts    # Encrypted export file (.ewa + optional AE-2 ZIP)
│   │   │   ├── vault/
│   │   │   │   ├── schema.ts          # Zod schemas & versioned migrations
│   │   │   │   ├── vault-service.ts   # CRUD, tombstones, soft-delete, search/sort
│   │   │   │   ├── import-merge.ts    # Duplicate detection, Overwrite vs Keep Both (2),(3)
│   │   │   │   └── qr-transfer.ts     # Encrypted multi-frame QR chunk encoder/decoder
│   │   │   ├── brands/
│   │   │   │   ├── catalog.ts         # Popular service metadata (icons, hex colors, aliases)
│   │   │   │   ├── matcher.ts         # Issuer/domain/email fuzzy matcher + contrast helper
│   │   │   │   └── icons/             # Bundled offline SVG paths (zero external fetches)
│   │   │   ├── sync/                  # Phase 2: Zero-knowledge sync protocol
│   │   │   │   ├── key-hierarchy.ts   # Passphrase -> MK -> VaultKey + AuthKey
│   │   │   │   ├── delta-engine.ts    # LWW-Element-Set merge & tombstone GC
│   │   │   │   └── sync-client.ts     # Encrypted HTTP sync client
│   │   │   └── index.ts
│   │   ├── test/
│   │   │   ├── rfc4226.test.ts        # Official RFC 4226 Appendix D vectors
│   │   │   ├── rfc6238.test.ts        # Official RFC 6238 Appendix B vectors
│   │   │   ├── base32.fuzz.test.ts    # fast-check property tests
│   │   │   ├── otpauth-uri.test.ts
│   │   │   ├── crypto-export.test.ts
│   │   │   ├── import-merge.test.ts
│   │   │   └── brand-matcher.test.ts
│   │   └── package.json
│   │
│   ├── platform/                      # Platform abstraction layer (DI contracts + mocks)
│   │   ├── src/
│   │   │   ├── types.ts               # PlatformAdapter, SecureStorage, FileIO, Camera, Clock
│   │   │   ├── clock.ts               # SystemClock & ControllableTestClock
│   │   │   ├── mock-adapter.ts        # Deterministic in-memory adapter for unit/Web E2E
│   │   │   └── index.ts
│   │   └── package.json
│   │
│   └── ui/                            # Shared React UI component library & app screens
│       ├── src/
│       │   ├── context/
│       │   │   ├── PlatformContext.tsx
│       │   │   ├── VaultContext.tsx
│       │   │   └── ClockContext.tsx
│       │   ├── hooks/
│       │   │   ├── useOtpCode.ts      # Drift-free live code + smooth countdown hook
│       │   │   └── useAutoLock.ts     # Inactivity & background lock timer
│       │   ├── components/
│       │   │   ├── AccountGrid.tsx    # Responsive brand-colored card grid
│       │   │   ├── AccountTile.tsx    # Brand SVG + color + displayName + accountId
│       │   │   ├── CodeDetailModal.tsx# Live OTP, countdown progress bar, copy button
│       │   │   ├── CountdownBar.tsx   # Accessible visual progress indicator
│       │   │   ├── AddAccountFlow.tsx # Platform-adaptive QR-first (mobile) / Form (desktop)
│       │   │   ├── QrScannerView.tsx  # Mobile camera overlay + manual fallback button
│       │   │   ├── ManualEntryForm.tsx# Secret input + display name + live code preview
│       │   │   ├── HamburgerMenu.tsx  # Navigation drawer (Export, Import, Delete, Settings)
│       │   │   ├── ExportModal.tsx    # Passphrase prompt + encrypted file download
│       │   │   ├── ImportModal.tsx    # File select + passphrase + retry/cancel
│       │   │   ├── ConflictDialog.tsx # Overwrite vs Keep Both (2)/(3) resolution UI
│       │   │   ├── DeleteFlow.tsx     # Double-confirmation delete workflow
│       │   │   ├── AppLockScreen.tsx  # Optional PIN / Biometric unlock gate
│       │   │   └── ServiceIcon.tsx    # Offline SVG renderer + monogram fallback
│       │   ├── App.tsx
│       │   └── styles/
│       ├── test/                      # React Testing Library component & journey tests
│       └── package.json
│
├── apps/
│   ├── client/                        # Shared Vite React entry point (builds static bundle)
│   │   ├── src/
│   │   │   ├── main.tsx               # Detects Electron / Capacitor / Web & mounts <App />
│   │   │   ├── adapters/
│   │   │   │   ├── electron-adapter.ts
│   │   │   │   └── capacitor-adapter.ts
│   │   │   └── test-bridge.ts         # Stripped in prod; exposes clock/QR hooks for E2E
│   │   ├── index.html                 # Strict CSP meta tag
│   │   ├── vite.config.ts
│   │   └── package.json
│   │
│   ├── desktop/                       # Electron shell (macOS, Windows, Linux)
│   │   ├── src/
│   │   │   ├── main.ts                # BrowserWindow, CSP enforcement, IPC handlers
│   │   │   ├── preload.ts             # contextBridge minimal typed API
│   │   │   ├── secure-storage.ts      # Electron safeStorage (Keychain/DPAPI/libsecret)
│   │   │   ├── vault-fs.ts            # Atomic read/write of userData/vault.enc
│   │   │   └── network-guard.ts       # Blocks outbound requests when sync disabled
│   │   ├── build/                     # Icons, macOS entitlements, NSIS uninstall scripts
│   │   ├── electron-builder.yml       # DMG, NSIS/MSI, AppImage/deb packaging config
│   │   └── package.json
│   │
│   ├── mobile/                        # Capacitor shell (iOS & Android)
│   │   ├── capacitor.config.ts
│   │   ├── ios/                       # Xcode project + Keychain sentinel Swift hook
│   │   ├── android/                   # Gradle project + allowBackup=false + FLAG_SECURE
│   │   └── package.json
│   │
│   └── extension/                     # Phase 1.5: Standalone Chrome MV3 Side Panel Extension
│       ├── manifest.json              # MV3 manifest (storage, alarms, sidePanel, activeTab; zero host_permissions)
│       ├── src/
│       │   ├── sidepanel.tsx          # Mounts shared <App /> in Chrome Side Panel
│       │   ├── background.ts          # MV3 service worker (sidePanel action + auto-lock alarm)
│       │   ├── chrome-adapter.ts      # PlatformAdapter over chrome.storage.local + chrome.storage.session
│       │   └── tab-qr-scanner.ts      # activeTab captureVisibleTab QR scanner + domain matcher
│       └── package.json
│
├── services/                          # Phase 2: Optional self-hostable sync server
│   └── sync-server/
│       ├── src/
│       │   ├── server.ts              # Fastify/Hono REST API
│       │   ├── auth.ts                # AuthKey verifier (zero knowledge of VaultKey)
│       │   ├── storage.ts             # SQLite / Postgres opaque blob store
│       │   └── rate-limit.ts
│       ├── Dockerfile
│       └── package.json
│
├── e2e/                               # Automated UX & E2E verification suites
│   ├── web/                           # Playwright tests (Desktop + Mobile viewports + Axe)
│   ├── electron/                      # Playwright _electron tests against real desktop binary
│   ├── mobile/                        # Maestro YAML flows for iOS Simulator & Android Emulator
│   └── fixtures/                      # Pre-encrypted test vaults, QR images, golden snapshots
│
├── .github/workflows/
│   ├── ci.yml                         # Lint, typecheck, unit, component, Playwright E2E
│   └── release.yml                    # Cross-platform Electron & Mobile artifact builds
├── package.json
├── pnpm-workspace.yaml
├── turbo.json
└── tsconfig.base.json
```

---

## 5. 2FA Algorithm & Protocol Specification

Everywhere Auth implements **TOTP (RFC 6238)** as its primary protocol and **HOTP (RFC 4226)** for legacy hardware/service compatibility, alongside **RFC 4648 Base32** decoding and the **`otpauth://` Key URI** specification.

### 5.1 Base32 Secret Decoding (RFC 4648)

Real-world 2FA issuers frequently format secrets with spaces, hyphens, lowercase letters, or omitted `=` padding. The decoder in `packages/core/src/otp/base32.ts` must:

1. Normalize input: strip ASCII whitespace (`\s`), hyphens (`-`), and convert to uppercase (`toUpperCase()`).
2. Strip trailing `=` padding characters.
3. Validate that the remaining string is non-empty and matches `/^[A-Z2-7]+$/`. Reject invalid characters (e.g., `0`, `1`, `8`, `9`) with a typed `InvalidBase32Error` naming the offending character for clear form feedback.
4. Decode every 5-bit alphabet symbol (`A=0..Z=25`, `2=26..7=31`) into an 8-bit `Uint8Array`, discarding trailing padding bits (< 8 bits remaining).
5. Enforce a minimum key length warning (recommended >= 80 bits / 10 bytes per RFC 4226 §4; hard minimum 1 byte to avoid blocking quirky legacy issuers while warning the user if < 10 bytes).

### 5.2 HOTP Algorithm (RFC 4226)

Given secret key bytes $K$, 64-bit unsigned integer counter $C \in [0, 2^{64}-1]$, hash algorithm $H \in \{\text{SHA-1}, \text{SHA-256}, \text{SHA-512}\}$, and digit count $d \in \{6, 7, 8\}$:

1. **Counter Encoding (Big-Endian 8 Bytes):**
   - Represent $C$ as a JavaScript `bigint` and write into an 8-byte `ArrayBuffer` using `DataView.prototype.setBigUint64(0, BigInt(C), false)`.
   - *Critical:* Never use 32-bit bitwise shifts on the counter; using `BigInt` guarantees correctness past Year 2038 and passes RFC 6238's `t = 20000000000` test vector.
2. **HMAC Computation:**
   - Compute $HS = \text{HMAC-}H(K, C_{\text{be8}})$ using Web Crypto:
     ```ts
     const cryptoKey = await crypto.subtle.importKey(
       'raw',
       keyBytes,
       { name: 'HMAC', hash: { name: algorithm } }, // 'SHA-1' | 'SHA-256' | 'SHA-512'
       false,
       ['sign']
     );
     const hmac = new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, counterBytes));
     ```
   - Digest length is 20 bytes (`SHA-1`), 32 bytes (`SHA-256`), or 64 bytes (`SHA-512`).
3. **Dynamic Truncation (DT):**
   - Let `offset = hmac[hmac.length - 1] & 0x0f` (uses the last byte of the digest regardless of hash length, per RFC 6238 §1.2).
   - Extract 31-bit big-endian unsigned integer (masking MSB to avoid signed-bit ambiguity):
     ```ts
     const binaryCode =
       ((hmac[offset] & 0x7f) << 24) |
       ((hmac[offset + 1] & 0xff) << 16) |
       ((hmac[offset + 2] & 0xff) << 8) |
       (hmac[offset + 3] & 0xff);
     ```
4. **Modulo & Zero-Padding:**
   - Compute `otp = (binaryCode % (10 ** digits)).toString().padStart(digits, '0')`.

### 5.3 TOTP Algorithm (RFC 6238)

TOTP computes HOTP using a time-derived counter $T$:

$$T = \left\lfloor \frac{\lfloor t_{\text{ms}} / 1000 \rfloor - T_0}{X} \right\rfloor$$

- Default parameters: $T_0 = 0$ (Unix epoch), period $X = 30\text{s}$, $H = \text{SHA-1}$, $d = 6$.
- Support configurable $X \in [1, 300]$ (commonly `30` or `60`), $H \in \{\text{SHA-1}, \text{SHA-256}, \text{SHA-512}\}$, and $d \in \{6, 7, 8\}$.
- **Countdown Calculation:**
  - Elapsed milliseconds in current period: `elapsedMs = (tMs - T0 * 1000) % (period * 1000)` (normalized for positive modulo).
  - Remaining milliseconds: `remainingMs = period * 1000 - elapsedMs`.
  - Remaining seconds (for display): `remainingSeconds = Math.ceil(remainingMs / 1000)`.
  - Progress fraction (for progress bar): `progress = remainingMs / (period * 1000)` in `(0, 1]`.

### 5.4 Drift-Safe UI Timer & Code Rollover

Naive `setInterval(fn, 1000)` timers drift over time and can display stale OTPs for up to 999ms past a period boundary.

- **OTP Rollover Scheduling:** Schedule the next OTP recomputation with `setTimeout` targeting the exact next boundary `remainingMs + 5` (5ms buffer past the tick), recomputing from `clock.now()` on every wake and on `visibilitychange` / app-resume events (crucial when a mobile phone wakes from sleep!).
- **Smooth Countdown Bar:** Drive the progress bar width/stroke via `requestAnimationFrame` (or a CSS transition synchronized to `remainingMs` on each period boundary) so animation is 60fps while consuming minimal battery when the code modal is closed.
- **Urgency Indicator:** When `remainingSeconds <= 5`, transition the countdown bar color to a warning state (e.g., amber/red) and optionally preview the next code on hover/tap.

### 5.5 `otpauth://` Key URI Parsing

Compliant with the Google Authenticator Key URI Format:

```text
otpauth://TYPE/LABEL?PARAMETERS
```

| Component | Rules & Handling |
| :--- | :--- |
| **Scheme** | Must be `otpauth:` (case-insensitive). |
| **TYPE** | `totp` (default) or `hotp`. Reject unknown types with clear error. |
| **LABEL** | URL-decoded path segment. May be `issuer:account` (with optional space after `:`) or just `account`. |
| **secret** | Required. Base32-encoded key (validated via §5.1). |
| **issuer** | Optional query param. If both query `issuer` and label prefix exist, prefer query `issuer` (per spec) and extract `account` after `:`. |
| **algorithm** | Optional: `SHA1` (default), `SHA256`, `SHA512` (case-insensitive; normalize `SHA-1` -> `SHA1`). |
| **digits** | Optional: `6` (default), `7`, or `8`. |
| **period** | Optional (TOTP only): positive integer seconds, default `30`. |
| **counter** | Required if `TYPE === 'hotp'`: non-negative integer. |

*Stretch / Phase 1.5:* Support parsing `otpauth-migration://offline?data=<base64-protobuf>` so users migrating away from Google Authenticator can scan its export QR directly.

### 5.6 Official RFC Verification Vectors

All implementations in `packages/core` must pass these exact official vectors in unit tests:

**RFC 4226 Appendix D (HOTP, SHA-1, 6 digits, secret = ASCII `"12345678901234567890"`):**

| Counter | 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Expected OTP** | `755224` | `287082` | `359152` | `969429` | `338314` | `254676` | `287922` | `162583` | `399871` | `520489` |

**RFC 6238 Appendix B (TOTP, $X = 30$, $T_0 = 0$, 8 digits):**
- SHA-1 key (20 B): `"12345678901234567890"`
- SHA-256 key (32 B): `"12345678901234567890123456789012"`
- SHA-512 key (64 B): `"1234567890123456789012345678901234567890123456789012345678901234"`

| Unix Time (s) | Step $T$ | SHA-1 (8d) | SHA-256 (8d) | SHA-512 (8d) |
| ---: | ---: | :---: | :---: | :---: |
| `59` | `1` | `94287082` | `46119246` | `90693936` |
| `1111111109` | `37037036` | `07081804` | `68084774` | `25091201` |
| `1111111111` | `37037037` | `14050471` | `67062674` | `99943326` |
| `1234567890` | `41152263` | `89005924` | `91819424` | `93441116` |
| `2000000000` | `66666666` | `69279037` | `90698825` | `38618901` |
| `20000000000` | `666666666` | `65353130` | `77737706` | `47863826` |

---

## 6. Data Model, Local Vault & Security Design

### 6.1 Domain Schema (`packages/core/src/vault/schema.ts`)

```ts
export type OtpType = 'totp' | 'hotp';
export type HashAlgorithm = 'SHA-1' | 'SHA-256' | 'SHA-512';

export interface AccountRecord {
  /** Immutable UUIDv4 generated on creation; used for Phase 2 sync correlation */
  id: string;
  /** User-editable display title (e.g., "GitHub Work", "Gmail (2)") */
  displayName: string;
  /** Service / issuer name (e.g., "GitHub", "Google") used for brand icon matching */
  issuer: string;
  /** Account identifier (e.g., "alice@example.com", "@alice") */
  accountId: string;
  /** Normalized RFC 4648 Base32 secret (unpadded uppercase) */
  secret: string;
  type: OtpType;
  algorithm: HashAlgorithm;
  digits: 6 | 7 | 8;
  period: number;              // Default 30 (TOTP)
  counter?: number;            // Required for HOTP
  /** Optional user override for matched brand slug or tile color */
  brandSlug?: string;
  customColor?: string;
  /** Timestamps & Phase 2 sync metadata */
  createdAt: string;           // ISO-8601 UTC
  updatedAt: string;           // ISO-8601 UTC
  deletedAt: string | null;    // Non-null marks a tombstone for Phase 2 sync
  revision: number;            // Monotonic per-record counter
}

export interface VaultPayloadV1 {
  schemaVersion: 1;
  vaultId: string;             // Random UUIDv4
  accounts: AccountRecord[];
}
```

### 6.2 At-Rest Local Vault Encryption Architecture

```mermaid
flowchart LR
    OS["OS Secure Storage\nmacOS Keychain · Windows DPAPI\nLinux libsecret · iOS Keychain\nAndroid Keystore"]
    VEK["256-bit Vault Encryption Key (VEK)\nGenerated via CSPRNG on first run"]
    ENC["AES-256-GCM\nFresh 96-bit random IV per write\nAAD = magic || version || vaultId"]
    DISK["Encrypted Vault File\nvault.enc (Atomic temp-file + rename)"]

    OS -- "Protects & Unwraps" --> VEK
    VEK --> ENC
    ENC -- "Ciphertext + Auth Tag" --> DISK
```

1. **Key Generation:** On first launch, generate a 256-bit random `Vault Encryption Key (VEK)` via `crypto.getRandomValues(new Uint8Array(32))`.
2. **OS Secure Key Storage:** Store the VEK exclusively in the platform's secure enclave/credential store via `SecureStorageAdapter`.
3. **Vault Envelope (`vault.enc`):**
   - Plaintext `VaultPayloadV1` JSON is encrypted with **AES-256-GCM** using a fresh 96-bit random IV on every write and Associated Authenticated Data (AAD) binding the file header (`formatVersion`, `vaultId`).
   - Atomic writes: Write to `vault.enc.tmp`, `fsync`, then atomically rename over `vault.enc` so a crash or power loss mid-write can never corrupt the user's 2FA vault.
4. **Optional App Lock (Biometric / PIN):**
   - Users can enable App Lock in Settings (off or on-prompt during onboarding).
   - **Biometric Mode:** Gate VEK retrieval / UI unlock behind Face ID, Touch ID, Android BiometricPrompt, or Windows Hello (where available), falling back to a local App PIN.
   - **PIN Mode:** Store an Argon2id hash of the PIN (never plaintext), enforce exponential backoff on wrong attempts, and auto-lock after configurable inactivity timeout (default: 2 minutes or on backgrounding).
   - **Memory Hygiene:** When locked, clear decrypted `AccountRecord[]` from React state/context so secrets are not retained in UI memory while locked.

---

## 7. Export, Import & Conflict Resolution Specification

### 7.1 Export File Format Security Analysis

The PRD notes: *"The file format can be something standard (like a zip of a json) which supports encryption. This is preferable to rolling your own encryption scheme unless we determine that's more secure."*

Let's evaluate the standard options:

| Option | KDF | Cipher & Integrity | Metadata Privacy | Security Assessment |
| :--- | :--- | :--- | :--- | :--- |
| **Classic ZipCrypto (`.zip`)** | None (legacy stream cipher) | Weak, no AEAD | Filenames unencrypted | **Unacceptable** — trivially broken in seconds via known-plaintext attacks. |
| **WinZip AES-256 (`.zip` AE-2)** | PBKDF2-HMAC-SHA1 (**1,000 iterations**) | AES-256-CTR + HMAC-SHA1 | Filenames & timestamps unencrypted | **Weak KDF** — 1,000 iterations of SHA-1 is ~1,000x below modern OWASP minimums and fast to brute-force on GPUs if a user picks a moderate passphrase. |
| **Authenticated JSON Envelope (`.ewa` — Recommended Primary)** | **Argon2id** (RFC 9106: `m=64 MiB`, `t=3`, `p=1`, 16-byte random salt) | **AES-256-GCM** (NIST SP 800-38D, 12-byte random IV, AAD over header) | **100% encrypted** (zero metadata leakage) | **Strongest & Still Standard** — composes strictly standardized, audited NIST/IETF primitives via `hash-wasm` + Web Crypto (no custom cryptography). Open, documented JSON envelope anyone can inspect/decrypt with a 20-line script. |

**Recommendation:**
- Use an open, documented, versioned **`.ewa` (Everywhere Auth Vault Export)** UTF-8 JSON envelope using **Argon2id + AES-256-GCM** as the default export format.
- Inside the encrypted payload, store a standard UTF-8 JSON document (`VaultExportPayloadV1`) containing only active (non-deleted) accounts (plus standard `otpauth://` URIs for maximum interoperability).
- *Note:* If a user ever needs OS-native archive interoperability, an explicit "Export as AES-256 Encrypted ZIP (Legacy Compatibility)" option can be offered behind an advanced toggle with a clear passphrase-strength warning; `.ewa` remains the primary default.

#### `.ewa` Export Envelope Schema

```json
{
  "format": "everywhere-auth-export",
  "version": 1,
  "kdf": {
    "name": "argon2id",
    "memoryKiB": 65536,
    "iterations": 3,
    "parallelism": 1,
    "salt": "<base64-16-bytes>"
  },
  "cipher": {
    "name": "AES-256-GCM",
    "iv": "<base64-12-bytes>"
  },
  "ciphertext": "<base64-ciphertext-plus-16-byte-gcm-tag>"
}
```

- **Header Authentication (AAD):** Serialize `{ format, version, kdf, cipher }` canonically as the GCM Additional Authenticated Data so an attacker cannot downgrade KDF parameters or tamper with metadata without causing GCM tag verification failure.
- **Wrong Passphrase Handling:** GCM authentication failure throws a typed `InvalidPassphraseOrCorruptFileError`. The UI clearly informs the user ("Incorrect passphrase or corrupted file") and lets them retry or cancel without mutating any existing vault state.
- **Passphrase UX:** Require minimum 8 characters (display zxcvbn-style strength meter) and a confirmation field during Export.

### 7.2 Import & Conflict Resolution Specification

Import is strictly **non-destructive** by default.

1. **Duplicate Detection Rule:**
   An imported account `imp` conflicts with an existing active account `ex` if ANY of the following match:
   - **Exact Secret Match:** Normalized `imp.secret === ex.secret` AND `imp.type === ex.type` AND `imp.digits === ex.digits` AND `imp.period === ex.period` (same underlying 2FA credential), **OR**
   - **Identity Match:** Case-insensitive normalized `(imp.issuer, imp.accountId)` matches `(ex.issuer, ex.accountId)` (or `imp.id === ex.id`).
2. **No Conflict:** Automatically queued for insertion as a new account (assigning a fresh UUID if needed while preserving `displayName`, `issuer`, `accountId`, and OTP params).
3. **Conflict Detected:** Present the **Conflict Resolution Dialog** listing conflicting items (one-by-one or in a clear review list with per-item toggles + "Apply to all conflicts" shortcut):
   - **Overwrite:** Replaces the existing account's fields with the imported account (preserving `ex.id` and bumping `revision` / `updatedAt`).
   - **Keep Both:** Keeps the existing account untouched and adds the imported account with a fresh UUID and an automatically suffixed `displayName`:
     - Strip any existing trailing ` (\d+)` only when computing the base name? No — check existing display names case-insensitively:
     - Given `base = imp.displayName`:
       - Try `${base} (2)`, `${base} (3)`, `${base} (4)`, ... until a display name is found that does not collide with any existing or already-staged account display name.
       - Example: Importing `"GitHub"` when `"GitHub"` exists -> `"GitHub (2)"`. Importing `"GitHub"` again -> `"GitHub (3)"`.
   - **Skip (optional secondary action):** Leaves existing account intact and skips importing this duplicate.
4. **Atomic Commit:** No accounts are written to the vault until the user confirms the import summary. Canceling at any step leaves the vault untouched.

### 7.3 Phase 1 Offline Bulk Transfer via Encrypted QR

To make setting up a new device effortless without moving files manually:
- **Sender:** Generates a random ephemeral 12-character transfer code (or user-entered passphrase), encrypts the export payload, splits the ciphertext into indexed chunks (`EWA1|<sessionId>|<index>/<total>|<base64url-chunk>`), and plays them as an animated QR loop (~3–4 frames/sec).
- **Receiver (Mobile camera or Desktop webcam):** Scans frames in any order, shows progress (`4 / 7 chunks scanned`), prompts for the transfer code, decrypts, and runs the exact same Import Conflict Resolution flow (§7.2).

---

## 8. User Journeys & UX Engineering Details

### 8.1 Adding a New Account

- **Mobile (`platform.capabilities.hasLiveQrScanner === true`):**
  1. Tapping `+ Add Account` opens the live QR scanner (`QrScannerView`) immediately (requesting camera permission gracefully; if denied, immediately offers manual form + Settings link).
  2. Scanning a valid `otpauth://` QR transitions to the **Review & Preview** step with `issuer`, `accountId`, `secret`, and default `displayName` pre-populated.
  3. A persistent **"Enter key manually"** button below the viewfinder switches straight to `ManualEntryForm`.
- **Desktop (`platform.capabilities.hasLiveQrScanner === false`):**
  1. Clicking `+ Add Account` drops the user directly into `ManualEntryForm` (matching PRD Journey 1 step 2).
  2. Power-user affordances (non-intrusive): pasting a full `otpauth://` URI into the Secret field auto-parses all fields; an optional secondary button lets desktop users upload/drop a QR code screenshot if they prefer.
- **Live Preview & Confirmation (Both Platforms):**
  - Editable fields: **Display Name** (required), **Service / Issuer** (auto-matches brand icon & tile color live as user types), **Account ID** (e.g., email/username), **Secret Key** (Base32), plus collapsible **Advanced Settings** (TOTP/HOTP, SHA-1/256/512, 6/7/8 digits, period).
  - As soon as a valid Base32 secret is present, a **Live Code Preview Card** displays the currently generated OTP (grouped for readability, e.g., `482 910`) alongside the real-time visual countdown bar so the user can visually verify it matches the service before clicking **Add**.
  - Clicking **Add** persists to the encrypted vault and returns to the Account Grid with the new tile highlighted.

### 8.2 Listing Accounts & Viewing Codes

- **Grid Layout (`AccountGrid`):**
  - Responsive CSS Grid: 2 columns on compact mobile, 3–4 columns on tablets/desktop, scaling smoothly.
  - Top bar: Hamburger menu button, App title / Search filter input (appears/usable as account count grows), and `+ Add` button.
  - Empty state: Friendly onboarding CTA to Add first account or Import backup.
- **Brand Recognition & Tile Styling (`packages/core/src/brands/`):**
  - Ships an **offline curated catalog** of 60+ popular services (Gmail/Google, Outlook/Microsoft, GitHub, Instagram, Facebook/Meta, AWS, Cloudflare, Discord, Slack, Reddit, X/Twitter, Apple, Amazon, Stripe, Dropbox, LinkedIn, Twitch, Steam, Bitwarden, 1Password, DigitalOcean, GitLab, Okta, Auth0, Coinbase, Kraken, PayPal, etc.).
  - Matching strategy (in priority order):
    1. Exact normalized match on `issuer` (e.g., `"github"`, `"gmail"`, `"google"`, `"outlook"`).
    2. Domain match on `accountId` (e.g., `@gmail.com` -> Google/Gmail, `@outlook.com`/`@hotmail.com` -> Outlook).
    3. Keyword substring match on `displayName` / `issuer`.
    4. **Fallback:** Clean deterministic HSL color hashed from `issuer || displayName` + crisp 1–2 letter monogram icon.
  - **Accessibility:** Every brand color entry includes a pre-verified foreground contrast token (`#FFFFFF` or `#111827`) meeting **WCAG AA (>= 4.5:1)** contrast ratio.
  - **Tile Layout:** Brand-colored tile containing the centered crisp SVG service icon, with **Display Name** (primary bold) and **Account ID** (secondary truncated with ellipsis) cleanly rendered below the logo.
- **Viewing & Copying a Code (`CodeDetailModal`):**
  - Clicking/tapping any account tile opens the focused Code View showing:
    - Brand header (icon, display name, account ID).
    - Large monospace OTP (`123 456`) with click-to-copy + "Copied!" toast (auto-clears clipboard after 30s where supported).
    - Visual countdown progress bar + numeric remaining seconds (e.g., `18s`).
    - For HOTP accounts: "Generate Next Code" button that increments `counter` and saves atomically.

### 8.3 Export, Import & Delete via Hamburger Menu

- **Hamburger Menu (`HamburgerMenu`):**
  - **Export Credentials** -> Launches `ExportModal` (passphrase entry + confirmation -> generate `.ewa` -> download/share button).
  - **Import Accounts** -> Launches `ImportModal` (file picker -> passphrase prompt -> error/retry/cancel -> conflict resolution -> merge summary).
  - **Delete Accounts** -> Enters account selection / delete workflow (`DeleteFlow`) (also reachable from an account's `⋮` menu).
  - **Sync & Backup** -> Phase 1: Bulk QR Transfer; Phase 2: Zero-Knowledge Sync settings.
  - **Security Settings** -> Toggle Biometric/PIN App Lock, Auto-lock timeout, Clipboard auto-clear, and "Wipe All Local Data".
- **Double-Confirmation Delete (`DeleteFlow`):**
  - **Step 1:** Select account(s) to delete -> Dialog 1 asks *"Delete `<Display Name>` (`<Account ID>`)?"* with Cancel / Continue.
  - **Step 2:** Dialog 2 displays a clear high-visibility warning (*"Deleting this account permanently removes its 2FA secret from this device. Make sure you have disabled 2FA on this service or have a backup."*) and requires an explicit second confirmation action (e.g., checking *"I understand I could lose access to this account"* or clicking a distinct destructive **"Permanently Delete"** button after explicit confirmation).

---

## 9. Zero-Knowledge Multi-Device Sync (Phase 2)

Phase 2 adds opt-in automatic synchronization across all a user's devices while guaranteeing the server has **zero visibility** into account names, issuers, user IDs, or 2FA secret keys.

### 9.1 Threat Model & Guarantees

- **Assumed Adversary:** Full read/write compromise of the sync server database, logs, and TLS-terminated memory.
- **What the Server Sees:** Only an opaque random `vaultId` (UUIDv4), an authentication verifier derived from `AuthKey`, opaque `recordId` UUIDs, monotonic server sequence numbers, and AES-256-GCM ciphertexts (padded to fixed block buckets, e.g., 512 bytes, to prevent record-size fingerprinting).
- **What the Server NEVER Sees:** Email addresses, usernames, account names, service/issuer types, TOTP secrets, whether a record is active or deleted (tombstone flag lives inside the ciphertext), or the user's sync passphrase.

### 9.2 Zero-Knowledge Key Hierarchy

```mermaid
flowchart TD
    PASS["User Sync Passphrase\n(Never leaves device)"]
    SALT["Random 128-bit syncSalt\n(Generated on first device, shared via Sync Key/QR)"]
    ARGON["Argon2id\nm=64MiB, t=3, p=1"]
    MK["256-bit Master Key (MK)"]

    HKDF1["HKDF-SHA256\ninfo='everywhere-auth-vault-key-v1'"]
    HKDF2["HKDF-SHA256\ninfo='everywhere-auth-auth-key-v1'"]

    VK["VaultKey (256-bit)\nEncrypts/Decrypts records locally\nNEVER sent to server"]
    AK["AuthKey (256-bit)\nAuthenticates to sync server\nServer stores SHA-256(AuthKey)"]

    PASS --> ARGON
    SALT --> ARGON
    ARGON --> MK
    MK --> HKDF1 --> VK
    MK --> HKDF2 --> AK
```

- **Key Separation Property:** Even if an attacker steals `SHA-256(AuthKey)` or intercepts `AuthKey` from the sync server, one-way HKDF domain separation makes it cryptographically infeasible to derive `MK` or `VaultKey`.
- **Pairing a New Device:** Existing device displays a **Sync Pairing QR / Recovery String** containing `{ serverUrl, vaultId, syncSalt }` (NOT the passphrase). New device scans it, user enters their Sync Passphrase, derives `MK -> (VaultKey, AuthKey)`, pulls all encrypted records, and decrypts locally.

### 9.3 Sync Protocol & Conflict Resolution

- **Data Unit:** Each `AccountRecord` (active or tombstoned with `deletedAt !== null`) is encrypted individually with `VaultKey` using AES-256-GCM + AAD (`vaultId || recordId || clientRevision`), padded to a multiple of 256 bytes before encryption.
- **Minimal Self-Hostable REST API (`services/sync-server`):**
  - `POST /v1/vaults` — Register a new opaque `vaultId` + `authVerifier` (server stores `scrypt`/`SHA-256` hash of `AuthKey`).
  - `POST /v1/vaults/:vaultId/sync` — Authenticated via `Authorization: Bearer <AuthKey>` (or HMAC-SHA256 request signature with timestamp nonce).
    - **Request:** `{ lastKnownSeq: number, push: EncryptedRecordDelta[] }`
    - **Response:** `{ currentSeq: number, pull: EncryptedRecordDelta[] }`
  - Optimistic concurrency: If a pushed `recordId` has a newer `serverSeq` than `baseSeq`, the server rejects that delta with `409` and returns the latest encrypted blob so the client decrypts, merges locally, re-encrypts, and retries.
- **Client-Side Merge Rules:**
  - Same `recordId`: Higher `(revision, updatedAt)` wins (Last-Write-Wins). Deletion sets `deletedAt` and increments `revision` so deletes propagate reliably across all devices rather than resurrecting deleted accounts.
  - Different `recordId` with identical secret: Auto-deduplicated or flagged via standard conflict logic.
- **Self-Hosting:** Shipped as a single lightweight Docker image (`node:22-alpine` + SQLite volume or optional Postgres) so privacy-conscious users can host their own sync relay in 1 minute.

---

## 10. Platform-Specific Adapters & OS Hardening

### 10.1 Platform Adapter Contract (`packages/platform/src/types.ts`)

```ts
export interface PlatformCapabilities {
  platform: 'ios' | 'android' | 'macos' | 'windows' | 'linux' | 'web';
  hasLiveQrScanner: boolean;
  hasBiometrics: boolean;
  supportsClipboardAutoClear: boolean;
}

export interface SecureStorageAdapter {
  getSecret(key: string): Promise<string | null>;
  setSecret(key: string, value: string): Promise<void>;
  deleteSecret(key: string): Promise<void>;
  clearAll(): Promise<void>;
}

export interface VaultStorageAdapter {
  readEncryptedVault(): Promise<Uint8Array | null>;
  writeEncryptedVault(data: Uint8Array): Promise<void>;
  deleteVault(): Promise<void>;
}

export interface FileIOAdapter {
  saveFile(filename: string, data: Uint8Array, mimeType: string): Promise<boolean>;
  pickFile(extensions: string[]): Promise<{ name: string; data: Uint8Array } | null>;
}

export interface CameraScannerAdapter {
  checkPermission(): Promise<'granted' | 'denied' | 'prompt'>;
  scanQrCode(): Promise<string | null>; // Resolves raw QR string or null on cancel
}

export interface ClipboardAdapter {
  copySensitive(text: string, autoClearMs?: number): Promise<void>;
}

export interface BiometricAuthAdapter {
  isAvailable(): Promise<boolean>;
  authenticate(reason: string): Promise<boolean>;
}

export interface PlatformAdapter {
  capabilities: PlatformCapabilities;
  secureStorage: SecureStorageAdapter;
  vaultStorage: VaultStorageAdapter;
  fileIO: FileIOAdapter;
  camera: CameraScannerAdapter;
  clipboard: ClipboardAdapter;
  biometrics: BiometricAuthAdapter;
  clock: ClockProvider;
}
```

### 10.2 Desktop Hardening (Electron — macOS, Windows, Linux)

| Area | Implementation Detail |
| :--- | :--- |
| **Process Isolation** | `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`. |
| **Preload Bridge** | Minimal `contextBridge.exposeInMainWorld('everywhereAuth', ...)` with strict Zod validation on every IPC channel in `main.ts`. |
| **Network Isolation (NFR 1)** | Strict CSP (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'`). Additionally install `session.defaultSession.webRequest.onBeforeRequest` blocking all external URLs unless Phase 2 sync is explicitly enabled (in which case only the user-configured sync server origin is allowlisted). |
| **Secure Storage** | Electron `safeStorage.encryptString()` / `decryptString()` (uses macOS Keychain, Windows DPAPI, Linux `libsecret`/gnome-keyring/kwallet) to wrap the 256-bit VEK stored in `userData/vek.bin`. Graceful warning on headless Linux if no keyring daemon is available. |
| **Uninstall Secret Cleanup (NFR 2)** | - **Windows (NSIS):** Custom `uninstaller.nsh` hook removes `%APPDATA%\Everywhere Auth` (including `vault.enc` and `vek.bin`).<br>- **Linux (`.deb`/`.rpm`):** `postrm` purge script removes config/data dirs.<br>- **macOS:** Because macOS does not execute uninstall hooks when dragging `.app` to Trash, provide a prominent **"Wipe Data & Prepare to Uninstall"** action in Settings that deletes `vault.enc`, `vek.bin`, and Keychain entries immediately, plus document the cleanup path in README. |
| **Clipboard Hygiene** | Schedule main-process timer to clear clipboard after 30s only if clipboard still matches the copied OTP. |

### 10.3 Mobile Hardening (Capacitor — iOS & Android)

| Area | Implementation Detail |
| :--- | :--- |
| **QR Scanning** | `@capacitor-mlkit/barcode-scanning` (100% on-device Google MLKit / Apple Vision — zero cloud calls). |
| **Secure Storage & Biometrics** | `@aparajita/capacitor-secure-storage` (or `@capgo/capacitor-native-biometric` + Keychain/Keystore) with `kSecAttrAccessibleWhenUnlockedThisDeviceOnly` on iOS and Hardware-backed Android Keystore (`EncryptedSharedPreferences` / AES-GCM). |
| **Uninstall Secret Cleanup (NFR 2)** | - **iOS Keychain Persistence Mitigation:** iOS retains Keychain items across app uninstall/reinstall by default. On first launch, check a non-backed-up `UserDefaults` key (`ewa_install_sentinel`). If missing (fresh install or reinstall), immediately purge all Keychain items under our service identifier before generating a new VEK. Also mark `vault.enc` with `NSURLIsExcludedFromBackupKey = true` so iCloud Backup never copies vault files.<br>- **Android Backup Mitigation:** Set `android:allowBackup="false"`, `android:fullBackupContent="false"`, and `android:dataExtractionRules` disabling cloud backup & device-to-device transfer in `AndroidManifest.xml`. Android automatically wipes app sandbox files and Keystore keys on uninstall. |
| **Privacy Screen** | `@capacitor-community/privacy-screen` sets `FLAG_SECURE` on Android (blocks screenshots & task-switcher previews) and blurs the window snapshot on iOS when backgrounded. |
| **File Export / Import** | Export via `@capacitor/filesystem` (temp cache dir) + `@capacitor/share` (native iOS Share Sheet / Android Save/Share), deleting the temp file immediately after sharing. Import via `@capawesome/capacitor-file-picker`. |
| **Clipboard Hygiene** | Android 13+: mark copied OTP with `ClipDescription.EXTRA_IS_SENSITIVE` so it never appears in keyboard/clipboard overlays. |

### 10.4 Browser Extension — Chrome MV3 (Phase 1.5: Standalone Side Panel Extension)

`apps/extension` is a **fully standalone Chrome Manifest V3 Side Panel extension** with zero dependency on the Electron desktop app and full functional parity with Desktop/Mobile (Add/Edit/Delete, `.ewa` Export/Import, Bulk QR Migration, Search, 76+ Brand Icons, Light/Dark theme, and future Phase 2 Sync compatibility).

| Area | Implementation Detail |
| :--- | :--- |
| **UI Surface (`sidePanel`)** | Uses Chrome's native **Side Panel API** (`chrome.sidePanel`) as the primary surface so the extension stays open across tab switches, login flows, and native OS file pickers (avoiding the popup focus-loss bug during `.ewa` imports). Fits our responsive 360–420px layout naturally. |
| **At-Rest Security & Optional Passphrase VEK Wrapping** | Chrome MV3 does not expose OS Keychain / DPAPI / `libsecret` to extensions. To avoid forcing users to remember a passphrase (and risking lockout), the extension works out-of-the-box with an auto-generated 256-bit VEK + AES-256-GCM `vault.enc` stored in `chrome.storage.local` (isolated from websites and other extensions, never synced to Google, protected by OS full-disk encryption). A subtle, dismissible notice and Security Settings encourage enabling **Optional Passphrase Protection**: when enabled, Argon2id (`m=64 MiB, t=3, p=1`) derives a KEK that AES-256-GCM wraps the 256-bit VEK (`ewa_wrapped_vek_v1`), deletes the raw VEK from `chrome.storage.local`, and stores the unlocked VEK strictly in RAM-only **`chrome.storage.session`** (automatically cleared on browser exit or inactivity auto-lock via `chrome.alarms` in the background service worker). |
| **Minimal Permissions & `activeTab`** | MV3 permissions restricted strictly to `storage`, `alarms`, `sidePanel`, and `activeTab`. **Zero** `host_permissions`, **zero** `<all_urls>`, and **zero** persistent content scripts. `activeTab` is invoked solely on explicit user gesture to (1) scan a QR code directly off the active browser tab (`chrome.tabs.captureVisibleTab` + on-device QR decoder) and (2) float accounts matching the active tab's domain to the top of the grid. |
| **Offline-First & CSP (NFR 1)** | Strict MV3 `extension_pages` CSP (`default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; object-src 'none';`). Zero external requests or telemetry. |
| **Uninstall Cleanup (NFR 2)** | `chrome.storage.sync` is never used. Uninstalling the extension automatically purges `chrome.storage.local` and `chrome.storage.session` with zero residual state. |

---

## 11. Phased Implementation Plan

### Milestone M0: Monorepo Scaffold, Tooling & CI Foundation
- **Deliverables:**
  - Initialize pnpm + Turborepo monorepo (`packages/core`, `packages/platform`, `packages/ui`, `apps/client`, `apps/desktop`, `apps/mobile`).
  - Configure TypeScript strict mode, ESLint (with architectural boundary rules blocking platform imports in `core`/`ui`), Prettier, Vitest, and Playwright.
  - Stand up GitHub Actions CI running lint, typecheck, and tests on every PR.
- **Exit Criteria:** `pnpm test`, `pnpm typecheck`, and `pnpm build` succeed cleanly in CI across macOS, Linux, and Windows runners.

### Milestone M1: Core 2FA Engine, Crypto Vault & Brand Catalog (`packages/core`)
- **Deliverables:**
  - RFC 4648 Base32 codec, RFC 4226 HOTP, RFC 6238 TOTP (SHA-1/256/512, 6/7/8 digits, 64-bit timestamps).
  - `otpauth://` URI parser & serializer.
  - AES-256-GCM vault codec & Argon2id `.ewa` encrypted export/import codec.
  - Vault CRUD service, duplicate conflict engine (`Overwrite` vs `Keep Both` with `(2)`, `(3)` suffixing), and tombstone data model.
  - Offline brand catalog (60+ popular services with SVGs, brand hex colors, and WCAG-verified foreground colors).
- **Exit Criteria:** 100% pass on RFC 4226/6238 vectors, >= 95% line/branch coverage on `packages/core`, and property-based fuzz tests passing.

### Milestone M2: Shared React UI & Web Test Harness (`packages/ui` + `apps/client`)
- **Deliverables:**
  - Responsive Account Grid with brand-colored tiles, service logos, display name, and account ID.
  - Code Detail Modal with smooth drift-free countdown bar & copy-to-clipboard.
  - Platform-adaptive Add Account flow (QR-first UI on mobile mode with manual fallback; direct-to-form on desktop mode) with live code + countdown preview.
  - Hamburger Menu with Export, Import (with error/retry/cancel + Conflict Resolution dialog), and double-confirmation Delete workflow.
  - Optional App Lock screen (PIN + Biometric UI) & Settings screen.
  - Deterministic Web Test Harness (`MockPlatformAdapter` + `ControllableTestClock` + `TestBridge`).
- **Exit Criteria:** Full Playwright Web E2E suite passing on both desktop and mobile viewports, zero Axe accessibility violations, and baseline visual regression snapshots committed.

### Milestone M3: Desktop App (`apps/desktop` — Electron)
- **Deliverables:**
  - Hardened Electron main process & typed preload IPC bridge.
  - `safeStorage`-backed VEK management & atomic `vault.enc` persistence.
  - Native Save/Open file dialogs for encrypted export/import.
  - Network guard enforcing zero outbound traffic in standalone mode.
  - Electron Builder packaging for macOS (`.dmg`), Windows (NSIS `.exe` with cleanup uninstaller), and Linux (`.AppImage` / `.deb`).
- **Exit Criteria:** Playwright `_electron` E2E suite passes against the packaged desktop app (verifying persistence across restarts, encrypted disk contents, 0 network requests, and all 5 user journeys).

### Milestone M4: Mobile App (`apps/mobile` — Capacitor iOS & Android)
- **Deliverables:**
  - Capacitor project setup for iOS and Android wrapping `apps/client/dist`.
  - Native plugin integration: MLKit live QR scanner, Keychain/Keystore secure storage, BiometricPrompt/FaceID, Share Sheet / File Picker, Privacy Screen.
  - NFR 2 hardening: iOS `install_sentinel` Keychain purge + `NSURLIsExcludedFromBackupKey`; Android `allowBackup="false"` & `dataExtractionRules`.
- **Exit Criteria:** Maestro automated UX flows pass on iOS Simulator and Android Emulator; manual smoke verification of camera QR scanning, Face ID/fingerprint unlock, and clean uninstall wipe on physical devices.

### Milestone M5: Bulk Migration Polish & Security Audit Readiness
- **Deliverables:**
  - Offline encrypted multi-frame QR transfer (bulk migrate phone <-> desktop without moving files).
  - `otpauth-migration://` (Google Authenticator) bulk import parser.
  - Comprehensive security test suite (disk-grep checks, tamper tests, brute-force KDF timing benchmarks, CSP/network checks).
- **Exit Criteria:** Release Candidate v1.0 passes full automated matrix across all 5 OS platforms.

### Milestone M5.5 (Phase 1.5): Standalone Chrome Extension (`apps/extension` — MV3 Side Panel)
- **Deliverables:**
  - `apps/extension` standalone Chrome MV3 Side Panel shell reusing `packages/core` and `packages/ui` with full Desktop/Mobile feature parity (Add/Edit/Delete, `.ewa` Export/Import, Bulk QR Migration, Search, 76+ Brand Icons, Light/Dark).
  - `ChromeExtensionAdapter` over `chrome.storage.local` + RAM-only `chrome.storage.session` and a minimal MV3 background service worker (`sidePanel` action + `chrome.alarms` auto-lock).
  - Optional Passphrase VEK Wrapping (works out-of-the-box with zero passphrase; enabling optional passphrase protection Argon2id/AES-256-GCM wraps the VEK, removes the raw VEK from `chrome.storage.local`, and warns users clearly about security & recovery).
  - `activeTab` integration: 1-click QR scan directly off the active browser tab (`captureVisibleTab` + offline decoder) and domain-matched top sorting in the Account Grid.
  - Strict MV3 CSP (`connect-src 'none'`), zero `host_permissions`, and automated Playwright unpacked MV3 extension E2E suite.
- **Exit Criteria:** Playwright extension E2E passes against the built unpacked MV3 extension verifying full CRUD & `.ewa` export/import, zero outbound network requests, optional passphrase VEK wrapping (zero raw VEK / plaintext in `chrome.storage.local`), session unlock + auto-lock, `activeTab` tab QR capture & domain sorting, and clean uninstall wipe.

### Milestone M6 (Phase 2): Zero-Knowledge Multi-Device Sync
- **Deliverables:**
  - Sync key hierarchy (`Argon2id` -> `HKDF` -> `VaultKey` + `AuthKey`).
  - Per-record encrypted delta engine with LWW conflict resolution & tombstone propagation.
  - Self-hostable `services/sync-server` (REST API + SQLite/Postgres + Dockerfile).
  - Sync Pairing UI (QR + Sync Passphrase) and background sync status indicator.
- **Exit Criteria:** Multi-client automated sync E2E test (Desktop + Mobile mock syncing add/edit/delete through live sync server) passes while inspecting the server database confirms zero plaintext metadata or secrets exist.

---

## 12. Automated Testing, Verification & Test Harnesses

### 12.1 Testing Pyramid

```mermaid
flowchart TB
    L4["Layer 4: Real-Runtime E2E\nElectron (_electron Playwright) · Mobile (Maestro / Appium)\nNative IPC · Real Encrypted Disk · Uninstall Hygiene"]
    L3["Layer 3: Cross-Viewport Web UX E2E\nPlaywright (Desktop + Mobile Emulation)\nAll 5 PRD Journeys · Visual Regression · Axe A11y"]
    L2["Layer 2: Component & Integration Tests\nVitest + React Testing Library + MockPlatformAdapter\nUI States · Timers · Form Validation · Modals"]
    L1["Layer 1: Unit, RFC Vector & Property Tests\nVitest + fast-check (packages/core)\nRFC 4226/6238 · Crypto AEAD/KDF · Conflict Merge · Brand Matcher"]

    L4 --- L3 --- L2 --- L1
```

### 12.2 Deterministic Test Harness Architecture

2FA apps are notoriously flaky to test because OTPs rotate every 30 seconds and rely on hardware cameras and OS keychains. We eliminate flakiness via three injected test harnesses:

1. **`ControllableTestClock` (`ClockProvider`):**
   - Production uses `SystemClock` (`Date.now()`).
   - Unit, component, and E2E builds accept an injectable clock (`setTime(epochMs)`, `advanceBy(ms)`).
   - **Example E2E verification:** Freeze clock at `t = 59_000` (RFC 6238 vector) -> add secret `"12345678901234567890"` -> assert UI displays `9428 7082` and countdown shows `1s` -> call `testBridge.advanceTime(1000)` -> assert code flips immediately to `t = 60_000` code and countdown resets to `30s`.
2. **`MockPlatformAdapter` + `TestBridge` (Tree-Shaken Out of Production):**
   - Exposed on `window.__EWA_TEST_BRIDGE__` only when `VITE_ENABLE_TEST_BRIDGE=true` (strictly dead-code-eliminated in production builds via Vite `define`).
   - Capabilities:
     - `setClock(epochMs)` / `advanceClock(ms)`
     - `mockNextQrScan(uri: string | null)` — triggers the mobile QR scan flow deterministically without a physical camera.
     - `mockFilePicker(bytes: Uint8Array, name: string)` — feeds `.ewa` fixtures into Import without blocking on native OS file pickers.
     - `getLastExportedFile()` — captures exported bytes for cryptographic inspection.
     - `setCapabilities(partial)` — toggles mobile vs desktop capability flags inside Playwright to test platform-adaptive journeys.
3. **Electron Test Harness (`e2e/electron/`):**
   - Launches the real built Electron app via Playwright's `_electron.launch({ args: ['apps/desktop/dist/main.js'], env: { EWA_USER_DATA_DIR: tmpDir, EWA_TEST_MODE: '1' } })`.
   - Uses an isolated temporary `userData` directory per test case.
   - Stubs only native modal OS file dialogs (`dialog.showSaveDialog` / `dialog.showOpenDialog`) via test-mode IPC while executing **100% real** encryption, `safeStorage` (or test keyring fallback in headless Linux CI), atomic file I/O, preload IPC, and CSP enforcement.

### 12.3 Detailed Test Matrix

| Suite | Tooling | Key Test Cases |
| :--- | :--- | :--- |
| **OTP & URI Unit Tests** | Vitest + `fast-check` | All RFC 4226 Appendix D & RFC 6238 Appendix B vectors (SHA-1/256/512, 6/7/8 digits, 64-bit timestamps); Base32 whitespace/lowercase/unpadded/invalid char fuzzing; `otpauth://` malformed & edge-case URIs; HOTP counter increment. |
| **Crypto & Vault Unit Tests** | Vitest | AES-256-GCM round-trip; Argon2id derivation; wrong passphrase rejection; tampered ciphertext/IV/AAD rejection; atomic vault read/write; schema migration. |
| **Import Conflict Tests** | Vitest + `fast-check` | Non-destructive merge; exact-secret duplicate; issuer+accountId duplicate; Overwrite action; Keep Both producing `(2)`, `(3)`, `(4)` even when gaps or existing numbered entries exist; cancel leaves vault unchanged. |
| **Brand Catalog Tests** | Vitest | Gmail/Google, Outlook/Microsoft, GitHub, Instagram, Facebook exact & email-domain matching; unknown service deterministic monogram fallback; automated WCAG AA contrast check (>= 4.5:1) on every entry in `catalog.ts`. |
| **UI Component Tests** | Vitest + React Testing Library | `ManualEntryForm` validation & live preview; `CountdownBar` progress accuracy & urgency color at `<= 5s`; `DeleteFlow` double-confirmation cannot be bypassed; `ImportModal` wrong passphrase retry & cancel. |
| **Web UX E2E Tests** | Playwright + `@axe-core/playwright` | **All 5 PRD Journeys** across Desktop (1280×800) & Mobile (390×844):<br>1. Mobile QR scan -> preview -> Add; Mobile QR fallback -> manual -> Add; Desktop direct-to-form -> Add.<br>2. Grid renders brand logos/colors -> click tile -> code matches RFC vector -> advance clock -> code rotates.<br>3. Export with passphrase -> inspect file bytes (zero plaintext) -> wipe vault -> Import with wrong passphrase (error + retry) -> Import with right passphrase -> all accounts restored.<br>4. Import duplicate -> Keep Both -> verify `(2)` then `(3)`; Import duplicate -> Overwrite -> verify updated.<br>5. Delete via hamburger menu -> cancel step 1, cancel step 2 -> confirm both -> verify removed.<br>6. Visual regression (`toHaveScreenshot`) + Axe accessibility scan. |
| **Electron Desktop E2E** | Playwright `_electron` | Real app launch -> add account -> quit & relaunch app -> verify account persists; inspect raw `vault.enc` on disk asserting secret & account name are absent in plaintext; attach `webRequest` listener asserting **0 external network requests**; export & re-import real file on disk. |
| **Mobile UX E2E** | Maestro (YAML flows) on iOS Simulator & Android Emulator | Launch Capacitor app -> trigger QR scan (via test-build injection hook) -> Add -> Grid display -> tap tile -> copy code -> Export/Import -> Delete double-confirm -> App lock -> Reinstall test verifying no stale secrets reappear. |
| **Chrome Extension E2E (Phase 1.5)** | Playwright (`launchPersistentContext` + `--load-extension`) | Load unpacked standalone MV3 Side Panel extension -> verify full CRUD, `.ewa` export/import, and zero network requests -> enable optional passphrase lock and inspect `chrome.storage.local` asserting zero plaintext secrets and zero raw VEK -> verify `chrome.storage.session` unlock & auto-lock -> verify `activeTab` QR capture & domain-matched top sorting. |
| **Phase 2 Sync Tests** | Vitest + Supertest + Playwright | Two independent client instances syncing via live `sync-server`: add on Device A -> appears on Device B; delete on Device B -> disappears on Device A; concurrent edits resolve deterministically; inspect raw SQLite DB on server asserting zero occurrences of plaintext secrets, issuers, or account IDs. |

### 12.4 Example Security Verification Assertions (Automated in CI)

```ts
// Automated disk-secrecy assertion run in Electron E2E
const secret = 'JBSWY3DPEHPK3PXP';
const accountEmail = 'alice.secret@gmail.com';
// ... add account via UI ...
const rawDiskBytes = await fs.readFile(path.join(tmpUserData, 'vault.enc'));
const rawText = rawDiskBytes.toString('utf8');
expect(rawText).not.toContain(secret);
expect(rawText).not.toContain(accountEmail);
expect(rawText).not.toContain('Gmail');
```

---

## 13. CI/CD, Packaging & Release Pipeline

### GitHub Actions Workflows

1. **Pull Request CI (`ci.yml`):**
   - **Fast Gate (~2 min):** `pnpm lint`, `pnpm typecheck`, `pnpm test:unit` (Vitest core + UI component tests with coverage thresholds).
   - **Web UX E2E (~3 min):** Playwright Chromium + WebKit suites (Desktop + Mobile viewports + Axe accessibility).
   - **Desktop E2E Matrix (~5 min):** Playwright `_electron` suite running on `ubuntu-latest` (via `xvfb-run`), `macos-latest`, and `windows-latest`.
2. **Nightly / Release Mobile Verification:**
   - Android Emulator + Maestro flow on `macos-latest` / KVM-enabled `ubuntu-latest`.
   - iOS Simulator + Maestro flow on `macos-latest`.
3. **Cross-Platform Packaging (`release.yml` on Git tags `v*`):**
   - **macOS:** Universal binary (Apple Silicon `arm64` + Intel `x64`) `.dmg` + notarization hook.
   - **Windows:** Signed NSIS installer (`.exe`) with uninstall data-cleanup hook + portable zip.
   - **Linux:** `.AppImage` and `.deb` (`x64` & `arm64`).
   - **Mobile:** Fastlane lanes for TestFlight / App Store (iOS) and Google Play Internal Track / signed APK (Android).
   - **Phase 2 Sync Server:** Multi-arch Docker image (`linux/amd64`, `linux/arm64`) published to GHCR.

---

## 14. Risks, Trade-Offs & Mitigations

| Risk / Edge Case | Impact | Mitigation |
| :--- | :--- | :--- |
| **System Clock Skew** | TOTP codes fail if device clock drifts > ±30s from real UTC time. | Display subtle troubleshooting hint in Code Detail help ("Code rejected? Check your device's automatic date & time settings") without making any unprompted network calls (preserving NFR 1). |
| **iOS Keychain Persistence After Uninstall** | Violates NFR 2 if secrets survive app deletion and reappear on reinstall. | Implement non-backed-up `UserDefaults` `install_sentinel` check on launch that purges stale Keychain entries before vault init, plus `NSURLIsExcludedFromBackupKey` on vault files. |
| **macOS Drag-to-Trash Uninstall** | macOS runs no uninstall script when users drag `.app` to Trash. | Provide in-app **"Wipe All Data & Reset"** flow in Settings and clear uninstall instructions; VEK remains protected by macOS Keychain. |
| **Linux Keyring Fragmentation** | Minimal Linux desktops may lack `gnome-keyring` / `kwallet` for Electron `safeStorage`. | Detect `safeStorage.isEncryptionAvailable()` at startup; if unavailable, automatically prompt the user to set a mandatory local Master Passphrase (Argon2id-derived VEK) so secrets are still AES-256-GCM encrypted at rest. |
| **Argon2id UI Responsiveness** | Fixed-parameter `64 MiB / t=3` Argon2id runs ~0.3–1.2s during Export, Import, or Sync setup; running on the main thread would briefly freeze animations. | Standardize on a single WASM implementation (`hash-wasm`) with fixed OWASP parameters (`m=64 MiB, t=3, p=1`) everywhere — no adaptive parameter tuning or fallback library — executed inside a lightweight Vite Web Worker so the UI spinner stays smooth. |
| **Export Passphrase Loss** | Zero-knowledge encryption means forgotten export/sync passphrases cannot be recovered. | Require double passphrase entry on export, display a clear "Cannot be recovered if lost" warning, and offer a post-export "Verify Backup" check. |
| **Chrome Extension Local Key Protection (No OS Keychain)** | Chrome MV3 has no OS Keychain/DPAPI API; storing an unwrapped VEK in `chrome.storage.local` relies on Chrome's origin sandbox + OS disk encryption rather than OS keystore protection. | Default to zero-friction operation (no mandatory passphrase to avoid lockouts), transparently explain the trade-off in a dismissible notice & Security Settings, and provide **Optional Passphrase Protection** that Argon2id/AES-256-GCM wraps the VEK on disk and caches the unlocked VEK strictly in RAM-only `chrome.storage.session`. |
