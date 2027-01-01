# Everywhere Auth — Security Audit Readiness Checklist (Phase 1 v1.0 RC)

> **Status:** Ready for Phase 1 Release Candidate Review  
> **Scope:** `packages/core`, `packages/platform`, `packages/ui`, `apps/client`, `apps/desktop` (Electron — macOS, Windows, Linux), `apps/mobile` (Capacitor 7 — iOS, Android)

---

## 1. Cryptographic Architecture & Invariants

| Control | Requirement | Implementation | Automated Verification |
| :--- | :--- | :--- | :--- |
| **RFC 4226 / 6238 OTP** | HMAC-SHA1/256/512 via Web Crypto `crypto.subtle` only; 6/7/8 digits | `packages/core/src/otp/hotp.ts`, `totp.ts` | `packages/core/test/rfc4226.test.ts`, `rfc6238.test.ts` |
| **Base32 & `otpauth://`** | Strict RFC 4648 decoding, colon-in-issuer round-trip, length/scheme bounds | `packages/core/src/otp/base32.ts`, `otpauth-uri.ts` | `packages/core/test/base32.fuzz.test.ts`, `otpauth-uri.test.ts` |
| **Google Authenticator Migration** | Zero-dependency Protobuf v3 wire decoder, 10-byte varint cap, wire-type allowlist, size/count caps, graceful skipping of MD5/invalid entries | `packages/core/src/otp/otpauth-migration.ts` | `packages/core/test/otpauth-migration.test.ts` (`fast-check` fuzzing) |
| **Local Vault Encryption** | 256-bit random VEK stored in OS Secure Storage + AES-256-GCM atomic `vault.enc` with AAD | `packages/core/src/crypto/aead.ts`, `vault-codec.ts` | `packages/core/test/crypto-aead-kdf.test.ts`, `vault-service.test.ts`, `security-audit.test.ts` |
| **Export KDF (`.ewa` & legacy `EWA1` QR)** | Fixed-parameter **Argon2id** (`m=65536 KiB, t=3, p=1`) via `hash-wasm` WASM in a Vite Web Worker; no downgrade or adaptive fallback | `packages/core/src/crypto/kdf.ts`, `apps/client/src/workers/crypto.worker.ts` | `packages/core/test/crypto-export.test.ts`, `security-audit.test.ts` |
| **Device-to-Device QR Transfer (`otpauth-migration://`)** | Ephemeral unencrypted static QR batches (10 accounts/QR, ECC `L` above 350 chars) gated behind an explicit **Show Transfer QR** click, never written to disk, and cleared on hide/tab switch/close/unmount. Recommended for instant camera scanning; use `.ewa` export for encrypted backups | `packages/core/src/otp/otpauth-migration.ts`, `packages/ui/src/components/QrTransferModal.tsx`, `QrCodeSvg.tsx` | `packages/core/test/otpauth-migration.test.ts`, `packages/ui/test/qr-transfer-and-migration.test.tsx`, `e2e/web/qr-transfer-migration.spec.ts` |
| **Legacy Encrypted QR Transfer (`EWA1`, Receive-compatible)** | Kept intact in core and decryptable on Receive Vault; reuses `.ewa` Argon2id + AES-256-GCM ciphertext; 60-bit CSPRNG transfer code (power-of-2 alphabet, zero modulo bias); IEEE CRC-32 pre-check; out-of-order & session-mismatch guards | `packages/core/src/vault/qr-transfer.ts` | `packages/core/test/qr-transfer.test.ts`, `security-audit.test.ts` (`fast-check` fuzzing) |
| **Zero Custom Cryptography** | All symmetric encryption, HMAC, and HKDF use `globalThis.crypto.subtle`; Argon2id uses `hash-wasm` | `packages/core/src/crypto/*` | ESLint boundary rules + code audit |
| **Memory Hygiene** | In-place `zeroize()` of key/secret/plaintext/encrypted frame buffers; `VaultService.lock()` refuses reads; soft-delete tombstones scrub live secrets | `encoding.ts`, `vault-service.ts`, `qr-transfer.ts`, `otpauth-migration.ts`, `QrTransferModal.tsx` | `packages/core/test/security-audit.test.ts`, `qr-transfer.test.ts` |
| **Zero Plaintext Leakage at Rest** | No raw UTF-8, Base32, Base64, Base64URL, or hex canary secrets persisted in `vault.enc`, `.ewa` file backups, or legacy `EWA1` QR frames (device-to-device `otpauth-migration://` QRs are intentionally ephemeral and never written to disk) | `vault-codec.ts`, `export-codec.ts`, `qr-transfer.ts` | `packages/core/test/security-audit.test.ts`, `packages/core/test/qr-transfer.test.ts` |

---

## 2. NFR 1 — Offline-First & Zero Telemetry

