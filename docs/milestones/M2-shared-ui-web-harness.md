# Milestone M2 Specification: Shared React UI, Light/Dark Theme & Web Test Harness (`packages/ui` + `apps/client`)

**Status:** `SPEC_READY`  
**Owner (Implementation):** Implementer Agent  
**Reviewer:** Neon  
**References:** [`docs/DESIGN_SYSTEM.md`](../DESIGN_SYSTEM.md) · [`docs/TECHNICAL_SCOPE.md`](../TECHNICAL_SCOPE.md) · [`docs/PRD.md`](../PRD.md) · [`AGENTS.md`](../../AGENTS.md)

---

## 1. Objective

Build the complete, platform-agnostic shared React UI library in `packages/ui` (`@everywhere-auth/ui`) and the deterministic Web Test Harness + Argon2id Web Worker bundle in `apps/client` (`@everywhere-auth/client`), implementing every Phase 1 user journey from `docs/PRD.md` with first-class **Light Mode** and **Dark Mode** visual parity:

1. **Design System & Theme Engine:** Semantic CSS variables (`--ewa-*`) with `System` / `Light` / `Dark` switcher, WCAG AA (`>= 4.5:1`) contrast across all chrome and brand tiles, strictly offline OS font stacks.
2. **Account Grid & Code Detail:** Responsive 2/3/4-column brand-colored account tile grid (offline SVG icon + monogram fallback, Display Name + Account ID below logo), search & sort, focused Code Detail Modal with tabular-monospace OTP, drift-free smooth `CountdownBar` (normal / warning / critical states), click-to-copy with auto-clear feedback, and HOTP counter increment.
3. **Platform-Adaptive Add Account Flow:** Mobile (`capabilities.hasLiveQrScanner === true`) opens live QR scanner first with persistent **"Enter key manually"** fallback; Desktop (`hasLiveQrScanner === false`) drops directly into the manual form (with `otpauth://` URI paste auto-fill); both show a **Live Code Preview** + countdown bar before hitting **Add**.
4. **Hamburger Menu, Encrypted Export/Import & Conflict Resolution:** Slide-over menu drawer with `.ewa` Export (passphrase + confirmation + strength meter + download), `.ewa` Import (file picker + passphrase + error/retry/cancel + non-destructive merge + `ConflictDialog` with `Keep Both` `(2)`/`(3)`, `Overwrite`, and `Skip`), and **Double-Confirmation Delete** flow.
5. **Optional App Lock & Security Settings:** Local PIN lock (Argon2id via `hashPin`/`verifyPin`), biometric unlock hook when available, inactivity auto-lock (`useAutoLock`) clearing decrypted accounts from React memory on lock, and "Wipe All Local Data".
6. **Web Worker & Deterministic Web Test Harness:** Vite Web Worker offloading Argon2id (export/import/PIN) so the UI thread stays responsive, strict CSP (`connect-src 'none'`, `script-src 'self' 'wasm-unsafe-eval'`), and a build-time-gated `TestBridge` (`window.__EWA_TEST__`) driving full Playwright E2E + `@axe-core/playwright` accessibility suites on desktop and mobile viewports.

### Visual Reference Mocks (Mandatory Review Before Coding)
Read [`docs/DESIGN_SYSTEM.md`](../DESIGN_SYSTEM.md) and inspect all four high-fidelity visual mockups before implementing components:
- [`docs/design/mocks/01-desktop-grid-light-dark.png`](../design/mocks/01-desktop-grid-light-dark.png) — Desktop Account Grid (Light & Dark Mode)
- [`docs/design/mocks/02-code-detail-and-add-flow.png`](../design/mocks/02-code-detail-and-add-flow.png) — Code Detail Modal & Manual Add Live Preview
- [`docs/design/mocks/03-mobile-grid-and-qr-scanner.png`](../design/mocks/03-mobile-grid-and-qr-scanner.png) — Mobile Grid, QR Scanner & Bottom Code Sheet
- [`docs/design/mocks/04-menu-import-conflicts-delete.png`](../design/mocks/04-menu-import-conflicts-delete.png) — Hamburger Menu, Import Conflicts & Double-Confirm Delete
- [`docs/design/mocks/05-code-detail-inline-rename.png`](../design/mocks/05-code-detail-inline-rename.png) — Code Detail Modal Default View & Inline Display Name Rename State

### Explicitly Out of Scope (Do NOT Implement in M2)
- Electron main/preload/IPC (`apps/desktop`) — deferred to Milestone M3.
- Capacitor iOS/Android native plugins (`apps/mobile`) — deferred to Milestone M4.
- Multi-frame encrypted QR transfer (`qr-transfer.ts`) and `otpauth-migration://` bulk Google Authenticator import — deferred to Milestone M5.
- Phase 2 Zero-Knowledge Sync UI or server — deferred to Milestone M6.
- External font CDNs, external icon/image URLs, icon library bloat (use lightweight inline 24×24 SVG icons in `Icons.tsx`), or `localStorage` access in `packages/ui`.

---

## 2. Package Dependencies & Configuration Updates

### 2.1 Root `package.json`
Add `@axe-core/playwright` to root `devDependencies`:
```json
"@axe-core/playwright": "^4.10.2"
```

### 2.2 `packages/ui/package.json`
Add `@testing-library/user-event` to `devDependencies` (keep zero runtime dependencies other than `@everywhere-auth/core`, `@everywhere-auth/platform`, `react`, `react-dom`):
```json
"@testing-library/user-event": "^14.6.1"
```

### 2.3 `apps/client/index.html` (CSP Update for WASM Argon2id + Web Worker)
Update the `<meta http-equiv="Content-Security-Policy">` tag to permit WebAssembly compilation (`'wasm-unsafe-eval'`) and same-origin Web Workers (`worker-src 'self'`) while strictly maintaining `connect-src 'none'`:
```html
<meta
  http-equiv="Content-Security-Policy"
  content="default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none';"
/>
```

