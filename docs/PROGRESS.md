# Everywhere Auth — Milestone Progress & Decision Log

> **Maintained across sessions** so any agent (after context clear) knows exact project state, locked decisions, and next steps. See [`AGENTS.md`](../AGENTS.md) for workflow rules.

## Current Status

- **Active Milestone:** `M2` — Shared React UI & Web Test Harness (`packages/ui` + `apps/client`)
- **Current Stage:** `NOT_STARTED` (ready to draft [`docs/milestones/M2-shared-ui-web-harness.md`](./milestones/M2-shared-ui-web-harness.md))
- **Next Action:** Architect (`Neon`) drafts `M2` spec → marks `M2` `SPEC_READY` → hands off to Implementer.

## Milestone Tracker

| ID | Milestone | Phase | Status | Spec | Verified Checks |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **M0** | Monorepo Scaffold, Tooling & CI Foundation | Phase 1 | `DONE` | [M0-monorepo-scaffold.md](./milestones/M0-monorepo-scaffold.md) | `format:check`, `lint`, `typecheck`, `test`, `build`, `test:e2e` |
| **M1** | Core 2FA Engine, Crypto Vault & Brand Catalog (`packages/core`) | Phase 1 | `DONE` | [M1-core-2fa-vault.md](./milestones/M1-core-2fa-vault.md) | `format:check`, `lint`, `typecheck`, `test:coverage` (98.43% stmts / 93.93% branch / 100% funcs / 98.43% lines), `test` (39/39 core, 51/51 total), `build`, `test:e2e` (2/2) |
| **M2** | Shared React UI & Web Test Harness (`packages/ui` + `apps/client`) | Phase 1 | `NOT_STARTED` | TBD | — |
| **M3** | Desktop App (`apps/desktop` — Electron) | Phase 1 | `NOT_STARTED` | TBD | — |
| **M4** | Mobile App (`apps/mobile` — Capacitor iOS & Android) | Phase 1 | `NOT_STARTED` | TBD | — |
| **M5** | Bulk QR Migration & Security Audit Readiness | Phase 1 | `NOT_STARTED` | TBD | — |
| **M5.5** | View-Only Chrome Extension (Desktop Companion) | Phase 1.5 *(Optional)* | `NOT_STARTED` | TBD | — |
| **M6** | Zero-Knowledge Multi-Device Sync (+ Optional Standalone Extension) | Phase 2 | `NOT_STARTED` | TBD | — |

**Status Legend:** `NOT_STARTED` → `SPEC_READY` → `IN_PROGRESS` → `READY_FOR_REVIEW` → `DONE`

## Locked Architectural Decisions

1. **Cross-Platform Stack:** TypeScript + React (`packages/core`, `packages/platform`, `packages/ui`, `apps/client`) wrapped in **Electron** (`apps/desktop`) and **Capacitor** (`apps/mobile`).
2. **Package Management & Build:** `pnpm@10.18.3` workspaces + `turbo`, Node `>= 22` (local dev: `v24.22.1`), internal workspace package exports (`"./src/index.ts"`).
3. **Local Security Model:** OS Secure Storage (Keychain / Keystore / DPAPI / `libsecret`) wrapping a 256-bit VEK + AES-256-GCM atomic `vault.enc` + optional Biometric/PIN App Lock.
4. **Export / Sync KDF:** Single fixed-parameter **Argon2id** (`m = 64 MiB, t = 3, p = 1`) via **`hash-wasm`** (WASM) in a Vite Web Worker — no adaptive fallback or dual KDF libraries.
5. **Sync Rollout:** Phased — Phase 1 standalone + `.ewa` encrypted export/import + offline QR transfer; Phase 2 opt-in self-hostable zero-knowledge E2EE sync server.
6. **Chrome Extension:** Scoped as optional Phase 1.5 (Mode 2 Desktop Companion via Native Messaging, ephemeral OTPs only); may be skipped in favor of a standalone Phase 2 sync-backed extension.

## Review & Session Log