| Platform / Layer | Control | Implementation | Verification |
| :--- | :--- | :--- | :--- |
| **Core / UI / Platform** | Zero external font/icon CDNs, analytics, crash reporters, or `fetch`/`XMLHttpRequest`/`WebSocket` | `eslint.config.mjs` boundary rules + inline SVG `BrandCatalog` + offline `uqr` QR SVG | `pnpm lint`, `pnpm test:e2e` (0 external requests) |
| **Web Client (`apps/client`)** | Strict CSP (`default-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'`) | `apps/client/index.html` | `pnpm build`, `e2e/web/smoke.spec.ts` |
| **Desktop (`apps/desktop`)** | Custom `app://everywhere-auth` protocol with HTTP CSP + symlink guard + Chromium `network-guard.ts` + disabled spellchecker/background networking | `apps/desktop/src/protocol.ts`, `network-guard.ts`, `main.ts` | `apps/desktop/test/*`, `pnpm test:e2e:electron` |
| **Android (`apps/mobile`)** | `tools:node="remove"` on `INTERNET`, `ACCESS_NETWORK_STATE`, and transitive MLKit `datatransport` telemetry services/receivers | `apps/mobile/android/app/src/main/AndroidManifest.xml` | `apps/mobile/test/mobile-hardening.test.ts`, `android:build:debug` |
| **iOS (`apps/mobile`)** | `disableTransitiveTelemetry()` clears `GDTCORRegistrar.sharedInstance.targetToUploader` at launch; `<access origin="*" />` stripped by `sync.mjs` | `apps/mobile/ios/App/App/AppDelegate.swift`, `apps/mobile/scripts/sync.mjs` | `apps/mobile/test/mobile-hardening.test.ts`, `ios:build:sim` |

---

## 3. NFR 2 — Clean Uninstall & Zero Plaintext Persistence

| Platform | Control | Implementation | Verification |
| :--- | :--- | :--- | :--- |
| **Desktop (macOS)** | `safeStorage` Keychain-wrapped `secrets.enc` + atomic `vault.enc` (`0o600`, `O_EXCL` temp write) + aligned `productName: "Everywhere Auth"` | `apps/desktop/src/secure-storage.ts`, `atomic-fs.ts`, `vault-fs.ts` | `apps/desktop/test/*`, `e2e/electron/desktop.spec.ts` |
| **Desktop (Windows)** | DPAPI-backed `safeStorage` + NSIS uninstall cleanup wrapped in `${ifNot} ${isUpdated}` (safe upgrades, clean uninstall) | `apps/desktop/electron-builder.yml`, `build/installer.nsh` | Code review & `apps/desktop/README.md` |
| **Desktop (Linux)** | `libsecret`-backed `safeStorage` (rejects `basic_text` plaintext fallback) + hardened `linux-postrm.sh` cleanup on purge | `apps/desktop/src/secure-storage.ts`, `build/linux-postrm.sh` | `apps/desktop/test/*` |
| **Mobile (iOS)** | Hardware Keychain (`whenUnlockedThisDeviceOnly`, `setSynchronize(false)`), `ewa_install_sentinel_v1` Keychain purge guarded by `isProtectedDataAvailable`, `LibraryNoCloud` + `Library/WebKit` excluded from iCloud backup, temp export cleanup | `apps/mobile/ios/App/App/AppDelegate.swift`, `apps/client/src/adapters/capacitor-adapter.ts` | `apps/client/test/capacitor-adapter.test.ts`, `apps/mobile/test/mobile-hardening.test.ts` |
| **Mobile (Android)** | Hardware Keystore + `allowBackup="false"` + `data_extraction_rules.xml` + scoped `file_paths.xml` (`cache-path` `ewa-exports/`) + temp export purge on `deleteVault()` | `apps/mobile/android/app/src/main/res/xml/*`, `capacitor-adapter.ts` | `apps/client/test/capacitor-adapter.test.ts`, `apps/mobile/test/mobile-hardening.test.ts` |

---

## 4. Platform Hardening Matrix

- **Electron (`apps/desktop`):**
  - `@electron/fuses`: `RunAsNode: false`, `EnableNodeOptionsEnvironmentVariable: false`, `EnableNodeCliInspectArguments: false`, `EnableCookieEncryption: true`, `EnableEmbeddedAsarIntegrityValidation: true`, `OnlyLoadAppFromAsar: true`.
  - `BrowserWindow`: `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, strict `isAllowedNavigationUrl`.
  - IPC: Zod-validated schemas (`ipc-schema.ts`), `assertTrustedSender` (`mainFrame` + `mainWindow`), sanitized error responses.
  - Clipboard: SHA-256-verified 30s auto-clear + suspend/lock-screen cleanup.
- **iOS (`apps/mobile`):**
  - WKWebView `isInspectable = false`, `allowsLinkPreview = false`, `allowsBackForwardNavigationGestures = false`.
  - Privacy overlay (`systemThickMaterial` + opaque `systemBackground`) on resign-active & background.
  - First-party `SensitiveClipboardPlugin` using `UIPasteboard` `.localOnly` + `.expirationDate` (no foreign clipboard reads).
- **Android (`apps/mobile`):**
  - `FLAG_SECURE` enabled before `super.onCreate()`.
  - `WebView.setWebContentsDebuggingEnabled(false)`, `setAllowFileAccessFromFileURLs(false)`, `setAllowUniversalAccessFromFileURLs(false)`, `MIXED_CONTENT_NEVER_ALLOW`, `setDatabaseEnabled(false)`, `LOAD_NO_CACHE`.
  - First-party `SensitiveClipboardPlugin` with Android 13+ `EXTRA_IS_SENSITIVE` and constant-time `MessageDigest.isEqual` + API 28+ `clearPrimaryClip()`.
- **App Lock (`packages/ui`):**
  - Fail-closed on corrupted `ewa_pin_hash_v1`, persisted exponential backoff (`ewa_pin_lockout_v1`), in-flight mutex, session epoch cancellation guards, modal reset & unmount on lock.

---

## 5. Automated Verification Commands

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @everywhere-auth/core test:coverage
pnpm test
pnpm build
pnpm test:e2e
pnpm test:e2e:electron
pnpm --filter @everywhere-auth/mobile ios:build:sim
pnpm --filter @everywhere-auth/mobile android:build:debug
```
