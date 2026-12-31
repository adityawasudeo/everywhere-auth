# Milestone M0 Specification: Monorepo Scaffold, Tooling & CI Foundation

**Status:** `SPEC_READY`  
**Owner (Implementation):** Implementer Agent  
**Reviewer:** Neon  
**References:** [`docs/TECHNICAL_SCOPE.md`](../TECHNICAL_SCOPE.md) · [`AGENTS.md`](../../AGENTS.md)

---

## 1. Objective

Stand up a clean, strictly typed, fast **pnpm + Turborepo** monorepo with all workspace packages, architectural lint boundaries, complete platform interface contracts + deterministic test mocks (`packages/platform`), minimal runnable React + Vite client (`apps/client`), unit/component testing (`Vitest`), automated browser UX smoke testing (`Playwright`), and cross-OS GitHub Actions CI.

### In Scope
- Root monorepo config: `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `eslint.config.mjs`, `.prettierrc`, `.prettierignore`, updated `.gitignore`, `playwright.config.ts`.
- `packages/core` (`@everywhere-auth/core`): minimal placeholder exports + Vitest setup + Web Crypto availability smoke test.
- `packages/platform` (`@everywhere-auth/platform`): **complete** platform interface contracts, `SystemClock`, `ControllableTestClock`, and `createMockPlatformAdapter()` + thorough unit tests.
- `packages/ui` (`@everywhere-auth/ui`): React 19 + Tailwind CSS v4 placeholder `<App />` wired to `PlatformContext` + Vitest (`jsdom`) + React Testing Library smoke test.
- `apps/client` (`@everywhere-auth/client`): Vite + React 19 + Tailwind CSS v4 shell with strict standalone CSP (`connect-src 'none'`), mounting `<App />` with `createMockPlatformAdapter()` for web dev/test.
- `apps/desktop` (`@everywhere-auth/desktop`) & `apps/mobile` (`@everywhere-auth/mobile`): lightweight workspace placeholders (`package.json` + `README.md`) — **do NOT install Electron or Capacitor binaries in M0** (deferred to M3 & M4 to keep M0 fast and clean).
- `e2e/web/smoke.spec.ts`: Playwright E2E smoke tests across Desktop (`1280×800`) and Mobile (`390×844`) viewports asserting clean render, zero console/page errors, and **zero external network requests** (NFR 1).
- `.github/workflows/ci.yml`: GitHub Actions CI running lint, format check, typecheck, unit tests, build, and Playwright Web E2E.

### Explicitly Out of Scope (Do NOT Implement in M0)
- TOTP/HOTP/Base32/crypto/vault/brand implementations (Milestone M1).
- Production UI screens, modals, or account grid (Milestone M2).
- Electron main/preload code or Capacitor native iOS/Android projects (Milestones M3 & M4).
- Phase 2 sync server or Phase 1.5 Chrome extension.

---

## 2. Environment & Toolchain Baseline

- **Node.js:** `>= 22.0.0` (local environment runs `v24.22.1`)
- **Package Manager:** `pnpm@10.18.3`
- **Module System:** Native ESM (`"type": "module"`) across all packages.
- **Internal Workspace Package Strategy:** Private workspace packages (`packages/core`, `packages/platform`, `packages/ui`) export TypeScript sources directly (`"exports": { ".": "./src/index.ts" }`). TypeScript (`moduleResolution: "Bundler"`), Vite, and Vitest consume them directly without an intermediate package build step. `apps/client` runs `vite build` to produce the static production bundle.

---

## 3. Exact Files to Create or Modify

```text
.
├── .github/
│   └── workflows/
│       └── ci.yml
├── .gitignore                         # Update: add playwright, electron, capacitor, .DS_Store ignores
├── .prettierignore
├── .prettierrc
├── eslint.config.mjs
├── package.json
├── playwright.config.ts
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── turbo.json
├── packages/
│   ├── core/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── vitest.config.ts
│   │   ├── src/
│   │   │   └── index.ts
│   │   └── test/
│   │       └── smoke.test.ts
│   ├── platform/
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── vitest.config.ts
│   │   ├── src/
│   │   │   ├── types.ts
│   │   │   ├── clock.ts
│   │   │   ├── mock-adapter.ts
│   │   │   └── index.ts
│   │   └── test/
│   │       ├── clock.test.ts
│   │       └── mock-adapter.test.ts
│   └── ui/
│       ├── package.json
│       ├── tsconfig.json
│       ├── vitest.config.ts
│       ├── src/
│       │   ├── context/
│       │   │   └── PlatformContext.tsx
│       │   ├── App.tsx
│       │   └── index.ts
│       └── test/
│           ├── setup.ts
│           └── App.test.tsx
├── apps/
│   ├── client/
│   │   ├── index.html
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── vite.config.ts
│   │   └── src/
│   │       ├── main.tsx
│   │       └── styles.css
│   ├── desktop/
│   │   ├── package.json
│   │   └── README.md
│   └── mobile/
│       ├── package.json
│       └── README.md
└── e2e/
    └── web/
        └── smoke.spec.ts