| Date | Milestone | Actor | Summary |
| :--- | :--- | :--- | :--- |
| 2026-12-31 | Planning | Neon | Created `docs/TECHNICAL_SCOPE.md`, `AGENTS.md`, `docs/PROGRESS.md`, and drafted `docs/milestones/M0-monorepo-scaffold.md`. |
| 2026-12-31 | M0 | Implementer | Implemented M0 monorepo scaffold, `packages/platform` contracts & mocks, `packages/core`, `packages/ui`, `apps/client`, `apps/desktop`/`apps/mobile` placeholders, Playwright E2E smoke tests, and CI workflow. Verified `pnpm install`, `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, `pnpm exec playwright install chromium`, `pnpm test:e2e` (2/2 passed), and ESLint boundary rules on `packages/core`. Minor deviations: added `*.md` to `.prettierignore` so pre-existing docs don't fail `format:check`; added `--host 127.0.0.1` to `apps/client` `preview` script for reliable IPv4 Playwright `webServer` polling. |
| 2026-12-31 | M0 | Neon (Review) | Reviewed all M0 files against spec and security/architecture invariants. Fixed 4 findings: (1) added `@source '../../../packages/ui/src';` to `apps/client/src/styles.css` so Tailwind v4 actually compiles `packages/ui` utilities into the production CSS bundle; (2) hardened `eslint.config.mjs` boundary rules (`fs/promises`, `react/*`, `react-dom/*`, `.mts/.mjs/.js` globs, `.pnpm-store/**` ignore) and added `.pnpm-store` to `.prettierignore`; (3) tightened `e2e/web/smoke.spec.ts` to use strict `new URL(url).origin` network checks and assert Tailwind styles are applied; (4) cleaned up unused-prefixed `_mimeType` parameter in `packages/platform/src/mock-adapter.ts`. Re-verified all checks uncached (`format:check`, `lint`, `typecheck`, `test` 14/14, `build`, ESLint boundary probe, `test:e2e` 2/2). Signed off M0 as `DONE`. |
| 2026-12-31 | M1 | Neon (Spec) | Committed M0 foundation (`83acfd0`) and drafted comprehensive M1 spec in `docs/milestones/M1-core-2fa-vault.md` covering RFC 4226/6238 OTP, Base32, `otpauth://` URI, Web Crypto AES-256-GCM + `hash-wasm` fixed Argon2id + HKDF, `vault.enc` & `.ewa` codecs, `VaultService`, import conflict engine, 60+ offline brand catalog with WCAG AA checks, and >=95% coverage criteria. Set `M1` to `SPEC_READY`. |
| 2026-12-31 | M1 | Implementer | Implemented full M1 `@everywhere-auth/core` engine (`errors`, `otp/`, `crypto/`, `vault/`, `brands/`) and 9 test suites (37 tests total in `packages/core`). Adjusted 3 brand background hexes (`facebook` `#1466D2`, `whatsapp` `#0D7A6D`, `okta` `#0074B8`) to guarantee WCAG AA `>= 4.5:1` contrast across all 76 catalog entries. Verified `pnpm install`, `pnpm format:check`, `pnpm lint`, `pnpm typecheck`, `pnpm --filter @everywhere-auth/core test:coverage` (37/37 passed; 97.38% stmts, 90.86% branches, 98.92% funcs, 97.38% lines), `pnpm test`, `pnpm build`, and `pnpm test:e2e` (2/2 passed). Marked `M1` `READY_FOR_REVIEW`. |
| 2026-12-31 | M1 | Neon (Review) | Ran parallel Architecture, Code/Test, and Security/Crypto review sub-agents across all M1 source and test files (0 Critical; fixed all High/Medium/Low findings): (1) hardened `VaultEnvelopeV1Schema`, `EwaExportEnvelopeV1Schema`, and v1 payload schemas with `.strict()`, `.safe()` integer bounds, max size/array bounds, and strict non-whitespace Base64 regex to prevent unauthenticated metadata smuggling and DoS; (2) made `VaultService` mutations atomic (persist before mutating `this.vault`), added full upfront schema/length validation (`InvalidAccountError`), scrubbed live secrets on soft-delete tombstones, prevented writing a bogus VEK when `vault.enc` exists without a VEK, and ensured `wipeAllData()` clears `secureStorage` in `finally`; (3) hardened crypto hygiene: canonical RFC 4648 §3.5 Base64 trailing-bit rejection, null-prototype `canonicalJson`, `randomBytes` >64 KiB chunking, zeroization of temporary key/secret/plaintext buffers across `aead.ts`/`kdf.ts`/`vault-codec.ts`/`export-codec.ts`/`hotp.ts`, pre-Argon2id `expectedHash` length check in `verifyPin`, and removed decrypted-JSON `cause` leakage; (4) fixed `base32.ts` pre-check Unicode `.toUpperCase()` bypass (`ß`/`ﬁ`), `totp.ts` safe timestamp bounds & fractional `remainingMs`, `otpauth-uri.ts` colon-in-issuer round-trip / `+` in secret / authority rejection / `serializeOtpAuthUri` validation, `import-merge.ts` 120-char `keep_both` truncation & overwrite name cleanup, and `brands/matcher.ts` longest-keyword precompiled matching (fixing `"Xbox Live Gold"` → `xbox`, `"Project X"` ↛ `x`, `"Insta"` → `instagram`, Unicode monograms); (5) hardened `eslint.config.mjs` to block `node:*`, bare Node built-ins, and `Buffer`/`process`/`btoa`/`atob`/`fetch`/`XMLHttpRequest`/`WebSocket` in `packages/core`; (6) expanded test suites to 39/39 tests in `packages/core` (`98.43%` stmts, `93.93%` branches, `100%` funcs, `98.43%` lines). Re-verified all checks uncached (`format:check`, `lint`, `typecheck`, `test:coverage`, `test`, `build`, `test:e2e` 2/2). Signed off `M1` as `DONE`. |
