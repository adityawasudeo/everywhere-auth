# Contributing to Everywhere Auth

Thanks for your interest in contributing! For a product overview, see [`README.md`](README.md).

## Prerequisites

- **Node.js** `>= 22`
- **pnpm** `10.18.3` (via Corepack or standalone install)

## Local Setup & Commands

```bash
pnpm install
pnpm dev                # Start the shared web client locally
```

Before opening a pull request, run the checks relevant to your change:

```bash
pnpm format:check       # Prettier formatting check
pnpm lint               # ESLint (includes package boundary & offline rules)
pnpm typecheck          # TypeScript checks across all workspaces
pnpm test               # Unit & component tests
pnpm build              # Production builds
pnpm test:e2e           # Web Playwright E2E + Axe accessibility tests
pnpm test:e2e:electron  # Desktop Electron E2E test
pnpm test:e2e:extension # Chrome MV3 Extension E2E test
```

## Platform & Service Guides

- **Desktop (Electron):** [`apps/desktop/README.md`](apps/desktop/README.md)
- **Mobile (Capacitor iOS & Android):** [`apps/mobile/README.md`](apps/mobile/README.md)
- **Chrome Extension (MV3):** [`apps/extension/README.md`](apps/extension/README.md)
- **Zero-Knowledge Sync Server:** [`services/sync-server/`](services/sync-server/) (with self-hosting templates in [`deploy/templates/`](deploy/templates/))

## Non-Negotiable Rules

1. **Respect package boundaries:**
   - `packages/core` — pure TypeScript only (no React, Electron, Capacitor, Node `fs`, or DOM globals).
   - `packages/platform` — pure TypeScript interfaces, clocks, and mocks.
   - `packages/ui` — shared React UI; access OS/browser features only through `PlatformContext`.
2. **Offline-first & zero telemetry:** No analytics, crash reporters, external fonts/icons, or unprompted network requests. Standalone mode enforces `connect-src 'none'`; opt-in sync uses fail-closed, origin-pinned platform transports restricted strictly to the single paired sync server origin.
3. **Zero plaintext secrets:** Secrets must never touch disk, exports, or sync payloads unencrypted.
4. **Fixed crypto primitives:** Use Web Crypto (`crypto.subtle` for HMAC, AES-256-GCM, HKDF-SHA256, ECDH P-256) and `hash-wasm` (Argon2id `m=65536 KiB, t=3, p=1`). Never roll custom crypto.
5. **Deterministic tests:** Always inject `ClockProvider` and `MockPlatformAdapter` instead of relying on real wall-clock timing.

## Architecture & Workflow Docs

- **Engineering Workflow & Agent Rules:** [`AGENTS.md`](AGENTS.md)
- **Technical Scope & Architecture:** [`docs/TECHNICAL_SCOPE.md`](docs/TECHNICAL_SCOPE.md)
- **Product Requirements:** [`docs/PRD.md`](docs/PRD.md)
- **Design System:** [`docs/DESIGN_SYSTEM.md`](docs/DESIGN_SYSTEM.md)
- **Security Audit Checklist:** [`docs/SECURITY_AUDIT_CHECKLIST.md`](docs/SECURITY_AUDIT_CHECKLIST.md)
- **Milestone Progress:** [`docs/PROGRESS.md`](docs/PROGRESS.md)