```

---

## 4. Detailed Configuration Specifications

### 4.1 `pnpm-workspace.yaml`

```yaml
packages:
  - 'packages/*'
  - 'apps/*'
```

### 4.2 Root `package.json`

Use these exact scripts and devDependencies (install latest compatible versions matching the major ranges below):

```json
{
  "name": "everywhere-auth",
  "private": true,
  "type": "module",
  "packageManager": "pnpm@10.18.3",
  "engines": {
    "node": ">=22.0.0"
  },
  "scripts": {
    "dev": "pnpm --filter @everywhere-auth/client dev",
    "build": "turbo run build",
    "typecheck": "turbo run typecheck",
    "lint": "eslint .",
    "format": "prettier --write .",
    "format:check": "prettier --check .",
    "test": "turbo run test",
    "test:e2e": "playwright test"
  },
  "devDependencies": {
    "@eslint/js": "^9.25.0",
    "@playwright/test": "^1.52.0",
    "@types/node": "^22.15.0",
    "eslint": "^9.25.0",
    "eslint-config-prettier": "^10.1.0",
    "eslint-plugin-react-hooks": "^5.2.0",
    "globals": "^16.0.0",
    "prettier": "^3.5.0",
    "turbo": "^2.5.0",
    "typescript": "^5.8.0",
    "typescript-eslint": "^8.31.0",
    "vitest": "^3.1.0"
  }
}
```

### 4.3 `turbo.json`

```json
{
  "$schema": "https://turbo.build/schema.json",
  "tasks": {
    "build": {
      "dependsOn": ["^build"],
      "outputs": ["dist/**"]
    },
    "typecheck": {
      "dependsOn": ["^typecheck"]
    },
    "test": {
      "dependsOn": ["^build"],
      "outputs": ["coverage/**"]
    }
  }
}
```

### 4.4 `tsconfig.base.json`

```json
{
  "$schema": "https://json.schemastore.org/tsconfig",
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "jsx": "react-jsx",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true,
    "isolatedModules": true,
    "verbatimModuleSyntax": true,
    "resolveJsonModule": true,
    "skipLibCheck": true,
    "noEmit": true
  }
}
```

> **Why `DOM` is included in `lib`:** Keeps `crypto.subtle` / `BufferSource` / `Uint8Array` types 100% consistent across `packages/core`, `packages/ui`, and `apps/client` under TypeScript 5.8, while ESLint `no-restricted-globals` enforces that `packages/core` and `packages/platform` never reference browser DOM globals (`window`, `document`, `localStorage`, `sessionStorage`).

### 4.5 `eslint.config.mjs` (ESLint 9 Flat Config + Architectural Boundaries)

Must enforce:
1. Recommended JS + TypeScript (`tseslint.configs.recommended`) rules across `**/*.{ts,tsx,mts,mjs}`.
2. Ignore `**/dist/**`, `**/coverage/**`, `**/node_modules/**`, `playwright-report/**`, `test-results/**`, `.turbo/**`.
3. `eslint-plugin-react-hooks` enabled for `packages/ui/**` and `apps/client/**`.
4. **`packages/core/**` architectural guardrails:**
   - `no-restricted-imports`: forbid `electron`, `@capacitor/*`, `react`, `react-dom`, `fs`, `node:fs`, `node:fs/promises`, `path`, `node:path`, `child_process`, `node:child_process`, `@everywhere-auth/ui`.
   - `no-restricted-globals`: forbid `window`, `document`, `localStorage`, `sessionStorage`, `navigator`.
5. **`packages/platform/**` architectural guardrails:**
   - `no-restricted-imports`: forbid `electron`, `@capacitor/*`, `react`, `react-dom`, `fs`, `node:fs`, `node:fs/promises`, `child_process`, `node:child_process`, `@everywhere-auth/ui`.
   - `no-restricted-globals`: forbid `window`, `document`, `localStorage`, `sessionStorage`.
6. **`packages/ui/**` architectural guardrails:**
   - `no-restricted-imports`: forbid `electron`, `@capacitor/*`, `fs`, `node:fs`, `node:fs/promises`, `child_process`, `node:child_process`.
7. `eslint-config-prettier` last so formatting never conflicts with Prettier.
8. Unused variables matching `/^_/` allowed (`argsIgnorePattern: '^_'`, `varsIgnorePattern: '^_'`).

### 4.6 `.prettierrc` & `.prettierignore`

`.prettierrc`:
```json
{
  "semi": true,
  "singleQuote": true,
  "trailingComma": "es5",
  "printWidth": 100,
  "tabWidth": 2
}
```

`.prettierignore`:
```text
dist
coverage
node_modules
pnpm-lock.yaml
playwright-report
test-results
.turbo
```

### 4.7 `.gitignore` Additions

Append (do not delete existing rules):
```gitignore
# OS
.DS_Store

# Playwright
playwright-report/
test-results/

# Desktop / Mobile build artifacts
apps/desktop/release/
apps/mobile/ios/App/Pods/
apps/mobile/android/.gradle/
apps/mobile/android/app/build/
```

---

## 5. Package Specifications

### 5.1 `packages/platform` (`@everywhere-auth/platform`)

`packages/platform/package.json`:
```json
{
  "name": "@everywhere-auth/platform",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts"
  },
  "scripts": {
    "typecheck": "tsc --noEmit",
    "test": "vitest run"
  }
}
```

`packages/platform/tsconfig.json`:
```json
{
  "extends": "../../tsconfig.base.json",
  "include": ["src", "test"]
}
```

`packages/platform/vitest.config.ts`:
```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
```

#### `packages/platform/src/types.ts`

Export these exact interfaces (aligned with `docs/TECHNICAL_SCOPE.md` §10.1):

```ts
export type PlatformKind = 'ios' | 'android' | 'macos' | 'windows' | 'linux' | 'web';

export interface PlatformCapabilities {
  platform: PlatformKind;
  hasLiveQrScanner: boolean;
  hasBiometrics: boolean;
  supportsClipboardAutoClear: boolean;
}

export interface ClockProvider {
  /** Returns current Unix epoch time in milliseconds */
  now(): number;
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

