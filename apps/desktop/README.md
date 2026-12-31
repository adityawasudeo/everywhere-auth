# Everywhere Auth — Desktop App (Electron)

Standalone, offline-first Electron desktop shell for **Everywhere Auth** targeting **macOS**, **Windows**, and **Linux**.

This package wraps the compiled React web bundle (`apps/client/dist` → `client-dist/`) inside a hardened, sandboxed Electron `BrowserWindow` served over a privileged custom protocol (`app://everywhere-auth`) with strict HTTP Content Security Policy (`connect-src 'none'`), OS keyring encryption (`safeStorage`), atomic encrypted vault storage (`vault.enc`), and zero outbound network traffic.

---

## Prerequisites

- **Node.js:** `>= 22.0.0` (verified on `v24.x`)
- **pnpm:** `10.18.3` (managed via `corepack enable`)
- **OS Keyring (Runtime):**
  - **macOS:** Keychain (built-in; Touch ID supported when enrolled)
  - **Windows:** DPAPI (built-in)
  - **Linux:** Secret Service keyring (`gnome-keyring` or `kwallet`). The app intentionally fails closed if only Chromium's unencrypted `basic_text` backend is available.

---

## Setup

Run from the monorepo root:

```bash
# Install all workspace dependencies (including Electron & esbuild binaries)
pnpm install

# Install Playwright Chromium browser (only needed if running web E2E tests)
pnpm exec playwright install chromium
```

> **Note:** Root `package.json` allowlists `electron` and `esbuild` under `pnpm.onlyBuiltDependencies` so native post-install binaries install automatically under `pnpm@10`.

---

## Building & Running Locally

### Build the Desktop Bundle

`apps/desktop` depends on `@everywhere-auth/client` via Turborepo. Building from the repo root automatically builds `packages/core`, `packages/platform`, `packages/ui`, `apps/client/dist`, copies `apps/client/dist` into `apps/desktop/client-dist/`, and bundles `src/main.ts` (`dist/main.mjs`) and `src/preload.ts` (`dist/preload.cjs`):

```bash
# Full monorepo build (recommended — guarantees client-dist is up to date)
pnpm build

# Rebuild only apps/desktop (requires apps/client/dist to already exist)
pnpm --filter @everywhere-auth/desktop build
```

### Launch the Desktop App

```bash
# Build apps/client + apps/desktop, then launch Electron
pnpm build && pnpm --filter @everywhere-auth/desktop start
```

### Using an Isolated Profile During Development

In unpackaged development builds (`!app.isPackaged`), you can isolate `vault.enc` and `secrets.enc` into a temporary directory without touching your real user profile:

```bash
EWA_USER_DATA_DIR=/tmp/ewa-dev-profile pnpm --filter @everywhere-auth/desktop start
```

> `EWA_USER_DATA_DIR` and `EWA_ELECTRON_E2E` are ignored in packaged production builds.

---

## Running Tests & Quality Checks

### Desktop Unit Tests (Vitest)

Tests main-process security modules (`vault-fs`, `secure-storage`, `clipboard-manager`, `ipc-schema`, `protocol`, `network-guard`, `file-io`):

```bash
pnpm --filter @everywhere-auth/desktop test
```

### Real-Runtime Electron E2E Tests (Playwright `_electron`)

Builds and launches the real Electron main process and verifies sandbox/CSP hardening, real OS clipboard copy, zero plaintext on disk (`vault.enc`, `secrets.enc`, `.ewa`), `0o600` permissions, persistence across app restarts, native Export/Import conflict resolution, outbound network blocking, and Wipe All Local Data:

```bash
# Build first so dist/ and client-dist/ are current
pnpm build

# Run the Electron E2E suite
pnpm test:e2e:electron
```

On headless Linux CI (no X11 display or keyring daemon), launch under `xvfb-run`:

```bash
xvfb-run --auto-servernum pnpm test:e2e:electron
```

> **Note:** `e2e/electron/desktop.spec.ts` sets `EWA_ELECTRON_E2E=1` (honored only when `!app.isPackaged`), which hides the window/dock icon and enables an AES-256-GCM ephemeral test fallback if a headless Linux runner has no system keyring daemon.