### 2.4 `playwright.config.ts`
Build `apps/client` with `VITE_ENABLE_TEST_BRIDGE=true` inside `webServer.command` so production builds (`pnpm build`) completely tree-shake out `test-bridge.ts` while Playwright E2E receives deterministic controls:
```ts
webServer: {
  command:
    'VITE_ENABLE_TEST_BRIDGE=true pnpm --filter @everywhere-auth/client build && pnpm --filter @everywhere-auth/client preview',
  url: 'http://127.0.0.1:4173',
  reuseExistingServer: !process.env.CI,
},
```
*(Ensure `vite.config.ts` leaves `VITE_ENABLE_TEST_BRIDGE` statically replaceable by Vite's `import.meta.env.VITE_ENABLE_TEST_BRIDGE === 'true'`.)*

### 2.5 `eslint.config.mjs` Boundary Enforcement for `packages/ui`
Ensure `packages/ui` continues to forbid `electron`, `@capacitor/*`, `fs`, `child_process`, AND add `'localStorage'` / `'sessionStorage'` to `no-restricted-globals` on `packages/ui/src/**` so all persistent preferences/secrets flow strictly through `PlatformAdapter`!

---

## 3. Exact Files to Create or Modify

```text
package.json                                         # Modify: add @axe-core/playwright devDependency
playwright.config.ts                                 # Modify: enable VITE_ENABLE_TEST_BRIDGE=true in webServer
eslint.config.mjs                                    # Modify: restrict localStorage/sessionStorage in packages/ui/src

packages/ui/
├── package.json                                     # Modify: add @testing-library/user-event
├── src/
│   ├── styles/
│   │   └── theme.css                                # Semantic Light/Dark CSS variables (--ewa-*) & Tailwind @theme inline
│   ├── context/
│   │   ├── PlatformContext.tsx                      # Existing (keep API compatible)
│   │   ├── ClockContext.tsx                         # Reactive ClockProvider + clock-change subscription for deterministic tests
│   │   ├── ThemeContext.tsx                         # System / Light / Dark resolution + platform.secureStorage persistence
│   │   └── VaultContext.tsx                         # VaultService lifecycle, App Lock state, PIN/Biometrics, optional KDF worker
│   ├── hooks/
│   │   ├── useOtpCode.ts                            # Drift-free live TOTP/HOTP code + smooth countdown hook
│   │   ├── useAutoLock.ts                           # Inactivity & visibility-change auto-lock timer
│   │   └── useFocusTrap.ts                          # Accessible modal/drawer focus trap + Escape handler + focus restoration
│   ├── components/
│   │   ├── Icons.tsx                                # Crisp inline 24x24 UI icons (Menu, Plus, Search, Sun, Moon, Copy, Check, Shield, Trash, Upload, Download, Lock, Close, Pencil, QrCode, Chevron, Alert)
│   │   ├── Modal.tsx                                # Accessible dialog shell (desktop centered / mobile bottom-sheet variant)
│   │   ├── Toast.tsx                                # Polite aria-live toast notifications
│   │   ├── ServiceIcon.tsx                          # Offline brand SVG path renderer + deterministic monogram fallback
│   │   ├── CountdownBar.tsx                         # Accessible progress bar (normal / warning 6-10s / critical <=5s)
│   │   ├── AppHeader.tsx                            # Sticky top bar: Hamburger, brand title, search, theme toggle, + Add
│   │   ├── EmptyState.tsx                           # First-run onboarding CTA (Add First Account + Import Backup)
│   │   ├── AccountTile.tsx                          # Brand-colored tile (centered icon badge + displayName + accountId)
│   │   ├── AccountGrid.tsx                          # Responsive 2/3/4-col grid + sort control + empty search state
│   │   ├── CodeDetailModal.tsx                      # Focused OTP modal: formatted code, CountdownBar, Copy, HOTP Next, Edit, Delete trigger
│   │   ├── QrScannerView.tsx                        # Mobile-first QR viewfinder + permission handling + "Enter key manually"
│   │   ├── ManualEntryForm.tsx                      # Manual/review form + otpauth:// paste + live brand match + Live Code Preview Card
│   │   ├── AddAccountFlow.tsx                       # Platform-adaptive router (QR-first on mobile / Manual on desktop)
│   │   ├── HamburgerMenu.tsx                        # Left slide-over drawer (Export, Import, Delete, Security, Theme selector)
│   │   ├── ExportModal.tsx                          # Passphrase + confirmation + strength meter + .ewa save/download
│   │   ├── ConflictDialog.tsx                       # Per-item & batch conflict resolver (Keep Both (2)/(3), Overwrite, Skip)
│   │   ├── ImportModal.tsx                          # File picker -> passphrase (retry/cancel on error) -> non-destructive merge / ConflictDialog
│   │   ├── DeleteFlow.tsx                           # Account selector (from menu) + 2-step double-confirmation modal
│   │   ├── AppLockScreen.tsx                        # Full-screen PIN + optional Biometric unlock gate with wrong-PIN backoff
│   │   └── SecuritySettingsModal.tsx                # PIN setup/remove, auto-lock timeout, Lock Now, Wipe All Data
│   ├── App.tsx                                      # Modify: assemble providers, main workspace, modals, lock gate, and toast
│   └── index.ts                                     # Modify: export App, providers, hooks, types, CryptoWorkerClient interface
└── test/
    ├── App.test.tsx                                 # Update for full App shell + PlatformProvider checks
    ├── add-account-flow.test.tsx                    # Desktop direct manual + otpauth paste + live preview; Mobile QR-first + manual fallback
    ├── account-grid-and-code.test.tsx               # Brand tile colors/icons/displayName/accountId, search/sort, CodeDetail rollover & copy, HOTP increment
    ├── export-import-conflicts.test.tsx             # Export strength/validation, wrong passphrase retry/cancel, Overwrite vs Keep Both (2)(3) vs Skip
    ├── delete-and-applock.test.tsx                  # Double-confirm delete cancel step 1/2 & confirm; PIN lock/unlock/memory-clear & wipe
    └── theme-and-accessibility.test.tsx             # Light/Dark/System toggle persistence, keyboard Escape/dialog semantics

apps/client/
├── index.html                                       # Modify: add 'wasm-unsafe-eval' and worker-src 'self' to CSP
├── src/
│   ├── styles.css                                   # Modify: import tailwindcss + packages/ui/src/styles/theme.css + @source
│   ├── workers/
│   │   └── crypto.worker.ts                         # Vite Web Worker running Argon2id export/import/PIN off main thread
│   ├── adapters/
│   │   └── web-adapter.ts                           # Browser-friendly standalone adapter (in-memory vault + real file download/upload + clipboard) for `vite dev`
│   ├── test-bridge.ts                               # Build-gated `window.__EWA_TEST__` deterministic E2E bridge
│   └── main.tsx                                     # Modify: bootstrap TestBridge (when enabled) or WebAdapter + CryptoWorker + <App />

e2e/web/
├── smoke.spec.ts                                    # Keep passing (verify zero external requests, zero console errors, themed background)
├── add-and-view.spec.ts                             # Desktop & mobile add account, live preview, grid tile check, code rollover via TestBridge clock
├── export-import-conflicts.spec.ts                  # Full export (zero plaintext check), wrong passphrase retry/cancel, non-destructive merge, Overwrite vs Keep Both (2)(3)
├── delete-and-security.spec.ts                      # Hamburger menu double-confirm delete, App Lock PIN lock/unlock, Light/Dark theme persistence
└── accessibility.spec.ts                            # @axe-core/playwright WCAG AA zero-violation audit across Light & Dark modes on key views
```

---

## 4. Detailed Architecture & Component Specifications

### 4.1 Semantic Styles & Theme (`packages/ui/src/styles/theme.css`)

Define the exact Light (`:root, [data-theme='light']`) and Dark (`[data-theme='dark']`) token values from [`docs/DESIGN_SYSTEM.md`](../DESIGN_SYSTEM.md) §3.1 and map them via `@theme inline` (§3.2).

Include base styles:
- `body`: `background-color: var(--ewa-bg-canvas); color: var(--ewa-text-primary); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif; -webkit-font-smoothing: antialiased;`
- Focus ring utility: `:focus-visible { outline: 2px solid var(--ewa-focus-ring); outline-offset: 2px; }`
- `@media (prefers-reduced-motion: reduce)` disabling non-essential transitions/animations.

Import `@import '../../../packages/ui/src/styles/theme.css';` in `apps/client/src/styles.css` alongside `@import 'tailwindcss';` and `@source '../../../packages/ui/src';`.

### 4.2 Contexts & State Contracts (`packages/ui/src/context/`)

#### `ClockContext.tsx`
```ts
export interface ClockSubscription {
  subscribe(listener: () => void): () => void;
}

export interface ClockContextValue {
  clock: ClockProvider;
  /** Monotonic counter incremented when a test harness manually shifts the clock */
  clockVersion: number;
  now(): number;
}
```
- `ClockProviderWrapper` takes `clock?: ClockProvider` (defaults to `usePlatform().clock`) and optional `subscription?: ClockSubscription`.
- Whenever `subscription` fires (e.g. `TestBridge.advanceClock(ms)`), increments `clockVersion` so all `useOtpCode` hooks immediately recompute deterministically.

#### `ThemeContext.tsx`
```ts
export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'ewa_theme_pref_v1';

export interface ThemeContextValue {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  setPreference(pref: ThemePreference): Promise<void>;
  toggleTheme(): Promise<void>;
}
```
- Loads initial preference asynchronously from `platform.secureStorage.getSecret(THEME_STORAGE_KEY)` (accepts `'system' | 'light' | 'dark'`, defaults to `'system'`; accepts optional `initialPreference` prop for deterministic tests).
- Resolves `'system'` via `window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'` (guarded safely if `matchMedia` is undefined).
- Synchronizes `document.documentElement.dataset.theme = resolvedTheme` and `document.documentElement.style.colorScheme = resolvedTheme` in `useLayoutEffect`/`useEffect`.
- `toggleTheme()` switches `'dark'` → `'light'` and `'light'` → `'dark'` (saving explicit preference).

#### `VaultContext.tsx` & Optional `CryptoWorkerClient`
```ts
export const PIN_HASH_STORAGE_KEY = 'ewa_pin_hash_v1';
export const AUTOLOCK_MINUTES_STORAGE_KEY = 'ewa_autolock_minutes_v1';

export interface CryptoWorkerClient {
  exportVaultToEwa(
    accounts: readonly AccountRecord[],
    passphrase: string,
    nowMs: number
  ): Promise<Uint8Array>;
  importVaultFromEwa(bytes: Uint8Array, passphrase: string): Promise<VaultExportPayloadV1>;
  hashPin(pin: string): Promise<PinHashRecord>;
  verifyPin(pin: string, record: PinHashRecord): Promise<boolean>;
}
```
- **Default Fallback:** When `cryptoWorker` prop is omitted (e.g. Vitest jsdom tests), `VaultProvider` delegates directly to `@everywhere-auth/core`'s `exportVaultToEwa`, `importVaultFromEwa`, `hashPin`, and `verifyPin`.
- **Browser Runtime (`apps/client`):** Passes a Vite module Web Worker implementation (`crypto.worker.ts`) so 64 MiB Argon2id runs completely off the main UI thread.
- **Vault & App Lock Lifecycle:**
  1. On mount, checks `platform.secureStorage.getSecret(PIN_HASH_STORAGE_KEY)` and `AUTOLOCK_MINUTES_STORAGE_KEY` (default `2` minutes; options: `0` [Off], `1`, `2`, `5`).
  2. If a valid `PinHashRecord` exists in `secureStorage`: enters `status = 'locked'` WITHOUT initializing/decrypting `VaultService` yet (`accounts = []` — zero decrypted secrets in React state while locked!).
  3. If no PIN is configured: calls `vaultService.initialize()` immediately and sets `status = 'unlocked'` with active `accounts`.
  4. `lockVault()`: calls `vaultService.lock()`, clears React `accounts` state to `[]`, and transitions to `status = 'locked'` (if PIN is enabled; otherwise re-initializable or prompts unlock).
  5. `unlockWithPin(pin: string)`: verifies `pin` against stored `PinHashRecord` via `cryptoWorker.verifyPin` (tracks `failedAttempts` and enforces backoff timer after `>= 3` failures: `2s`, `5s`, `15s` using `platform.clock.now()` so tests can advance clock deterministically!). On success, calls `vaultService.initialize()` and populates `accounts`.
  6. `unlockWithBiometrics()`: calls `platform.biometrics.authenticate('Unlock Everywhere Auth')`; on `true`, initializes `vaultService` and unlocks.
  7. Exposes CRUD + export/import/settings methods:
     - `accounts: readonly AccountRecord[]` (active accounts only; empty array when locked)
     - `status: 'loading' | 'locked' | 'unlocked' | 'error'`
     - `hasPinLock: boolean`, `autoLockMinutes: number`, `biometricsAvailable: boolean`
     - `addAccount(input: CreateAccountInput): Promise<AccountRecord>`
     - `updateAccount(id: string, patch: UpdateAccountInput): Promise<AccountRecord>`
     - `deleteAccount(id: string): Promise<void>`
     - `incrementHotpCounter(id: string): Promise<AccountRecord>`
     - `exportEncrypted(passphrase: string): Promise<Uint8Array>`
     - `previewImport(ewaBytes: Uint8Array, passphrase: string): Promise<ImportAnalysis>`
     - `commitImport(analysis: ImportAnalysis, resolutions: ReadonlyMap<number, ConflictResolutionAction>): Promise<ImportSummary>`
     - `setPinLock(pin: string): Promise<void>` / `removePinLock(currentPin: string): Promise<boolean>`
     - `setAutoLockMinutes(minutes: number): Promise<void>`
     - `lockNow(): void`
     - `wipeAllData(): Promise<void>`

---

### 4.3 Hooks (`packages/ui/src/hooks/`)

#### `useOtpCode.ts`
```ts
export interface UseOtpCodeInput {
  secret: string;
  type: OtpType;
  algorithm: HashAlgorithm;
  digits: OtpDigits;
  period: number;
  counter?: number;
  enabled?: boolean; // default true
}

export interface UseOtpCodeState {
  code: string;          // Raw digits e.g. "755224" ("" if invalid/disabled)
  formattedCode: string; // Grouped e.g. "755 224"
  remainingMs: number;
  remainingSeconds: number;
  progress: number;      // (0, 1]
  urgency: 'normal' | 'warning' | 'critical'; // >10s | 6-10s | <=5s
  isValid: boolean;
}
```
- **Drift-Free Rollover Scheduling:**
  - Computes OTP via `generateTotp` (for `totp`) or `generateHotp` (for `hotp`).
  - For `totp`:
    - Schedules exact next period rollover with `setTimeout` at `Math.max(10, Math.ceil(timing.remainingMs) + 5)`.
    - Schedules a lightweight `100ms` visual tick timer updating `{ remainingMs, remainingSeconds, progress, urgency }` strictly from `computeTotpTiming(clock.now(), period)` (never decrementing a local counter!). If `timing.counter` changed (e.g. device woke from sleep or `clockVersion` jumped), immediately recomputes `generateTotp`.
    - Attaches `document.addEventListener('visibilitychange', ...)` to recompute immediately when returning to the tab/app.
    - Uses a cancellation flag (`cancelled = true`) inside `useEffect` cleanup to prevent stale async `crypto.subtle` resolutions from overwriting fresher codes.

#### `useAutoLock.ts`
- Active only when `status === 'unlocked' && hasPinLock && autoLockMinutes > 0`.
- Tracks `lastActivityMs = clock.now()` on `pointerdown`, `keydown`, and `touchstart` window events (throttled lightly).
- Checks inactivity interval (`setInterval`, every 5s) + `visibilitychange`: if `clock.now() - lastActivityMs >= autoLockMinutes * 60_000`, invokes `lockNow()`.

#### `useFocusTrap.ts`
- Accepts `(containerRef, isOpen, onClose)`.
- Saves `document.activeElement` before focus moves into the dialog; focuses the first focusable element inside `containerRef` on open; traps `Tab` / `Shift+Tab` cyclically; closes on `Escape` key; restores focus to the previously focused element on unmount/close.

---

### 4.4 Core User Journeys & Component Behavior (`packages/ui/src/components/`)

#### 1. `AppHeader.tsx`, `AccountGrid.tsx`, `AccountTile.tsx`, `ServiceIcon.tsx`, `EmptyState.tsx`
- **`AppHeader`:**
  - Left: Hamburger menu button (`aria-label="Open menu"`, `data-testid="menu-button"`) + Shield icon + `<h1>Everywhere Auth</h1>`.
  - Center (desktop) / collapsible row (mobile): Search input (`aria-label="Search accounts"`, `placeholder="Search accounts..."`, `data-testid="search-input"`) with clear `×` button when non-empty.
  - Right: Theme toggle button (`aria-label="Switch to light mode"` / `"Switch to dark mode"`, `data-testid="theme-toggle"`) + primary `+ Add Account` button (`data-testid="add-account-button"`).
- **`AccountGrid`:**
  - When total active accounts === 0: renders `EmptyState` with Shield emblem, *"No accounts yet"*, helper copy explaining standalone offline encryption, primary **"Add Your First Account"** button, and secondary **"Import Backup (.ewa)"** button.
  - When accounts exist: compact toolbar showing account count (e.g. `4 accounts`) + sort `<select aria-label="Sort accounts">` (`Name (A–Z)`, `Service`, `Date Added`), followed by responsive grid (`grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4`).
  - If search yields 0 matches: clear *"No matching accounts"* message with a *"Clear search"* button.
- **`AccountTile`:**
  - Resolves brand via `matchBrand({ brandSlug: account.brandSlug, issuer: account.issuer, accountId: account.accountId, displayName: account.displayName })`.
  - If `account.customColor` is set, overrides `backgroundColor = account.customColor` and `foregroundColor = pickContrastingForeground(account.customColor)`.
  - Renders `<button type="button" data-testid="account-tile" data-account-id={account.id} data-brand-slug={resolved.slug ?? 'fallback'}>` with inline `backgroundColor`, `color: resolved.foregroundColor`, and `boxShadow: 'inset 0 0 0 1px var(--ewa-tile-ring), var(--ewa-shadow-card)'`.
  - Inside tile (strictly matching PRD Journey 2):
    1. Centered `ServiceIcon` inside a `48×48px` circular badge.
    2. `displayName` directly below the logo (`text-[15px] font-semibold truncate w-full`, **100% opacity**).
    3. `accountId` below `displayName` (`text-xs font-normal truncate w-full`, **100% opacity**).

#### 2. `CodeDetailModal.tsx` & `CountdownBar.tsx`
- Opens when any `AccountTile` is clicked.
- Header:
  - `ServiceIcon` in brand-colored `44×44px` rounded square.
  - **Display Name + Inline Pen Edit (ONLY `displayName` is editable):**
    - Default view: renders `account.displayName` alongside a compact pen icon button (`aria-label="Edit display name"`, `data-testid="edit-display-name-button"`).
    - Inline edit state (after clicking the pen icon): replaces **only** the `displayName` heading in-place with an auto-focused inline `<input type="text" maxLength={120}>` (`aria-label="Display name"`, `data-testid="edit-display-name-input"`, placeholder `account.issuer || account.accountId || 'Account'`) plus compact inline **Save** checkmark (`aria-label="Save display name"`, `data-testid="save-display-name-button"`) and **Cancel** (`aria-label="Cancel editing display name"`, `data-testid="cancel-display-name-button"`) icon buttons on the same row.
    - Pressing `Enter` saves via `updateAccount(account.id, { displayName: draft.trim() || account.issuer.trim() || account.accountId.trim() || 'Account' })` and returns to default view with a brief `"Display name updated"` toast; pressing `Escape` cancels the inline edit (stopping propagation so the modal itself stays open!).
    - `account.accountId` and OTP metadata (`TOTP · 30s` / `HOTP`) remain static read-only below, and the live OTP code + countdown bar remain visible and ticking throughout inline editing.
  - Modal close `×` button in top-right.
- Body:
  - OTP well (`bg-subtle border border-border-subtle rounded-2xl p-6 text-center`):
    - Monospace tabular-nums code (`data-testid="otp-code"`, e.g. `755 224`) clickable to copy.
  - For TOTP: `CountdownBar` showing `progress` width (`style={{ width: `${progress * 100}%` }}`), color shifting smoothly at `>10s` (`bg-accent`), `6-10s` (`bg-warning`), `<=5s` (`bg-danger`), plus `{remainingSeconds}s remaining` (`data-testid="countdown-seconds"`).
  - For HOTP: counter badge (`Counter: #5`) + **"Generate Next Code"** button (`data-testid="hotp-next-button"`) that calls `incrementHotpCounter(account.id)`.
  - Primary full-width **"Copy Code"** button (`data-testid="copy-code-button"`) invoking `platform.clipboard.copySensitive(code, 30_000)` and displaying `"Copied!"` (plus `"auto-clears in 30s"` if `capabilities.supportsClipboardAutoClear`).
  - Subtle secondary footer action: **Delete** (`data-testid="delete-account-button"`, launches `DeleteFlow` Step 1 directly for this account).

#### 3. `AddAccountFlow.tsx`, `QrScannerView.tsx`, `ManualEntryForm.tsx`
- **Platform-Adaptive Entry (PRD Journey 1):**
  - When `capabilities.hasLiveQrScanner === true`: opens in `'qr'` mode (`QrScannerView`).
  - When `capabilities.hasLiveQrScanner === false`: opens directly in `'manual'` mode (`ManualEntryForm`).
- **`QrScannerView`:**
  - Displays dark viewfinder card with corner reticle, heading `"Scan 2FA QR Code"`, helper text, and primary **"Scan QR Code"** action (or auto-invokes/triggers `platform.camera.scanQrCode()` cleanly — trigger on button click or mount with clear status so users and tests have deterministic control; let's check permission via `camera.checkPermission()` on mount: if `'denied'`, show clear *"Camera permission denied"* notice with direct fallback CTA; otherwise provide a clear **"Start Camera Scan"** button `data-testid="scan-qr-button"` that awaits `camera.scanQrCode()`).
  - On non-null QR payload: parses via `parseOtpAuthUri(raw)`. If invalid (`InvalidOtpAuthUriError`), shows a clear inline error banner and lets the user scan again or switch to manual entry. If valid, transitions to `ManualEntryForm` pre-populated with `{ issuer, accountId, secret, type, algorithm, digits, period, counter, displayName: issuer || accountId || 'Account' }`.
  - Always displays prominent **"Enter key manually"** button (`data-testid="enter-manually-button"`) below the viewfinder.
- **`ManualEntryForm`:**
  - Fields:
    - **Display Name (optional)** (`maxLength={120}`, `data-testid="input-display-name"`, dynamic placeholder showing the live fallback `issuer.trim() || accountId.trim() || 'Account'`). If left blank on submit, automatically resolves to `issuer.trim() || accountId.trim() || 'Account'`.
    - **Service / Issuer** (`maxLength={120}`, `data-testid="input-issuer"`) with live-matched small brand icon badge preview inside the right edge
    - **Account ID** (`maxLength={256}`, `placeholder="alice@example.com"`, `data-testid="input-account-id"`)
    - **Secret Key** (`required`, monospace, `data-testid="input-secret"`):
      - Power-user paste/input detection: if value starts with `otpauth://` (case-insensitive), automatically parses via `parseOtpAuthUri` and fills `secret`, `issuer`, `accountId`, `displayName` (if empty, set to `issuer || accountId || 'Account'`), `type`, `algorithm`, `digits`, `period`, `counter`!
      - Validates live via `normalizeBase32`; shows exact `InvalidBase32Error` message (naming the invalid character) on blur/submit; shows non-blocking amber advisory if `isWeakSecretLength(secret)` is `true`.
    - Collapsible **Advanced Settings** (`<details>` or toggle button `data-testid="toggle-advanced"`): Type (`TOTP` / `HOTP`), Algorithm (`SHA-1` / `SHA-256` / `SHA-512`), Digits (`6` / `7` / `8`), Period (`1–300`, default `30`) or Initial Counter (`>= 0`, default `0`).
  - **Live Code Preview Card (`data-testid="live-code-preview"`):**
    - Rendered immediately whenever the entered secret is valid Base32.
    - Displays matched `ServiceIcon`, resolved display name preview (`displayName.trim() || issuer.trim() || accountId.trim() || 'Account'`), `LIVE CODE PREVIEW` badge, live formatted OTP (`data-testid="preview-otp-code"`), and `CountdownBar` (for TOTP).
  - Footer: **Cancel** + primary **Add Account** (`data-testid="submit-add-account"`, disabled while submitting or when `secret` is missing/invalid Base32 — **never** blocked by an empty optional `displayName`).

#### 4. `HamburgerMenu.tsx`
- Triggered by `AppHeader`'s hamburger button (`data-testid="menu-button"`).
- Slide-over drawer (`role="dialog"`, `aria-modal="true"`, `aria-label="Navigation menu"`, `data-testid="hamburger-menu"`):
  - **Export Credentials** (`data-testid="menu-export"`)
  - **Import Accounts** (`data-testid="menu-import"`)
  - **Delete Accounts** (`data-testid="menu-delete"`)
  - **Security & App Lock** (`data-testid="menu-security"`)
  - If `hasPinLock` is enabled: **Lock Vault Now** (`data-testid="menu-lock-now"`)
  - Bottom **Appearance** segmented control (`System` / `Light` / `Dark`, `data-testid="theme-option-system"`, `theme-option-light`, `theme-option-dark`).

#### 5. `ExportModal.tsx` (PRD Journey 3)
- Shows active account count (`Exporting N accounts into an encrypted .ewa file`).
- Inputs:
  - **Passphrase** (`type="password"` with Show/Hide toggle, `data-testid="export-passphrase"`)
  - **Confirm Passphrase** (`type="password"`, `data-testid="export-passphrase-confirm"`)
- Live **Passphrase Strength Meter** (pure offline heuristic based on length & character classes: `Too short (< 8)` / `Fair` / `Good` / `Strong` — zero external library needed).
- Validation: requires `passphrase.length >= 8 && passphrase.trim().length > 0` and `passphrase === confirm`.
- Primary button **"Encrypt & Download (.ewa)"** (`data-testid="export-submit"`):
  1. Shows `"Encrypting..."` disabled state while Argon2id runs.
  2. Calls `exportEncrypted(passphrase)` → gets `Uint8Array`.
  3. Calls `platform.fileIO.saveFile(filename, bytes, 'application/octet-stream')` where `filename = \`everywhere-auth-backup-\${yyyyMmDd}.ewa\`` (computed from `clock.now()`).
  4. Displays success state (*"Encrypted backup saved"*) with a **Done** button (and **Download Again** button holding the encrypted bytes only until the modal closes).

#### 6. `ImportModal.tsx` & `ConflictDialog.tsx` (PRD Journey 4)
Strictly non-destructive state machine:
- **Step 1 (`select-file`):** Button **"Choose Backup File (.ewa)"** (`data-testid="import-pick-file"`) calling `platform.fileIO.pickFile(['.ewa'])`. Shows selected filename (`backup.ewa`) and advances to Step 2.
- **Step 2 (`passphrase`):**
  - Displays selected filename, **Passphrase** input (`data-testid="import-passphrase"`), **Cancel** (`data-testid="import-cancel"`), and **Decrypt & Preview** (`data-testid="import-decrypt"`).
  - Calls `previewImport(file.data, passphrase)`.
  - On `InvalidPassphraseOrCorruptFileError` (or `UnsupportedSchemaVersionError`): shows high-contrast red error banner (`role="alert"`, `data-testid="import-error"`) with message *"Incorrect passphrase or corrupted backup file. Please try again or cancel."* Clears/focuses passphrase input so the user can **Retry** immediately or click **Cancel** (leaving vault untouched).
- **Step 3 (`resolve`):**
  - If `analysis.conflicts.length > 0`: renders `ConflictDialog` (`data-testid="conflict-dialog"`):
    - Summary line: `"{nonConflicting.length} new account(s), {conflicts.length} conflict(s). Existing accounts will not be overwritten unless selected."`
    - "Apply to all conflicts:" quick buttons (`Keep Both`, `Overwrite`, `Skip`).
    - Per-conflict card (`data-testid="conflict-item-{importIndex}"`):
      - Brand icon, imported `displayName` & `accountId`, conflict reason pill (`Duplicate secret` / `Same account` / `Same ID`), existing account name reference.
      - 3-way segmented control: **Keep Both** (`data-testid="conflict-{idx}-keep_both"`), **Overwrite** (`data-testid="conflict-{idx}-overwrite"`), **Skip** (`data-testid="conflict-{idx}-skip"`). Default initial selection: **Keep Both** (safest non-destructive default!) or explicit selection — defaulting each conflict to `'keep_both'` guarantees existing accounts are NEVER overwritten by accident while still letting the user switch any item to `'overwrite'` or `'skip'`!
      - When `'keep_both'` is selected, display live preview of the resulting suffixed display name (computed accurately using `generateUniqueDisplayName` across active accounts + prior conflicts in the batch, e.g., `Will be saved as "GitHub (2)"` / `"GitHub (3)"`).
    - Footer: **Cancel** (leaves vault untouched) and **Confirm Import** (`data-testid="confirm-import"`).
  - If `analysis.conflicts.length === 0`: shows clean non-destructive preview of `analysis.nonConflicting.length` accounts to add + **Cancel** / **Confirm Import** (`data-testid="confirm-import"`).
- **Step 4 (`done`):** Calls `commitImport(analysis, resolutions)`, closes modal, and triggers a polite toast summary (e.g., `"Imported: 1 added, 1 kept both, 1 overwritten"`).

#### 7. `DeleteFlow.tsx` (PRD Journey 5 — Double Confirmation)
- **Step 0 (`select`, when opened from Hamburger Menu):** Lists active accounts with brand icon, `displayName`, `accountId`, and a **Delete** button (`data-testid="select-delete-{id}"`) per row. (Skipped when triggered directly from `CodeDetailModal` for a specific account.)
- **Step 1 (`confirm-1`, `data-testid="delete-step-1"`):**
  - Heading: `"Delete Account?"`
  - Body: `"Are you sure you want to delete <displayName> (<accountId>)?"`
  - Buttons: **Cancel** (`data-testid="delete-cancel-1"`) and **Continue** (`data-testid="delete-continue-1"`).
- **Step 2 (`confirm-2`, `data-testid="delete-step-2"`):**
  - High-visibility red warning callout (`bg-danger-subtle border-danger-border text-danger-text`): *"Deleting `<displayName>` permanently removes its 2FA secret from this device. Make sure you have disabled 2FA on this service or saved an encrypted backup."*
  - Checkbox (`data-testid="delete-confirm-checkbox"`): *"I understand I could lose access to this account"*.
  - Buttons: **Cancel** (`data-testid="delete-cancel-2"`) and destructive red **"Permanently Delete"** (`data-testid="delete-confirm-final"`, disabled until checkbox is checked).
  - On confirm: calls `deleteAccount(target.id)`, closes flow, shows confirmation toast. Canceling at Step 1 or Step 2 leaves the account intact!

#### 8. `AppLockScreen.tsx` & `SecuritySettingsModal.tsx`
- **`AppLockScreen` (`data-testid="app-lock-screen"`):**
  - Centered elevated card over `--ewa-bg-canvas` (zero account tiles or secrets rendered in the DOM while locked!).
  - Shield icon, `"Everywhere Auth Locked"`, PIN input (`type="password"`, `inputMode="numeric"`, `data-testid="unlock-pin-input"`), **"Unlock"** button (`data-testid="unlock-pin-submit"`).
  - If `biometricsAvailable`: secondary **"Unlock with Biometrics"** button (`data-testid="unlock-biometrics"`).
  - Wrong PIN shows inline error (`data-testid="unlock-error"`); after `>= 3` failures displays cooldown timer (`Try again in Xs`).
- **`SecuritySettingsModal` (`data-testid="security-settings-modal"`):**
  - **App Lock PIN:** Enable PIN (enter + confirm >= 4 digits) or Remove PIN (requires current PIN verification).
  - **Auto-Lock Timeout:** Select `Off`, `1 minute`, `2 minutes`, `5 minutes`.
  - **Lock Now** button (visible when PIN is enabled).
  - **Danger Zone — Wipe All Local Data:** Two-step confirmation inside modal (*"Wipe All Data"* → *"Confirm Permanent Wipe"*) calling `wipeAllData()` and resetting to an empty fresh vault.

---

### 4.5 Vite Web Worker & Web Test Harness (`apps/client/`)

#### `apps/client/src/workers/crypto.worker.ts`
- Pure ES module Web Worker instantiated via `new Worker(new URL('./workers/crypto.worker.ts', import.meta.url), { type: 'module' })`.
- Handles typed RPC messages (`id`, `method`, `payload`) for:
  - `'exportVaultToEwa'`
  - `'importVaultFromEwa'`
  - `'hashPin'`
  - `'verifyPin'`
- Reconstructs typed `CoreError` codes across the worker boundary (`errorCode: CoreErrorCode`, `errorMessage: string`) so `ExportModal` and `ImportModal` still receive genuine `WeakPassphraseError`, `InvalidPassphraseOrCorruptFileError`, and `UnsupportedSchemaVersionError` instances!

#### `apps/client/src/test-bridge.ts` (Build-Gated for E2E)
Only registered when `import.meta.env.VITE_ENABLE_TEST_BRIDGE === 'true'` (completely stripped in normal `pnpm build`!).

Exposes `window.__EWA_TEST__`:
```ts
export interface EwaTestBridge {
  setClock(epochMs: number): void;
  advanceClock(deltaMs: number): void;
  getClockNow(): number;
  setNextQrScanResult(uri: string | null): void;
  setCameraPermission(status: CameraPermissionStatus): void;
  setNextPickedFile(name: string, bytes: number[]): void;
  getLastSavedFile(): { filename: string; bytes: number[]; mimeType: string } | null;
  getLastCopiedText(): string | null;
  setBiometricsAvailable(available: boolean): void;
  setNextBiometricResult(result: boolean): void;
  getEncryptedVaultText(): Promise<string | null>;
}
```
URL query parameters supported when `VITE_ENABLE_TEST_BRIDGE === 'true'` (parsed in `apps/client/src/main.tsx`):
- `?mode=mobile` → `capabilities: { platform: 'ios', hasLiveQrScanner: true, hasBiometrics: true, supportsClipboardAutoClear: true }`
- `?mode=desktop` (default) → `capabilities: { platform: 'macos', hasLiveQrScanner: false, hasBiometrics: true, supportsClipboardAutoClear: true }`
- `?clock=<epochMs>` → seeds `ControllableTestClock(Number(clockParam))` (default `1_700_000_000_000` when test bridge is active so E2E timestamps are 100% deterministic!)
- `?theme=light|dark|system` → sets initial theme preference for clean Light/Dark E2E testing.

---

## 5. Required Automated Tests

### 5.1 Unit & Component Tests (`packages/ui/test/`)
All tests MUST inject `ControllableTestClock` + `createMockPlatformAdapter()` (zero real wall-clock reliance):

1. **`App.test.tsx`:** Renders App inside `PlatformProvider`, verifies empty state onboarding, verifies `usePlatform()` error outside provider.
2. **`add-account-flow.test.tsx`:**
   - Desktop (`hasLiveQrScanner: false`) opens `ManualEntryForm` directly, pastes `otpauth://` URI to auto-fill all fields, displays live OTP preview (`755 224` / RFC vector at deterministic clock), adds account and renders it in the grid.
   - Optional Display Name fallback: leaving `displayName` blank defaults to `issuer` (when set), `accountId` (when issuer blank), or `'Account'` (when both blank).
   - Mobile (`hasLiveQrScanner: true`) opens `QrScannerView` first, scans mocked QR URI into review form, AND tests clicking **"Enter key manually"** fallback; tests camera permission `'denied'` notice.
   - Validates weak secret advisory (`< 10 bytes`) and invalid Base32 error naming the bad character.
3. **`account-grid-and-code.test.tsx`:**
   - Verifies brand tiles render matched brand `backgroundColor`, `foregroundColor`, offline `<svg>`, `displayName`, and `accountId` (e.g., Gmail, GitHub, unknown monogram fallback).
   - Verifies search filtering and sort switching (`displayName`, `issuer`, `createdAt`).
   - Clicks tile → opens `CodeDetailModal` → verifies exact RFC TOTP code, countdown bar `aria-valuenow`, urgency transitions (`normal` → `warning` at 8s → `critical` at 4s), deterministic clock rollover updating OTP code, and Copy Code invoking `platform.clipboard.copySensitive`.
   - Clicks the pen icon (`edit-display-name-button`) next to Display Name in `CodeDetailModal` → verifies inline input appears while OTP remains visible → verifies Cancel / `Escape` discards changes without closing modal, and Save / `Enter` persists the new `displayName` to the modal header, grid tile, and vault.
   - Verifies HOTP account shows **Generate Next Code**, increments counter, and generates the next RFC 4226 vector (`755224` → `287082`).
4. **`export-import-conflicts.test.tsx`:**
   - Export: rejects short/mismatched passphrases, saves `.ewa` file via `platform.fileIO.saveFile`, verifies exported bytes contain zero plaintext secrets.
   - Import: wrong passphrase displays error with retry/cancel; cancel leaves vault untouched; retrying with right passphrase decrypts; non-conflicting import adds without overwriting existing; conflicts test `Keep Both` producing `(2)` and `(3)`, `Overwrite` replacing in-place, and `Skip` preserving existing.
5. **`delete-and-applock.test.tsx`:**
   - Double-confirmation delete via Hamburger Menu: canceling at Step 1 preserves account, canceling at Step 2 preserves account, checking confirmation box and clicking **Permanently Delete** removes account from grid.
   - App Lock: setting PIN, clicking **Lock Vault Now** clears all account tiles/names from DOM, wrong PIN is rejected, correct PIN unlocks and restores accounts; biometric unlock succeeds when enabled; Wipe All Local Data clears vault and secureStorage.
6. **`theme-and-accessibility.test.tsx`:**
   - Light / Dark / System theme toggling updates `document.documentElement.dataset.theme`, persists to `platform.secureStorage`, and survives remount.
   - Dialogs close on `Escape` and expose `role="dialog"` + `aria-modal="true"`.

### 5.2 Playwright Web E2E & Accessibility Tests (`e2e/web/`)
Run across both `desktop-chromium` (`1280×800`) and `mobile-chromium` (`Pixel 7`) projects:

1. **`smoke.spec.ts`:** Existing check updated as needed — zero console errors, zero page errors, zero external network requests, CSS applied.
2. **`add-and-view.spec.ts`:**
   - Desktop (`/?mode=desktop&clock=59000`): clicks `+ Add Account`, verifies direct manual entry form, leaves `Display Name` blank while entering issuer `GitHub`, accountId `alice@acme.io`, and secret `GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ` (RFC 6238 SHA-1 secret), sees live code preview, adds account, verifies GitHub brand tile defaults its display name to `"GitHub"` (`#181717`, icon, displayName, accountId), clicks tile, verifies code & countdown, advances clock via `window.__EWA_TEST__.advanceClock(30_000)`, verifies OTP rolls over to next code, clicks Copy Code and verifies `getLastCopiedText()`, then clicks the pen icon (`edit-display-name-button`) next to `"GitHub"`, types `"GitHub Work"` into the inline input while OTP stays visible, presses `Enter` (or clicks Save), and verifies both the modal header and grid tile update to `"GitHub Work"`.
   - Mobile (`/?mode=mobile&clock=59000`): clicks `+ Add Account`, verifies QR Scanner view appears first, mocks QR scan result via `setNextQrScanResult('otpauth://totp/Gmail:alice@gmail.com?secret=JBSWY3DPEHPK3PXP&issuer=Gmail')`, completes scan → preview → Add, and verifies manual fallback path (`Enter key manually`).
3. **`export-import-conflicts.spec.ts`:**
   - Adds 2 accounts, opens Hamburger Menu → Export Credentials → enters passphrase & confirms → saves `.ewa` → asserts `getLastSavedFile()` bytes contain **zero** plaintext secrets/displayNames/accountIds.
   - Deletes 1 account, opens Import Accounts with saved `.ewa`:
     - Enters wrong passphrase → asserts error banner + Retry/Cancel works.
     - Retries with correct passphrase → sees 1 non-conflicting + 1 conflict → chooses **Keep Both** → confirms `"GitHub (2)"` appears alongside `"GitHub"` and deleted account is restored.
     - Re-imports choosing **Keep Both** again → confirms `"GitHub (3)"`.
     - Re-imports choosing **Overwrite** → confirms account is overwritten without creating a duplicate.
4. **`delete-and-security.spec.ts`:**
   - Opens Hamburger Menu → Delete Accounts → cancels at Step 1 (account remains) → retries & cancels at Step 2 (account remains) → retries, checks checkbox, confirms Permanently Delete (account removed).
   - Opens Security & App Lock → sets PIN → clicks Lock Vault Now → verifies zero account names in DOM → wrong PIN fails → correct PIN unlocks.
   - Toggles Light Mode and Dark Mode → verifies `data-theme` attribute and background color change cleanly.
5. **`accessibility.spec.ts`:**
   - Uses `@axe-core/playwright` (`new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze()`) and asserts **`violations.length === 0`** in **both Light Mode (`?theme=light`) and Dark Mode (`?theme=dark`)** across:
     - Empty State
     - Populated Account Grid (including Gmail, GitHub, Outlook, Google, Snapchat, Wise, and fallback monogram tiles!)
     - Code Detail Modal
     - Add Account Manual Form with Live Preview
     - Hamburger Menu Drawer
     - Import Conflict Resolution Dialog
     - Delete Step 2 Confirmation Dialog

---

## 6. Verification Commands & Exit Criteria

The implementer **must** run every command below and confirm all exit with code `0`:

```bash
pnpm install
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
```

### Exit Criteria Checklist
- [ ] [`docs/DESIGN_SYSTEM.md`](../DESIGN_SYSTEM.md) tokens implemented identically in Light Mode and Dark Mode with `System` / `Light` / `Dark` switching.
- [ ] All 4 high-fidelity mockups (`docs/design/mocks/01..04.png`) reflected accurately in layout, visual hierarchy, brand tile styling, and responsive desktop/mobile behavior.
- [ ] All 5 PRD user journeys (Add Account desktop/mobile + live preview, Brand-colored Account Grid + Code Detail countdown, Encrypted `.ewa` Export, Non-destructive Import with wrong-passphrase retry/cancel & Overwrite / Keep Both `(2)`/`(3)`, Double-Confirmation Delete via Hamburger Menu) + Optional App Lock implemented and tested.
- [ ] Argon2id runs in a Vite Web Worker in `apps/client`, and production `pnpm build` strips `test-bridge.ts` cleanly.
- [ ] Zero ESLint architectural boundary violations (no Electron, Capacitor, Node `fs`, or `localStorage` in `packages/ui`).
- [ ] Zero external network requests (CSP `connect-src 'none'`), zero console/page errors, and **zero Axe WCAG AA violations** in both Light and Dark modes across desktop and mobile Playwright runs.
- [ ] `docs/PROGRESS.md` updated: `M2` status set to `READY_FOR_REVIEW` with verified command output summary.