export interface PickedFile {
  name: string;
  data: Uint8Array;
}

export interface FileIOAdapter {
  saveFile(filename: string, data: Uint8Array, mimeType: string): Promise<boolean>;
  pickFile(extensions: string[]): Promise<PickedFile | null>;
}

export type CameraPermissionStatus = 'granted' | 'denied' | 'prompt';

export interface CameraScannerAdapter {
  checkPermission(): Promise<CameraPermissionStatus>;
  /** Resolves raw QR payload string, or null if user cancels */
  scanQrCode(): Promise<string | null>;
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

#### `packages/platform/src/clock.ts`

Implement:
- `SystemClock` implementing `ClockProvider` (`now(): number { return Date.now(); }`).
- `ControllableTestClock` implementing `ClockProvider`:
  - `constructor(initialEpochMs = 0)` — validates `Number.isFinite(initialEpochMs)` (throws `RangeError` otherwise).
  - `now(): number` — returns current frozen epoch ms.
  - `setTime(epochMs: number): void` — validates `Number.isFinite(epochMs)` and updates time, notifying listeners.
  - `advanceBy(deltaMs: number): void` — validates `Number.isFinite(deltaMs)` and `deltaMs >= 0`, increments time, notifies listeners.
  - `subscribe(listener: (nowMs: number) => void): () => void` — returns unsubscribe function (enables deterministic UI clock updates in tests).

#### `packages/platform/src/mock-adapter.ts`

Implement `MockPlatformAdapter` (extending `PlatformAdapter`) + `createMockPlatformAdapter(options?)`:
- Accepts optional overrides:
  - `capabilities?: Partial<PlatformCapabilities>` (defaults: `{ platform: 'web', hasLiveQrScanner: false, hasBiometrics: false, supportsClipboardAutoClear: false }`)
  - `clock?: ClockProvider` (defaults to `new SystemClock()`)
- In-memory backing stores with defensive byte copying (`new Uint8Array(data)` on read & write so callers mutating buffers cannot corrupt stored vault/file bytes!):
  - `secureStorage`: `Map<string, string>` with `getSecret`, `setSecret`, `deleteSecret`, `clearAll`.
  - `vaultStorage`: `Uint8Array | null` with `readEncryptedVault`, `writeEncryptedVault`, `deleteVault`.
  - `fileIO`: records saved files (`getLastSavedFile(): { filename: string; data: Uint8Array; mimeType: string } | null`) and allows queueing next `pickFile` result (`setNextPickedFile(file: PickedFile | null): void`).
  - `camera`: configurable permission (`setCameraPermission(status)`) and queued scan payload (`setNextQrScanResult(result: string | null): void`).
  - `clipboard`: records last copied text (`getLastCopiedText(): string | null`).
  - `biometrics`: configurable availability & auth result (`setBiometricsAvailable(v)`, `setNextBiometricResult(v)`).
- Export helper controls under a `mockControls` property on the returned `MockPlatformAdapter` object so tests stay cleanly separated from the `PlatformAdapter` contract.

#### `packages/platform/src/index.ts`

Re-export everything from `./types`, `./clock`, and `./mock-adapter`.

#### Required Tests for `packages/platform`
- `test/clock.test.ts`:
  - `SystemClock.now()` returns a finite timestamp close to `Date.now()`.
  - `ControllableTestClock` returns initial time, updates via `setTime`, increments via `advanceBy`, notifies & unsubscribes listeners, throws `RangeError` on `NaN`, `Infinity`, or negative `advanceBy`.
- `test/mock-adapter.test.ts`:
  - `secureStorage` set/get/delete/clearAll round-trip.
  - `vaultStorage` write/read/delete round-trip AND verifies defensive copying (mutating the input `Uint8Array` after write or output `Uint8Array` after read does not mutate stored state).
  - `fileIO` `saveFile` captures last saved file defensively; `pickFile` returns queued file or `null`.
  - `camera`, `clipboard`, and `biometrics` return expected configured/queued results.

---

### 5.2 `packages/core` (`@everywhere-auth/core`)

`packages/core/package.json`:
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
    "@everywhere-auth/platform": "workspace:*"
  },
  "scripts": {
    "typecheck": "tsc --noEmit",
    "test": "vitest run"
  }
}
```

`packages/core/src/index.ts`:
```ts
export const CORE_SCHEMA_VERSION = 1 as const;
```

`packages/core/test/smoke.test.ts`:
- Asserts `CORE_SCHEMA_VERSION === 1`.
- Asserts `globalThis.crypto?.subtle` is available and can execute a basic `SHA-256` digest via `crypto.subtle.digest` (confirming Web Crypto runtime parity).

---

### 5.3 `packages/ui` (`@everywhere-auth/ui`)

`packages/ui/package.json`:
```json
{
  "name": "@everywhere-auth/ui",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./src/index.ts"
  },
  "dependencies": {
    "@everywhere-auth/core": "workspace:*",
    "@everywhere-auth/platform": "workspace:*",
    "react": "^19.1.0",
    "react-dom": "^19.1.0"
  },
  "devDependencies": {
    "@testing-library/jest-dom": "^6.6.0",
    "@testing-library/react": "^16.3.0",
    "@types/react": "^19.1.0",
    "@types/react-dom": "^19.1.0",
    "@vitejs/plugin-react": "^4.4.0",
    "jsdom": "^26.1.0"
  },
  "scripts": {
    "typecheck": "tsc --noEmit",
    "test": "vitest run"
  }
}
```

`packages/ui/vitest.config.ts`:
- Uses `@vitejs/plugin-react` and `environment: 'jsdom'`, `setupFiles: ['./test/setup.ts']`.

`packages/ui/test/setup.ts`:
- Imports `@testing-library/jest-dom/vitest`.

`packages/ui/src/context/PlatformContext.tsx`:
- `PlatformProvider` component accepting `{ adapter: PlatformAdapter; children: ReactNode }`.
- `usePlatform(): PlatformAdapter` hook that throws a clear `Error` if used outside `<PlatformProvider>`.

`packages/ui/src/App.tsx`:
- Minimal clean placeholder shell rendering:
  - Semantic `<main>` landmark with `<h1>Everywhere Auth</h1>`.
  - Reads `usePlatform().capabilities.platform` and displays a concise status badge (e.g., `Standalone Vault · Platform: <platform>`).
  - Clean Tailwind CSS classes (neutral accessible contrast).

`packages/ui/test/App.test.tsx`:
- Renders `<PlatformProvider adapter={createMockPlatformAdapter()}><App /></PlatformProvider>` and verifies heading `"Everywhere Auth"` and platform label render cleanly.
- Verifies `usePlatform()` throws when called outside `PlatformProvider`.

---

### 5.4 `apps/client` (`@everywhere-auth/client`)

`apps/client/package.json`:
```json
{
  "name": "@everywhere-auth/client",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "dependencies": {
    "@everywhere-auth/core": "workspace:*",
    "@everywhere-auth/platform": "workspace:*",
    "@everywhere-auth/ui": "workspace:*",
    "react": "^19.1.0",
    "react-dom": "^19.1.0"
  },
  "devDependencies": {
    "@tailwindcss/vite": "^4.1.0",
    "@types/react": "^19.1.0",
    "@types/react-dom": "^19.1.0",
    "@vitejs/plugin-react": "^4.4.0",
    "tailwindcss": "^4.1.0",
    "vite": "^6.3.0"
  },
  "scripts": {
    "dev": "vite",
    "build": "vite build",
    "preview": "vite preview --port 4173 --strictPort",
    "typecheck": "tsc --noEmit",
    "test": "vitest run --passWithNoTests"
  }
}
```

`apps/client/index.html`:
- Must include strict standalone CSP `<meta>` tag (allowing Vite dev HMR only in dev is handled cleanly; for the built bundle enforce strict offline CSP):
  ```html
  <!doctype html>
  <html lang="en">
    <head>
      <meta charset="UTF-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <meta
        http-equiv="Content-Security-Policy"
        content="default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none';"
      />
      <title>Everywhere Auth</title>
    </head>
    <body>
      <div id="root"></div>
      <script type="module" src="/src/main.tsx"></script>
    </body>
  </html>
  ```
  > **Note on Playwright `webServer`:** Running Playwright against `vite preview` (the built `dist/` bundle) ensures the strict `connect-src 'none'` CSP works cleanly without Vite HMR WebSocket noise!

`apps/client/vite.config.ts`:
```ts
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss()],
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
});
```
> Using `base: './'` is essential so `apps/client/dist/index.html` loads cleanly from `file://` in Electron and Capacitor WebViews in M3/M4.