### Full Monorepo Verification Suite

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
pnpm test:e2e:electron
```

---

## Building the Production App & Installers

Packaging is configured via [`electron-builder.yml`](./electron-builder.yml) and runs [`scripts/after-pack.mjs`](./scripts/after-pack.mjs) to flip **Electron Fuses** (`RunAsNode: false`, `EnableNodeOptionsEnvironmentVariable: false`, `EnableNodeCliInspectArguments: false`, `EnableCookieEncryption: true`, `EnableEmbeddedAsarIntegrityValidation: true`, `OnlyLoadAppFromAsar: true`) before final assembly.

### 1. Unpacked Smoke Build (Fast Verification)

Produces an unpacked application bundle in `apps/desktop/release/` without building a `.dmg` / installer:

```bash
pnpm build
pnpm --filter @everywhere-auth/desktop package:dir
```

- **macOS (Apple Silicon):** `apps/desktop/release/mac-arm64/Everywhere Auth.app`
- **macOS (Intel):** `apps/desktop/release/mac/Everywhere Auth.app`
- **Windows:** `apps/desktop/release/win-unpacked/Everywhere Auth.exe`
- **Linux:** `apps/desktop/release/linux-unpacked/everywhere-auth`

### 2. Distributable Installers

Build native installers for the current host OS (output written to `apps/desktop/release/`):

```bash
pnpm build
pnpm --filter @everywhere-auth/desktop package
```

Platform targets configured in [`electron-builder.yml`](./electron-builder.yml):

| Platform | Target(s) | Hardening & Uninstall Cleanup |
| :--- | :--- | :--- |
| **macOS** | `.dmg` | Hardened Runtime (`build/entitlements.mac.plist` with zero network entitlements), `NSAllowsArbitraryLoads: false`, Electron Fuses |
| **Windows** | NSIS installer (`.exe`) | Per-user installer; `build/installer.nsh` removes `%APPDATA%\Everywhere Auth` on real uninstall while preserving vault data across in-place upgrades (`${ifNot} ${isUpdated}`) |
| **Linux** | `.AppImage`, `.deb` | Executable `everywhere-auth`; `build/linux-postrm.sh` safely drops privileges to clean `~/.config/Everywhere Auth` on `apt purge` |

### Code Signing & Notarization (Release CI)

- **macOS:** Set `CSC_LINK` + `CSC_KEY_PASSWORD` (Developer ID Application certificate) and Apple notarization credentials (`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`) in CI. For local unsigned builds, `electron-builder` performs ad-hoc signing automatically.
- **Windows:** Set `CSC_LINK` + `CSC_KEY_PASSWORD` (or Azure Trusted Signing / HSM env vars supported by `electron-builder`).
- **Linux:** `.AppImage` and `.deb` packages build without certificates on Linux runners (or inside a Linux Docker container).

---

## Local Data Locations & Clean Uninstall

Everywhere Auth stores encrypted vault files (`vault.enc`, `secrets.enc`, mode `0o600`) inside Electron's standard `userData` directory:

- **macOS:** `~/Library/Application Support/Everywhere Auth/`
- **Windows:** `%APPDATA%\Everywhere Auth\`
- **Linux:** `~/.config/Everywhere Auth/`

Users can also erase all local secrets at any time from within the app via **Menu → Security & App Lock → Danger Zone → Wipe All Local Data**.

---

## Architecture & Security Highlights

- **Privileged Local Origin (`src/protocol.ts`):** Serves `client-dist/` at `app://everywhere-auth` with lexical + `realpath` symlink traversal guards and attaches `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, and `Cache-Control: no-store` to every response (including `403`/`404`/`405` and the Argon2id Web Worker).
- **Network Isolation (`src/network-guard.ts`, `src/main.ts`):** Blocks outbound requests via `session.webRequest.onBeforeRequest`, denies all browser/device permissions, disables Chromium spellchecker and background networking switches, and blocks popups, webviews, and external/`data:`/`blob:` navigations.
- **Strict IPC Validation (`src/ipc-schema.ts`, `src/preload.ts`):** Sandboxed renderer with `contextIsolation: true` and `nodeIntegration: false`; `preload.cjs` exposes only typed IPC wrappers (`window.everywhereAuth`) with zero Node globals or Zod runtime overhead; every `ipcMain.handle` verifies `mainWindow.webContents` + `mainFrame` origin and Zod-validates all arguments.
- **Clipboard Hygiene (`src/clipboard-manager.ts`):** Applies OS concealment markers where supported (macOS `ConcealedType`/`TransientType`, Windows Clipboard History exclusion), clears copied OTPs after 30s only if the clipboard still matches the SHA-256 hash of the copied code, and clears owned OTPs on screen lock, system suspend, and quit.