`apps/client/src/styles.css`:
```css
@import 'tailwindcss';
```

`apps/client/src/main.tsx`:
- Mounts `<StrictMode><PlatformProvider adapter={adapter}><App /></PlatformProvider></StrictMode>` using `createMockPlatformAdapter()` for now.

---

### 5.5 Placeholder Shells (`apps/desktop` & `apps/mobile`)

Create minimal placeholders so Turborepo workspace discovery recognizes them without installing native binaries yet:

`apps/desktop/package.json`:
```json
{
  "name": "@everywhere-auth/desktop",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "node -e \"console.log('apps/desktop scaffold placeholder (implemented in M3)')\"",
    "typecheck": "node -e \"process.exit(0)\"",
    "test": "node -e \"process.exit(0)\""
  }
}
```

`apps/mobile/package.json`:
```json
{
  "name": "@everywhere-auth/mobile",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "node -e \"console.log('apps/mobile scaffold placeholder (implemented in M4)')\"",
    "typecheck": "node -e \"process.exit(0)\"",
    "test": "node -e \"process.exit(0)\""
  }
}
```

Plus short `README.md` in each pointing to `docs/TECHNICAL_SCOPE.md` (Milestones M3 and M4).

---

## 6. Playwright E2E Smoke Setup

### `playwright.config.ts`

- `testDir: './e2e/web'`
- `fullyParallel: true`, `forbidOnly: !!process.env.CI`, `retries: process.env.CI ? 2 : 0`
- `use.baseURL: 'http://127.0.0.1:4173'`
- Two projects:
  1. `desktop-chromium`: `devices['Desktop Chrome']`, viewport `{ width: 1280, height: 800 }`
  2. `mobile-chromium`: `devices['Pixel 7']` (390–412px mobile viewport)
- `webServer`:
  - `command: 'pnpm --filter @everywhere-auth/client build && pnpm --filter @everywhere-auth/client preview'`
  - `url: 'http://127.0.0.1:4173'`
  - `reuseExistingServer: !process.env.CI`

### `e2e/web/smoke.spec.ts`

Must assert on both Desktop and Mobile projects:
1. Track all `console` errors and `pageerror` events -> assert both arrays are empty (`0` errors).
2. Track all outgoing network requests (`page.on('request', ...)`) -> assert **zero** requests target any origin other than `http://127.0.0.1:4173` (verifying standalone zero-network NFR 1).
3. Assert heading `Everywhere Auth` is visible.

---

## 7. GitHub Actions CI (`.github/workflows/ci.yml`)

Create `.github/workflows/ci.yml` triggered on `push` to `main` and `pull_request`:

1. **Job `quality-and-tests`** (matrix `os: [ubuntu-latest, macos-latest, windows-latest]`):
   - `actions/checkout@v4`
   - `pnpm/action-setup@v4` (reads `packageManager` from `package.json`)
   - `actions/setup-node@v4` with `node-version: 22`, `cache: 'pnpm'`
   - `pnpm install --frozen-lockfile`
   - `pnpm format:check`
   - `pnpm lint`
   - `pnpm typecheck`
   - `pnpm test`
   - `pnpm build`
2. **Job `e2e-web`** (`runs-on: ubuntu-latest`, `needs: quality-and-tests`):
   - Checkout, pnpm setup, Node 22 setup, `pnpm install --frozen-lockfile`
   - `pnpm exec playwright install --with-deps chromium`
   - `pnpm test:e2e`
   - Upload `playwright-report/` on failure (`if: failure()`).

---

## 8. Verification Commands & Exit Criteria

The implementer **must** run all of the following commands and verify every single one exits with code `0`:

```bash
pnpm install
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm exec playwright install chromium
pnpm test:e2e
```

Additionally, verify the ESLint architectural boundary rule works (temporarily verify or double-check rule targeting so `packages/core` rejects `electron`, `@capacitor/*`, `react`, `fs`, and `window`). Leave the workspace clean with zero temporary test edits.

### Completion Handoff Checklist
- [ ] All files in Section 3 created cleanly; `pnpm-lock.yaml` generated.
- [ ] All verification commands above pass with exit code `0`.
- [ ] `docs/PROGRESS.md` updated: `M0` status changed to `READY_FOR_REVIEW` with command output summary.
- [ ] Do not commit unless the user asks (or follow user instructions).
