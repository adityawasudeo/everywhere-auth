# Milestone M4 Specification: Mobile App (`apps/mobile` — Capacitor iOS & Android)

**Status:** `SPEC_READY`  
**Owner (Implementation):** Implementer Agent  
**Reviewer:** Neon  
**References:** [`docs/TECHNICAL_SCOPE.md`](../TECHNICAL_SCOPE.md) · [`docs/PRD.md`](../PRD.md) · [`docs/DESIGN_SYSTEM.md`](../DESIGN_SYSTEM.md) · [`AGENTS.md`](../../AGENTS.md)

---

## 1. Objective

Wrap the existing production web bundle (`apps/client/dist`) in a hardened, offline-first **Capacitor 7** mobile shell (`apps/mobile`, targeting **iOS** and **Android**) implementing the full `PlatformAdapter` contract:

1. **Capacitor Shell & Native Project Generation (`apps/mobile`):** Configure `capacitor.config.ts` (`appId: 'com.everywhereauth.mobile'`, `appName: 'Everywhere Auth'`, `webDir: '../client/dist'`, `server.androidScheme: 'https'`, `server.iosScheme: 'capacitor'`, `server.allowNavigation: []`), generate native `ios/` (**CocoaPods**, required by Google MLKit) and `android/` (Gradle) projects, populate native gradient-key app icons, and sync `apps/client/dist` cleanly.
2. **Lazy-Loaded Mobile Renderer Adapter (`apps/client/src/adapters/capacitor-adapter.ts`):** Implement `PlatformAdapter` over Capacitor 7 plugins + a minimal first-party `SensitiveClipboard` native bridge. Detect Capacitor natively in `apps/client/src/main.tsx` and dynamically `import('./adapters/capacitor-adapter.js')` **only** when running inside iOS/Android so Web and Electron bundles execute zero Capacitor plugin code. Enforce **zero** `@capacitor/*` imports in `packages/core`, `packages/platform`, or `packages/ui`.
3. **On-Device Live QR Scanner (PRD Journey 1):** Integrate `@capacitor-mlkit/barcode-scanning` (100% on-device Apple Vision / Google MLKit) with `checkPermission()` and `scanQrCode()` returning raw `otpauth://` payloads or `null` on cancel/denial, falling back gracefully to `ManualEntryForm`.
4. **Hardware-Backed Keychain / Keystore & Atomic Vault (`vault.enc`):**
   - Store the 256-bit VEK, PIN hash, lockout metadata, and auto-lock settings in hardware-backed OS secure storage (`@aparajita/capacitor-secure-storage@^7.1.0`) configured with key prefix `'ewa_'`, iCloud sync disabled (`setSynchronize(false)`), and `KeychainAccess.whenUnlockedThisDeviceOnly` on iOS + Android Keystore / EncryptedSharedPreferences.
   - Persist `vault.enc` in `Directory.LibraryNoCloud` (`@capacitor/filesystem@^7.1.0` — maps to iOS `Library/NoCloud` excluded from iCloud Backup and Android internal app files dir) using serialized atomic temp-file write + rename (`vault.enc.tmp` → `vault.enc`), strict 32 MiB cap, and fail-closed I/O error handling.
5. **Biometrics, Native File Share/Pick, Native Privacy Screen & Sensitive Clipboard:**
   - Face ID / Touch ID / Android `BiometricPrompt` via `@aparajita/capacitor-biometric-auth@^9.1.0`.
   - Native `.ewa` Export via `@capacitor/filesystem` (unique temp file in `Directory.Cache` → `@capacitor/share` native Share Sheet handling cancel cleanly → guaranteed `finally` temp-file deletion) and Import via `@capawesome/capacitor-file-picker@^7.2.0` (16 MiB cap, cancel → `null`).
   - **Zero-Dependency Native Privacy Screen** (replaces deprecated `@capacitor-community/privacy-screen`): `WindowManager.LayoutParams.FLAG_SECURE` in `MainActivity.java` (blocks screenshots, screen recordings, and Recents thumbnails before the first JS frame paints) + `UIVisualEffectView` blur overlay in `AppDelegate.swift` (`applicationWillResignActive` / `applicationDidBecomeActive`).
   - **First-Party `SensitiveClipboard` Native Plugin + SHA-256 Auto-Clear:**
     - **iOS (`SensitiveClipboardPlugin.swift`):** `UIPasteboard.general.setItems(..., options: [.localOnly: true, .expirationDate: ...])` — blocks iCloud Universal Clipboard handoff and enforces OS-level auto-expiration even if the app is backgrounded or terminated.
     - **Android (`SensitiveClipboardPlugin.java`):** `ClipDescription.EXTRA_IS_SENSITIVE = true` on Android 13+ (`API >= 33`) so copied OTP codes are masked in the system clipboard preview overlay, paired with JS SHA-256-verified 30s auto-clear (including foreground-resume expiration check).
6. **Non-Negotiable Mobile Security & Uninstall Cleanup (NFR 1 & NFR 2):**
   - **iOS Keychain Persistence Mitigation:** On native launch (`AppDelegate.swift`), check a non-backed-up `UserDefaults.standard` sentinel (`ewa_install_sentinel_v1`). If missing (fresh install or reinstall after app deletion), immediately purge all Keychain items for the app **before** WebView/vault initialization so deleted secrets can never survive uninstall. Also set `URLResourceValues.isExcludedFromBackup = true` on `.documentDirectory`, `.applicationSupportDirectory`, and `Library/NoCloud`.
   - **Android Backup & Network Mitigation:** In `AndroidManifest.xml`, strip `android.permission.INTERNET` using `tools:node="remove"` (enforcing NFR 1 zero-network at the Android OS level while `WebViewLocalServer` serves `https://localhost` offline), set `android:allowBackup="false"`, `android:fullBackupContent="false"`, `android:usesCleartextTraffic="false"`, and `android:dataExtractionRules="@xml/data_extraction_rules"` excluding all cloud-backup and device-transfer domains. Harden WebView settings in `MainActivity.java`.
   - **Safe-Area Mobile Polish:** Add `viewport-fit=cover` to `apps/client/index.html` and CSS `env(safe-area-inset-*)` padding on header/mobile sheets (resolves to `0px` on desktop/web with zero visual regression).
7. **Automated Unit Tests, Native Build Verification & Maestro E2E Flows:**
   - Vitest unit suite for `capacitor-adapter.ts` (`apps/client/test/capacitor-adapter.test.ts`).
   - Vitest native hardening & config parity suite (`apps/mobile/test/mobile-hardening.test.ts`).
   - Native iOS Simulator (`xcodebuild`) and Android Debug (`./gradlew assembleDebug`) build verification.
   - Maestro YAML E2E flows (`e2e/mobile/`) aligned to exact `packages/ui` labels + `e2e/mobile/README.md`.

### Explicitly Out of Scope (Do NOT Implement in M4)
- Multi-frame animated encrypted QR transfer (`qr-transfer.ts`) or `otpauth-migration://` bulk import — deferred to Milestone M5.
- Phase 2 Zero-Knowledge Sync client/server — deferred to Milestone M6.
- App Store / Google Play signing, Fastlane, or store release automation — deferred to Release/M5+.
- Modifying `packages/core` business logic or adding any `@capacitor/*` import to `packages/core`, `packages/platform`, or `packages/ui`. (Only safe-area CSS padding classes in `packages/ui/src/components/AppHeader.tsx` and `Modal.tsx` are permitted.)

---

## 2. Package Dependencies & Workspace Configuration Updates

> **CRITICAL MONOREPO RULE (`cap sync` Plugin Discovery):**  
> Capacitor CLI (`cap sync` / `cap copy`) runs inside `apps/mobile` and discovers native plugins **strictly by inspecting `apps/mobile/package.json`**! Therefore, all Capacitor runtime plugins **must** be declared with identical compatible Capacitor 7 versions in **BOTH** `apps/client/package.json` (for Vite/TS bundling of `capacitor-adapter.ts`) **AND** `apps/mobile/package.json` (for native iOS CocoaPods & Android Gradle linking).

### 2.1 Pinned Capacitor 7 Dependency Matrix

Use these exact Capacitor 7–compatible version ranges in **both** `apps/client/package.json` and `apps/mobile/package.json`:

| Package | Version | Purpose |
| :--- | :--- | :--- |
| `@capacitor/core` | `^7.4.0` | Capacitor 7 runtime bridge |
| `@capacitor/filesystem` | `^7.1.0` | Atomic `vault.enc` (`Directory.LibraryNoCloud` added in 7.1.0) & cache export temp file |
| `@capacitor/share` | `^7.0.0` | Native iOS Share Sheet / Android Share intent for `.ewa` export |
| `@capacitor/clipboard` | `^7.0.0` | Clipboard read/clear + fallback write |
| `@capacitor-mlkit/barcode-scanning` | `^7.3.0` | On-device QR scanning (Apple Vision / Google MLKit) |
| `@aparajita/capacitor-secure-storage` | `^7.1.0` | Hardware-backed iOS Keychain / Android Keystore (`7.x` = Cap 7) |
| `@aparajita/capacitor-biometric-auth` | `^9.1.0` | Face ID / Touch ID / Android BiometricPrompt (**`9.x` = Cap 7**; do NOT use `7.x`!) |
| `@capawesome/capacitor-file-picker` | `^7.2.0` | Native document picker for `.ewa` import |

*(Do **NOT** install `@capacitor-community/privacy-screen` — it is in maintenance mode and its `7.x` targets Capacitor 8. Privacy Screen is implemented natively in `MainActivity.java` and `AppDelegate.swift` with zero third-party dependencies.)*

### 2.2 `apps/client/package.json`
Add the 8 Capacitor packages above to `dependencies`, and add `"vitest": "^3.1.0"` to `devDependencies` (or keep using workspace vitest — adding `"vitest": "^3.1.0"` explicitly in `devDependencies` matches `apps/desktop/package.json`). Update `"test"` script from `"vitest run --passWithNoTests"` to `"vitest run"`.

### 2.3 `apps/mobile/package.json`
Replace the M0 placeholder with:
```json
{
  "name": "@everywhere-auth/mobile",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "node scripts/sync.mjs --copy-only",
    "cap:sync": "node scripts/sync.mjs",
    "icons": "node scripts/generate-icons.mjs",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "ios:open": "cap open ios",
    "android:open": "cap open android",
    "ios:build:sim": "xcodebuild -workspace ios/App/App.xcworkspace -scheme App -configuration Debug -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build",
    "android:build:debug": "cd android && ./gradlew assembleDebug"
  },
  "dependencies": {
    "@aparajita/capacitor-biometric-auth": "^9.1.0",
    "@aparajita/capacitor-secure-storage": "^7.1.0",
    "@capacitor-mlkit/barcode-scanning": "^7.3.0",
    "@capacitor/android": "^7.4.0",
    "@capacitor/clipboard": "^7.0.0",
    "@capacitor/core": "^7.4.0",
    "@capacitor/filesystem": "^7.1.0",
    "@capacitor/ios": "^7.4.0",
    "@capacitor/share": "^7.0.0",
    "@capawesome/capacitor-file-picker": "^7.2.0"
  },
  "devDependencies": {
    "@capacitor/cli": "^7.4.0",
    "@everywhere-auth/client": "workspace:*",
    "@types/node": "^22.15.0",
    "typescript": "^5.8.0",
    "vitest": "^3.1.0"
  }
}
```
> **Why `build` uses `--copy-only` (`cap copy`) while `cap:sync` runs full `cap sync`:**  
> `turbo run build` runs `apps/mobile#build` on every OS (including Linux/Windows CI and sandboxed local shells without network access to CocoaPods). `cap copy` copies `apps/client/dist` into `ios/App/App/public` and `android/app/src/main/assets/public` **100% offline in < 1 second**, while `pnpm --filter @everywhere-auth/mobile cap:sync` runs full `cap sync` (updating native CocoaPods + Gradle plugin bindings) whenever native plugins change. Listing `"@everywhere-auth/client": "workspace:*"` in `devDependencies` guarantees Turborepo builds `apps/client/dist` before `apps/mobile#build`.

### 2.4 Workspace Config Files (`.gitignore`, `.prettierignore`, `eslint.config.mjs`, `turbo.json`, `apps/client/tsconfig.json`)

1. **`.gitignore`:** Keep existing entries and add:
   ```gitignore
   apps/mobile/ios/App/App/public/
   apps/mobile/ios/App/Pods/
   apps/mobile/ios/DerivedData/
   apps/mobile/android/.gradle/
   apps/mobile/android/app/build/
   apps/mobile/android/app/src/main/assets/public/
   apps/mobile/android/build/
   apps/mobile/android/local.properties
   ```
   *(Commit `apps/mobile/ios/` and `apps/mobile/android/` source, manifests, Xcode project, Podfile/Podfile.lock, Gradle files, icons, and native plugins; ignore generated `public/` web copies, `Pods/`, `DerivedData/`, `.gradle/`, `build/`, and `local.properties`.)*

2. **`.prettierignore`:** Add:
   ```gitignore
   apps/mobile/ios
   apps/mobile/android
   ```

3. **`eslint.config.mjs`:**
   - Add `'apps/mobile/ios/**'` and `'apps/mobile/android/**'` to top-level `ignores`.
   - Add a Node globals block for `apps/mobile/**/*.{ts,mts,mjs,js}` (matching `apps/desktop/**/*.{ts,mts,mjs,js}`):
     ```js
     {
       files: ['apps/mobile/**/*.{ts,mts,mjs,js}'],
       languageOptions: {
         globals: {
           ...globals.es2022,
           ...globals.node,
         },
       },
     },
     ```
   - Keep **all** existing boundary rules for `packages/core`, `packages/platform`, `packages/ui`, and `apps/client/src` strictly intact. (Note: `apps/client/src` allows `@capacitor/*` imports, while `packages/*` forbid `@capacitor/*`.)

4. **`apps/client/tsconfig.json`:** Update `"include"` to `["src", "test", "vite.config.ts", "vitest.config.ts"]`.

5. **`turbo.json`:** Keep `"outputs": ["dist/**", "client-dist/**"]` and add an override for `"@everywhere-auth/mobile#build"` with `"cache": false` (or include `"ios/App/App/public/**"`, `"android/app/src/main/assets/public/**"`) so synced web bundles never go stale when `apps/client/dist` changes. Using:
   ```json
   "@everywhere-auth/mobile#build": {
     "dependsOn": ["^build"],
     "cache": false
   }
   ```
   is clean and guarantees `ios/.../public` and `android/.../public` always match the latest `apps/client/dist`.

---

## 3. Exact Files to Create or Modify

```text
.gitignore                                                      # Modify: ignore Capacitor public/, Pods/, DerivedData/, Gradle build/, local.properties
.prettierignore                                                 # Modify: ignore apps/mobile/ios and apps/mobile/android
eslint.config.mjs                                               # Modify: ignore native dirs; add Node globals for apps/mobile
turbo.json                                                      # Modify: add @everywhere-auth/mobile#build task config

packages/ui/src/components/
├── AppHeader.tsx                                               # Modify: add pt-[env(safe-area-inset-top)] for mobile status bar/notch clearance
└── Modal.tsx                                                   # Modify: add pb-[env(safe-area-inset-bottom)] on mobile sheet variant

apps/client/
├── package.json                                                # Modify: add Capacitor 7 runtime plugins + vitest
├── tsconfig.json                                               # Modify: include test and vitest.config.ts
├── vitest.config.ts                                            # Create: Vitest config for apps/client unit tests
├── index.html                                                  # Modify: add viewport-fit=cover (preserve strict CSP untouched)
├── src/
│   ├── adapters/
│   │   └── capacitor-adapter.ts                                # Create: full PlatformAdapter over Capacitor 7 plugins + SensitiveClipboard
│   └── main.tsx                                                # Modify: async bootstrap with lazy dynamic import of capacitor-adapter
└── test/
    └── capacitor-adapter.test.ts                               # Create: Vitest unit suite testing all 6 adapter surfaces & edge cases

apps/mobile/
├── package.json                                                # Modify: Capacitor 7 CLI, iOS, Android, all 8 plugins, Vitest, TypeScript
├── README.md                                                   # Modify: complete iOS & Android setup, build, simulator/emulator, and Maestro docs
├── tsconfig.json                                               # Create: extends ../../tsconfig.base.json (Node + ES2022)
├── vitest.config.ts                                            # Create: Vitest Node config
├── capacitor.config.ts                                         # Create: Capacitor 7 appId, appName, webDir, strict server/iOS/Android config
├── scripts/
│   ├── sync.mjs                                                # Create: verifies apps/client/dist (0 __EWA_TEST__) and runs cap copy / cap sync
│   └── generate-icons.mjs                                      # Create: resizes apps/desktop/build/icon.png via sips into iOS & Android icons
├── test/
│   └── mobile-hardening.test.ts                                # Create: verifies manifests, rules, native plugins, sentinel, plugin parity, Maestro YAML
├── ios/                                                        # Generated via `pnpm exec cap add ios --packagemanager CocoaPods` + hardened:
│   └── App/App/
│       ├── Info.plist                                          # Modify: camera/Face ID strings, NSAppTransportSecurity, ITSAppUsesNonExemptEncryption
│       ├── AppDelegate.swift                                   # Modify: ewa_install_sentinel_v1 Keychain purge, isExcludedFromBackup, Privacy Blur
│       ├── SensitiveClipboardPlugin.swift                      # Create: UIPasteboard localOnly + OS expirationDate plugin
│       ├── ViewController.swift                                # Create: CAPBridgeViewController subclass registering SensitiveClipboardPlugin
│       ├── Base.lproj/Main.storyboard                          # Modify: set initial view controller customClass="ViewController" customModule="App"
│       └── Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png # Populate: 1024x1024 gradient key icon
└── android/                                                    # Generated via `pnpm exec cap add android` + hardened:
    └── app/src/main/
        ├── AndroidManifest.xml                                 # Modify: tools:node="remove" INTERNET, allowBackup=false, dataExtractionRules, CAMERA, USE_BIOMETRIC, MLKit meta-data
        ├── res/
        │   ├── xml/data_extraction_rules.xml                   # Create: exclude all cloud-backup & device-transfer domains
        │   ├── xml/file_paths.xml                              # Verify/Modify: ensure <cache-path> allows FileProvider Share from Directory.Cache
        │   ├── values/ic_launcher_background.xml               # Create/Modify: #2563EB adaptive icon background
        │   └── mipmap-*/ic_launcher*.png                       # Populate: resized gradient key icons (mdpi..xxxhdpi)
        └── java/com/everywhereauth/mobile/
            ├── MainActivity.java                               # Modify: registerPlugin(SensitiveClipboardPlugin), FLAG_SECURE, WebView hardening
            └── SensitiveClipboardPlugin.java                   # Create: Android 13+ ClipDescription.EXTRA_IS_SENSITIVE plugin

e2e/mobile/
├── README.md                                                   # Create: Maestro CLI setup & execution guide for iOS Simulator & Android Emulator
├── 01-add-and-view.yaml                                        # Create: Journey 1 & 2 (QR fallback -> manual -> live preview -> Add -> Code Detail)
├── 02-export-import-conflicts.yaml                             # Create: Journey 3 & 4 (Export -> Import -> Conflict Keep Both (2))
└── 03-delete-and-applock.yaml                                  # Create: Journey 5 & Security (Double-confirm delete, PIN lock/unlock, Wipe)
```

---

## 4. Detailed Architecture & Module Specifications

### 4.1 Safe-Area Insets & Viewport (`apps/client/index.html`, `packages/ui`)

1. **`apps/client/index.html`:**
   Update ONLY the viewport meta tag (do **NOT** weaken or alter the CSP meta tag!):
   ```html
   <meta
     name="viewport"
     content="width=device-width, initial-scale=1.0, viewport-fit=cover"
   />
   ```
2. **`packages/ui/src/components/AppHeader.tsx`:**
   Add `pt-[env(safe-area-inset-top)]` to the `<header>` class list so the sticky bar clears iOS Dynamic Island / notch and Android 15 edge-to-edge status bars.
3. **`packages/ui/src/components/Modal.tsx`:**
   On the `variant === 'sheet'` panel, add `pb-[env(safe-area-inset-bottom)] sm:pb-0` so bottom-sheet action buttons clear the iOS home indicator / Android gesture bar.
   *(Both resolve to `0px` on desktop & Playwright web viewports, keeping all existing visual/Axe tests 100% unchanged.)*

---

### 4.2 Lazy Capacitor Runtime Bootstrap (`apps/client/src/main.tsx`)

Do **NOT** statically import `@capacitor/*` plugins in `main.tsx`! Check the global Capacitor runtime object injected by the native WebView (`window.Capacitor?.isNativePlatform?.() === true`), and dynamically `import('./adapters/capacitor-adapter.js')` **only** when running natively:

```ts
function isCapacitorNativeRuntime(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  const cap = (window as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  return typeof cap?.isNativePlatform === 'function' && cap.isNativePlatform() === true;
}

async function resolvePlatformAdapter(): Promise<PlatformAdapter> {
  if (testHarness) {
    return testHarness.adapter;
  }
  if (isElectronRuntime()) {
    return createElectronAdapter();
  }
  if (isCapacitorNativeRuntime()) {
    const { createCapacitorAdapter } = await import('./adapters/capacitor-adapter.js');
    return createCapacitorAdapter();
  }
  return createWebAdapter();
}
```
Render `<App />` inside an `async function bootstrap()` IIFE (with a clean fallback error banner if `resolvePlatformAdapter()` throws). This keeps `apps/client/dist` main chunk lean for Web & Electron and guarantees Vite splits Capacitor plugins into a lazy chunk loaded only on iOS/Android.

---

### 4.3 Mobile Renderer Adapter (`apps/client/src/adapters/capacitor-adapter.ts`)

Export:
- `isCapacitorNativeRuntime(): boolean` (checks `Capacitor.isNativePlatform()`)
- `createCapacitorAdapter(): PlatformAdapter` (binds real Capacitor 7 plugins + `registerPlugin<SensitiveClipboardPluginApi>('SensitiveClipboard')`)
- `createCapacitorAdapterWithPlugins(deps: CapacitorPluginDeps): PlatformAdapter` (pure DI factory for deterministic unit tests without brittle module-mock hoisting!)
- Pure exported helpers `bytesToBase64(bytes: Uint8Array): string`, `base64ToBytes(b64: string): Uint8Array`, `sanitizeExportFilename(filename: string): string`

#### Constants & Guards
```ts
export const MAX_VAULT_BYTES = 32 * 1024 * 1024; // 32 MiB
export const MAX_EXPORT_FILE_BYTES = 16 * 1024 * 1024; // 16 MiB
export const MAX_SECRET_VALUE_BYTES = 64 * 1024; // 64 KiB
export const SECRET_KEY_RE = /^[a-zA-Z0-9._-]{1,64}$/;
export const SECURE_STORAGE_PREFIX = 'ewa_';
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const DEFAULT_CLIPBOARD_CLEAR_MS = 30_000;
```

#### Chunked Base64 Encoding/Decoding (No Call-Stack Overflow!)
Never use `String.fromCharCode(...bytes)` — it throws `RangeError: Maximum call stack size exceeded` on files larger than ~64 KiB! Encode in `0x8000` (32 KiB) chunks via `btoa` and decode via `atob` into a `Uint8Array` (validating non-empty base64 string).

#### 1. `capabilities`
```ts
capabilities: {
  platform: deps.getPlatform() === 'ios' ? 'ios' : 'android',
  hasLiveQrScanner: true,
  hasBiometrics: true, // VaultContext refines live availability via biometrics.isAvailable()
  supportsClipboardAutoClear: true,
}
```

#### 2. `secureStorage` (`@aparajita/capacitor-secure-storage@^7.1.0`)
- Validate every `key`: must match `SECRET_KEY_RE` and must NOT be in `RESERVED_KEYS` (throw `Error('Invalid secure storage key')`).
- On `setSecret(key, value)`: enforce UTF-8 byte length `<= MAX_SECRET_VALUE_BYTES`.
- **One-time Configuration Serialization:**
  Maintain `let configPromise: Promise<void> | null = null`. On every method call, `await ensureConfigured()`:
  ```ts
  async function ensureConfigured(): Promise<void> {
    if (!configPromise) {
      configPromise = (async () => {
        await deps.secureStorage.setKeyPrefix(SECURE_STORAGE_PREFIX);
        await deps.secureStorage.setSynchronize(false);
        if (deps.getPlatform() === 'ios') {
          await deps.secureStorage.setDefaultKeychainAccess(
            deps.keychainAccessWhenUnlockedThisDeviceOnly
          );
        }
      })().catch((err) => {
        configPromise = null; // Allow retry on transient failure
        throw err;
      });
    }
    return configPromise;
  }
  ```
  *(Note: The `@aparajita/capacitor-secure-storage@7` methods are positional: `setKeyPrefix(prefix)`, `setSynchronize(false)`, `setDefaultKeychainAccess(KeychainAccess.whenUnlockedThisDeviceOnly)`, `get(key)`, `set(key, value)`, `remove(key)`, `clear()`.)*
- `getSecret(key)`: `const raw = await deps.secureStorage.get(key); return typeof raw === 'string' ? raw : null;` (catch missing-key errors if any and return `null`, rethrow unexpected errors).
- `setSecret(key, value)`: `await deps.secureStorage.set(key, value);`
- `deleteSecret(key)`: call `deps.secureStorage.remove(key)`, ignoring missing-key errors.
- `clearAll()`: `await deps.secureStorage.clear();`

#### 3. `vaultStorage` (`@capacitor/filesystem@^7.1.0`)
- Directory: `Directory.LibraryNoCloud` (`'LIBRARY_NO_CLOUD'` — iOS `Library/NoCloud` excluded from iCloud Backup; Android app-private internal files dir).
- Files: `VAULT_FILE = 'vault.enc'`, `VAULT_TMP_FILE = 'vault.enc.tmp'`.
- **Serialized Queue:** Wrap `readEncryptedVault`, `writeEncryptedVault`, and `deleteVault` in a promise chain (`queue = queue.then(op, op)`) so concurrent mutations never race on `vault.enc.tmp`.
- **`isNotFoundError(err: unknown): boolean`:** Returns `true` only when `err` message matches `/does not exist|no such file|enoent|file not found|not found/i`.
- **`readEncryptedVault()`:**
  - Calls `deps.filesystem.readFile({ path: VAULT_FILE, directory })` (NO `encoding` option → Capacitor returns raw base64 string).
  - If it throws an `isNotFoundError(err)`, return `null`.
  - **Fail Closed:** If it throws ANY other error (permission/I/O/corruption), **rethrow**! Never return `null` on I/O failure or `VaultService` would think no vault exists!
  - Decode base64 to `Uint8Array`; if `bytes.byteLength > MAX_VAULT_BYTES`, throw `Error('Encrypted vault exceeds maximum allowed size (32 MiB)')`.
- **`writeEncryptedVault(data: Uint8Array)`:**
  - Enforce `data.byteLength <= MAX_VAULT_BYTES`.
  - Encode `data` to base64.
  - Write `VAULT_TMP_FILE` with `deps.filesystem.writeFile({ path: VAULT_TMP_FILE, data: b64, directory })` (omit `encoding`).
  - Atomically replace via `deps.filesystem.rename({ from: VAULT_TMP_FILE, to: VAULT_FILE, directory })`.
  - On any failure after writing tmp, best-effort `deps.filesystem.deleteFile({ path: VAULT_TMP_FILE, directory }).catch(() => undefined)` and rethrow.
- **`deleteVault()`:**
  - Delete `VAULT_FILE` and `VAULT_TMP_FILE`, ignoring `isNotFoundError`, rethrowing unexpected errors.

#### 4. `fileIO` (`@capacitor/filesystem` + `@capacitor/share` + `@capawesome/capacitor-file-picker`)
- **`sanitizeExportFilename(filename: string): string`:**
  - Take basename after last `/` or `\`, strip null bytes and unsafe characters (keep `[a-zA-Z0-9._-]`, replace others with `_`), strip leading dots, enforce max 128 chars, fallback to `'everywhere-auth-backup.ewa'`.
- **`saveFile(filename, data, _mimeType): Promise<boolean>`:**
  - Enforce `data.byteLength <= MAX_EXPORT_FILE_BYTES`.
  - Build unique temp cache path: `const tempPath = \`ewa-export-${deps.clock.now()}-${Math.random().toString(36).slice(2, 8)}-${sanitizeExportFilename(filename)}\`;`
  - Write base64 to `Directory.Cache` (`path: tempPath`).
  - Resolve URI via `const { uri } = await deps.filesystem.getUri({ path: tempPath, directory: Directory.Cache })`.
  - Call `await deps.share.share({ title: 'Save Encrypted Backup', url: uri, dialogTitle: 'Save Encrypted Backup' })`.
  - **Cancel Handling:** Catch errors whose message matches `/cancel|abort/i` → return `false` cleanly (matching M3 Electron's cancel behavior so `ExportModal` stays open without showing a false error!). Rethrow genuine errors.
  - **`finally` Cleanup:** Always execute `await deps.filesystem.deleteFile({ path: tempPath, directory: Directory.Cache }).catch(() => undefined)` so unencrypted/cache copies never linger on disk.
- **`pickFile(_extensions): Promise<PickedFile | null>`:**
  - Call `deps.filePicker.pickFiles({ limit: 1, readData: true })`.
  - **Cancel Handling:** Catch errors matching `/cancel|abort/i` → return `null`.
  - If `!result.files || result.files.length === 0`, return `null`.
  - Check `typeof file.size === 'number' && file.size > MAX_EXPORT_FILE_BYTES` BEFORE decoding → throw `Error('Selected backup file exceeds the 16 MiB size limit.')`.
  - Require non-empty string `file.data`; decode base64 to `Uint8Array`; also verify `bytes.byteLength <= MAX_EXPORT_FILE_BYTES`.
  - Return `{ name: file.name || 'backup.ewa', data: bytes }`.

#### 5. `camera` (`@capacitor-mlkit/barcode-scanning@^7.3.0`)
- **`mapCameraPermission(status: string | undefined): CameraPermissionStatus`:**
  - `'granted'` or `'limited'` → `'granted'`
  - `'denied'` → `'denied'`
  - everything else (`'prompt'`, `'prompt-with-rationale'`, `undefined`) → `'prompt'`
- **`checkPermission()`:** Calls `deps.barcodeScanner.checkPermissions()` → returns `mapCameraPermission(res.camera)`.
- **`scanQrCode()`:**
  1. Check permission via `checkPermissions()`; if not `'granted'`/`'limited'`, call `requestPermissions()`. If still not granted, return `null`.
  2. Call `deps.barcodeScanner.scan({ formats: [deps.qrBarcodeFormat] })`.
  3. Catch user-cancel rejections (`/cancel/i`) → return `null`.
  4. Return `result.barcodes[0]?.rawValue ?? result.barcodes[0]?.displayValue ?? null`.

#### 6. `clipboard` (Native `SensitiveClipboard` + `@capacitor/clipboard` + SHA-256 Auto-Clear)
- Clamp `autoClearMs` to `[1_000, 300_000]` (default `30_000`, handle non-finite).
- Hash `text` with `crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))` into hex (never retain plaintext OTP in module state!).
- Write clipboard:
  - If `deps.sensitiveClipboard` is available, call `await deps.sensitiveClipboard.copySensitive({ text, autoClearMs: clampedMs })` (iOS sets `localOnly: true` + OS `expirationDate`; Android 13+ sets `EXTRA_IS_SENSITIVE = true`).
  - Fall back to `await deps.clipboard.write({ string: text })` if the native plugin is unavailable/throws `UNIMPLEMENTED`.
- Schedule JS SHA-256-verified auto-clear (`setTimeout` for `clampedMs`) and track `clearAtMs = deps.clock.now() + clampedMs`:
  - `clearIfOwned()`: reads `const { value } = await deps.clipboard.read()`, computes SHA-256 of `value`, and clears (`deps.clipboard.write({ string: '' })`) **only** if `currentHash === expectedHash` (never wipes newer text the user copied!).
  - Attach a `document.addEventListener('visibilitychange', ...)` listener (guarded by `typeof document !== 'undefined'`): when `document.visibilityState === 'visible'` and `expectedHash !== null && deps.clock.now() >= clearAtMs`, trigger `void clearIfOwned()` immediately (handles suspended JS timers when the user switches back from another app!). Do **NOT** clear immediately on backgrounding, because the user backgrounds the authenticator to paste the OTP into their browser/app.

#### 7. `biometrics` (`@aparajita/capacitor-biometric-auth@^9.1.0`)
- `isAvailable()`: calls `deps.biometricAuth.checkBiometry()` → returns `Boolean(result.isAvailable)` (catch any error → `false`).
- `authenticate(reason)`: calls `deps.biometricAuth.authenticate({ reason, cancelTitle: 'Use PIN', iosFallbackTitle: 'Use PIN', androidTitle: 'Unlock Everywhere Auth', androidSubtitle: reason, allowDeviceCredential: false })` → returns `true` on resolve, `false` on any rejection.

---

### 4.4 Capacitor Configuration (`apps/mobile/capacitor.config.ts`)

```ts
import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.everywhereauth.mobile',
  appName: 'Everywhere Auth',
  webDir: '../client/dist',
  server: {
    androidScheme: 'https',
    iosScheme: 'capacitor',
    allowNavigation: [],
  },
  ios: {
    contentInset: 'never',
    scrollEnabled: true,
  },
  android: {
    allowMixedContent: false,
    captureInput: false,
    webContentsDebuggingEnabled: false,
  },
};

export default config;
```

---

### 4.5 Native iOS Project & Hardening (`apps/mobile/ios/`)

Generate iOS explicitly with **CocoaPods** (required because Google distributes MLKit iOS binaries via CocoaPods, not official SwiftPM):
```bash
cd apps/mobile && pnpm exec cap add ios --packagemanager CocoaPods
```

#### 1. `ios/App/App/Info.plist`
Ensure these exact keys are present inside the root `<dict>`:
- `NSCameraUsageDescription`: `"Everywhere Auth uses the camera exclusively on-device to scan 2FA QR codes."`
- `NSFaceIDUsageDescription`: `"Everywhere Auth uses Face ID to unlock your encrypted 2FA vault."`
- `ITSAppUsesNonExemptEncryption`: `<false/>`
- `NSAppTransportSecurity`:
  ```xml
  <key>NSAppTransportSecurity</key>
  <dict>
      <key>NSAllowsArbitraryLoads</key>
      <false/>
      <key>NSAllowsLocalNetworking</key>
      <false/>
  </dict>
  ```

#### 2. `ios/App/App/AppDelegate.swift` (NFR 2 Clean Uninstall, iCloud Backup Exclusion & Native Privacy Blur)
Implement all three native security controls in `AppDelegate.swift`:
1. **`purgeKeychainOnFreshInstall()`** (called at the very top of `application(_:didFinishLaunchingWithOptions:)` BEFORE returning):
   ```swift
   private static let installSentinelKey = "ewa_install_sentinel_v1"
   private var privacyBlurView: UIVisualEffectView?

   private func purgeKeychainOnFreshInstall() {
       let defaults = UserDefaults.standard
       guard !defaults.bool(forKey: Self.installSentinelKey) else { return }

       // Fresh install or reinstall after app deletion: purge any leftover Keychain items
       // so secrets from a previous installation can never survive uninstall (NFR 2).
       let secClasses: [CFString] = [
           kSecClassGenericPassword,
           kSecClassInternetPassword,
           kSecClassCertificate,
           kSecClassKey,
           kSecClassIdentity,
       ]
       for secClass in secClasses {
           let query: [String: Any] = [kSecClass as String: secClass]
           SecItemDelete(query as CFDictionary)
       }
       defaults.set(true, forKey: Self.installSentinelKey)
   }
   ```
2. **`excludeAppDataFromBackup()`** (called in `application(_:didFinishLaunchingWithOptions:)`):
   ```swift
   private func excludeAppDataFromBackup() {
       let fm = FileManager.default
       var urls: [URL] = []
       if let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first {
           urls.append(docs)
       }
       if let appSupport = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
           urls.append(appSupport)
       }
       if let library = fm.urls(for: .libraryDirectory, in: .userDomainMask).first {
           let noCloud = library.appendingPathComponent("NoCloud", isDirectory: true)
           try? fm.createDirectory(at: noCloud, withIntermediateDirectories: true)
           urls.append(noCloud)
       }
       for var url in urls {
           var values = URLResourceValues()
           values.isExcludedFromBackup = true
           try? url.setResourceValues(values)
       }
   }
   ```
3. **Native Privacy Screen Blur (`applicationWillResignActive` / `applicationDidBecomeActive`):**
   ```swift
   func applicationWillResignActive(_ application: UIApplication) {
       guard privacyBlurView == nil, let window = self.window else { return }
       let blurView = UIVisualEffectView(effect: UIBlurEffect(style: .systemMaterial))
       blurView.frame = window.bounds
       blurView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
       window.addSubview(blurView)
       privacyBlurView = blurView
   }

   func applicationDidBecomeActive(_ application: UIApplication) {
       privacyBlurView?.removeFromSuperview()
       privacyBlurView = nil
   }
   ```

#### 3. `ios/App/App/SensitiveClipboardPlugin.swift` & `ios/App/App/ViewController.swift`
Create two small Swift files and add both to the Xcode `App` target in `ios/App/App.xcodeproj/project.pbxproj` (ensure `xcodebuild` compiles them cleanly!):

- **`SensitiveClipboardPlugin.swift`:**
  ```swift
  import Capacitor
  import UIKit
  import UniformTypeIdentifiers

  @objc(SensitiveClipboardPlugin)
  public class SensitiveClipboardPlugin: CAPPlugin, CAPBridgedPlugin {
      public let identifier = "SensitiveClipboardPlugin"
      public let jsName = "SensitiveClipboard"
      public let pluginMethods: [CAPPluginMethod] = [
          CAPPluginMethod(name: "copySensitive", returnType: CAPPluginReturnPromise)
      ]

      @objc func copySensitive(_ call: CAPPluginCall) {
          guard let text = call.getString("text") else {
              call.reject("Missing text parameter")
              return
          }
          let rawMs = call.getInt("autoClearMs") ?? 30_000
          let clampedMs = min(300_000, max(1_000, rawMs))
          let expirationDate = Date().addingTimeInterval(Double(clampedMs) / 1000.0)

          DispatchQueue.main.async {
              let item: [String: Any] = [UTType.utf8PlainText.identifier: text]
              UIPasteboard.general.setItems(
                  [item],
                  options: [
                      .localOnly: true,
                      .expirationDate: expirationDate,
                  ]
              )
              call.resolve()
          }
      }
  }
  ```
- **`ViewController.swift`:**
  ```swift
  import Capacitor

  class ViewController: CAPBridgeViewController {
      override open func capacitorDidLoad() {
          bridge?.registerPluginInstance(SensitiveClipboardPlugin())
      }
  }
  ```
- Update `ios/App/App/Base.lproj/Main.storyboard` so the initial view controller uses `customClass="ViewController" customModule="App" customModuleProvider="target"` (instead of `CAPBridgeViewController`).

> **Note on adding Swift files to `project.pbxproj`:** Make sure both `SensitiveClipboardPlugin.swift` and `ViewController.swift` are registered in `PBXFileReference`, `PBXBuildFile`, the `App` `PBXGroup`, and the `App` target's `PBXSourcesBuildPhase` so `xcodebuild` actually compiles and links them! Verify with `ios:build:sim`.

---

### 4.6 Native Android Project & Hardening (`apps/mobile/android/`)

Generate Android via:
```bash
cd apps/mobile && pnpm exec cap add android
```

#### 1. `android/app/src/main/AndroidManifest.xml`
- Add `xmlns:tools="http://schemas.android.com/tools"` on `<manifest>`.
- **Strip `INTERNET` permission (NFR 1 OS-Level Zero-Network Enforcement):**
  ```xml
  <uses-permission android:name="android.permission.INTERNET" tools:node="remove" />
  <uses-permission android:name="android.permission.CAMERA" />
  <uses-permission android:name="android.permission.USE_BIOMETRIC" />
  ```
  *(Capacitor's `WebViewLocalServer` intercepts `https://localhost` inside the APK asset handler and works 100% offline without the `INTERNET` permission!)*
- On `<application>`, set:
  - `android:allowBackup="false"`
  - `android:fullBackupContent="false"`
  - `android:dataExtractionRules="@xml/data_extraction_rules"`
  - `android:usesCleartextTraffic="false"`
- Inside `<application>`, declare the MLKit barcode scanner dependency metadata:
  ```xml
  <meta-data
      android:name="com.google.mlkit.vision.DEPENDENCIES"
      android:value="barcode_ui" />
  ```
- Verify the `<provider android:name="androidx.core.content.FileProvider" ...>` entry points to `@xml/file_paths` and that `res/xml/file_paths.xml` includes `<cache-path name="my_cache_images" path="." />` so `@capacitor/share` can share `.ewa` temp files written to `Directory.Cache`.

#### 2. `android/app/src/main/res/xml/data_extraction_rules.xml`
```xml
<?xml version="1.0" encoding="utf-8"?>
<data-extraction-rules>
  <cloud-backup>
    <exclude domain="root" path="." />
    <exclude domain="file" path="." />
    <exclude domain="database" path="." />
    <exclude domain="sharedpref" path="." />
    <exclude domain="external" path="." />
  </cloud-backup>
  <device-transfer>
    <exclude domain="root" path="." />
    <exclude domain="file" path="." />
    <exclude domain="database" path="." />
    <exclude domain="sharedpref" path="." />
    <exclude domain="external" path="." />
  </device-transfer>
</data-extraction-rules>
```

#### 3. `android/app/src/main/java/com/everywhereauth/mobile/SensitiveClipboardPlugin.java`
```java
package com.everywhereauth.mobile;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Build;
import android.os.PersistableBundle;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "SensitiveClipboard")
public class SensitiveClipboardPlugin extends Plugin {

    @PluginMethod
    public void copySensitive(PluginCall call) {
        String text = call.getString("text");
        if (text == null) {
            call.reject("Missing text parameter");
            return;
        }

        ClipboardManager clipboard = (ClipboardManager) getContext()
            .getSystemService(Context.CLIPBOARD_SERVICE);
        if (clipboard == null) {
            call.reject("Clipboard service unavailable");
            return;
        }

        ClipData clip = ClipData.newPlainText("Everywhere Auth OTP", text);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            PersistableBundle extras = new PersistableBundle();
            extras.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true);
            clip.getDescription().setExtras(extras);
        }

        clipboard.setPrimaryClip(clip);
        call.resolve();
    }
}
```

#### 4. `android/app/src/main/java/com/everywhereauth/mobile/MainActivity.java`
```java
package com.everywhereauth.mobile;

import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(SensitiveClipboardPlugin.class);
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
    }

    @Override
    public void onStart() {
        super.onStart();
        if (this.bridge != null) {
            WebView webView = this.bridge.getWebView();
            if (webView != null) {
                WebSettings settings = webView.getSettings();
                settings.setAllowFileAccess(false);
                settings.setAllowContentAccess(false);
                settings.setGeolocationEnabled(false);
                settings.setSaveFormData(false);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    settings.setSafeBrowsingEnabled(true);
                }
            }
        }
    }
}
```

---

### 4.7 Scripts (`apps/mobile/scripts/sync.mjs` & `generate-icons.mjs`)

1. **`apps/mobile/scripts/sync.mjs`:**
   - Resolves `apps/client/dist/index.html` and verifies it exists (throws clear error directing to `pnpm --filter @everywhere-auth/client build` if missing).
   - Scans `apps/client/dist/assets/*.js` to assert **zero** occurrences of `__EWA_TEST__` (defense-in-depth so E2E test harness code can never ship into native mobile apps!).
   - Accepts `--copy-only` CLI flag:
     - With `--copy-only`: runs `cap copy` via `spawnSync` (offline, fast, safe for `pnpm build` on all OSes and inside sandboxes). If `ios/` and `android/` exist, copies to both.
     - Without `--copy-only`: runs `cap sync` via `spawnSync` (copies web assets + updates native CocoaPods and Gradle plugins).
   - Exits with the child process exit code.

2. **`apps/mobile/scripts/generate-icons.mjs`:**
   - Uses `apps/desktop/build/icon.png` (1024×1024 gradient key icon) as the single source of truth.
   - Uses macOS `/usr/bin/sips` (zero extra npm dependencies, 100% offline!) to generate:
     - iOS: `ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png` (`1024×1024`)
     - Android:
       - `mipmap-mdpi`: `ic_launcher.png` & `ic_launcher_round.png` (`48×48`), `ic_launcher_foreground.png` (`108×108`)
       - `mipmap-hdpi`: `72×72`, foreground `162×162`
       - `mipmap-xhdpi`: `96×96`, foreground `216×216`
       - `mipmap-xxhdpi`: `144×144`, foreground `324×324`
       - `mipmap-xxxhdpi`: `192×192`, foreground `432×432`
   - Writes `android/app/src/main/res/values/ic_launcher_background.xml` with `#2563EB`.

---

## 5. Required Automated Tests

### 5.1 `apps/client/test/capacitor-adapter.test.ts` (Vitest)
Add `apps/client/vitest.config.ts` (`environment: 'node'`, `include: ['test/**/*.test.ts']`) and test `createCapacitorAdapterWithPlugins(...)` thoroughly:

1. **Capabilities & Platform Detection:** maps `'ios'` → `'ios'`, `'android'` → `'android'`, `hasLiveQrScanner: true`, `hasBiometrics: true`, `supportsClipboardAutoClear: true`.
2. **`secureStorage`:**
   - Calls `setKeyPrefix('ewa_')`, `setSynchronize(false)`, and on iOS `setDefaultKeychainAccess(KeychainAccess.whenUnlockedThisDeviceOnly)` exactly once even across concurrent `Promise.all([getSecret, getSecret, setSecret])` calls.
   - Retries configuration if first config attempt rejects transiently.
   - Validates keys: rejects `''`, `'../evil'`, `'__proto__'`, `'constructor'`, `'prototype'`, and keys > 64 chars.
   - Rejects values > 64 KiB UTF-8.
   - `getSecret` returns string value or `null`; `deleteSecret` ignores missing-key errors; `clearAll` calls `clear()`.
3. **`vaultStorage`:**
   - Uses `Directory.LibraryNoCloud`.
   - `readEncryptedVault()` returns `null` on not-found error (`ENOENT` / `File does not exist`), **rethrows** on non-not-found I/O error (fail closed!), and rejects payloads > 32 MiB.
   - `writeEncryptedVault()` writes base64 to `vault.enc.tmp` then renames to `vault.enc`; round-trips > 100 KiB binary payloads cleanly (verifying chunked base64 has no stack overflow); rejects > 32 MiB; cleans up `vault.enc.tmp` on rename failure.
   - Serializes concurrent `writeEncryptedVault` calls in order without interleaving.
   - `deleteVault()` removes both `vault.enc` and `vault.enc.tmp` (ignoring not-found).
4. **`fileIO`:**
   - `saveFile()` enforces 16 MiB limit, sanitizes traversal filenames (`../../evil.ewa` → safe basename), writes to `Directory.Cache`, calls `Share.share` with `uri`, returns `true` on success, returns `false` cleanly on `'Share canceled'` rejection, and **always** deletes the temp cache file even when `Share.share` throws!
   - `pickFile()` enforces 16 MiB limit (both pre-decode `file.size` and post-decode byte length), returns `null` cleanly on empty files or `'pickFiles canceled'` rejection, and decodes base64 bytes accurately.
5. **`camera`:**
   - `checkPermission()` maps `'granted'`/`'limited'` → `'granted'`, `'denied'` → `'denied'`, `'prompt'`/`'prompt-with-rationale'` → `'prompt'`.
   - `scanQrCode()` requests permission when `'prompt'`, returns `null` when denied or canceled, and returns scanned `otpauth://` string when granted.
6. **`clipboard`:**
   - Uses `SensitiveClipboard.copySensitive` when available and falls back to `Clipboard.write` when unimplemented.
   - Auto-clears after timeout when clipboard still matches SHA-256 hash; preserves clipboard if user copied something else; clamps `autoClearMs` to `[1_000, 300_000]`.
7. **`biometrics`:**
   - `isAvailable()` returns `true`/`false` and catches errors as `false`.
   - `authenticate()` returns `true` on resolve and `false` on cancel/error rejection.

### 5.2 `apps/mobile/test/mobile-hardening.test.ts` (Vitest)
Add `apps/mobile/vitest.config.ts` (`environment: 'node'`, `include: ['test/**/*.test.ts']`) and statically verify every native security & config invariant:

1. **Capacitor Config (`capacitor.config.ts`):** `appId === 'com.everywhereauth.mobile'`, `appName === 'Everywhere Auth'`, `webDir === '../client/dist'`, `server.allowNavigation` is `[]`, `android.allowMixedContent === false`, `android.webContentsDebuggingEnabled === false`.
2. **Plugin Parity (`apps/mobile/package.json` vs `apps/client/package.json`):** Asserts every Capacitor runtime plugin present in `apps/client/package.json` is also declared in `apps/mobile/package.json` with matching version range (prevents `cap sync` missing-plugin regressions!).
3. **Android Hardening:**
   - `AndroidManifest.xml` contains `android.permission.INTERNET` with `tools:node="remove"`, `android.permission.CAMERA`, `android.permission.USE_BIOMETRIC`, `android:allowBackup="false"`, `android:fullBackupContent="false"`, `android:usesCleartextTraffic="false"`, `android:dataExtractionRules="@xml/data_extraction_rules"`, and `com.google.mlkit.vision.DEPENDENCIES` (`barcode_ui`).
   - `res/xml/data_extraction_rules.xml` excludes `root`, `file`, `database`, `sharedpref`, and `external` in both `<cloud-backup>` and `<device-transfer>`.
   - `res/xml/file_paths.xml` includes `<cache-path`.
   - `MainActivity.java` registers `SensitiveClipboardPlugin.class`, sets `WindowManager.LayoutParams.FLAG_SECURE`, and disables `setAllowFileAccess(false)` & `setAllowContentAccess(false)`.
   - `SensitiveClipboardPlugin.java` sets `ClipDescription.EXTRA_IS_SENSITIVE`.
4. **iOS Hardening:**
   - `Info.plist` contains `NSCameraUsageDescription`, `NSFaceIDUsageDescription`, `NSAllowsArbitraryLoads` `<false/>`, `NSAllowsLocalNetworking` `<false/>`, and `ITSAppUsesNonExemptEncryption` `<false/>`.
   - `AppDelegate.swift` contains `ewa_install_sentinel_v1` Keychain purge (`SecItemDelete`), `isExcludedFromBackup = true`, and `UIVisualEffectView` privacy blur (`applicationWillResignActive` / `applicationDidBecomeActive`).
   - `SensitiveClipboardPlugin.swift` sets `.localOnly: true` and `.expirationDate`, and `ViewController.swift` registers `SensitiveClipboardPlugin()`.
   - `ios/App/App.xcodeproj/project.pbxproj` references both `SensitiveClipboardPlugin.swift` and `ViewController.swift`.
   - `ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png` exists and is non-empty.
5. **Maestro Flows (`e2e/mobile/*.yaml`):** Verify all 3 flow files exist, specify `appId: com.everywhereauth.mobile`, and contain non-empty valid Maestro flow sections (`---`).

### 5.3 Maestro E2E Flows (`e2e/mobile/`)
Author 3 accurate Maestro flows referencing the **exact** visible labels from `packages/ui`:
- **`e2e/mobile/01-add-and-view.yaml`:** `launchApp` → tap `"Add"` → assert `"Scan 2FA QR Code"` visible → tap `"Enter key manually"` → fill Service/Issuer (`"GitHub"`), Account ID (`"alice@example.com"`), Secret Key (`"JBSWY3DPEHPK3PXP"`) → assert `"Live Code Preview"` visible → tap `"Add Account"` → assert `"GitHub"` tile visible → tap `"GitHub"` → assert code detail modal visible → tap copy button.
- **`e2e/mobile/02-export-import-conflicts.yaml`:** Open menu (`"Open menu"`) → tap `"Export Credentials (.ewa)"` → enter passphrase + confirm → tap `"Encrypt & Download (.ewa)"` → dismiss/verify Share Sheet → open menu → tap `"Import Accounts (.ewa)"` → assert `"Choose Backup File (.ewa)"` visible.
- **`e2e/mobile/03-delete-and-applock.yaml`:** Open menu → tap `"Delete Accounts"` → tap `"Delete"` on account → verify Step 1 (`"Delete Account?"`) → tap `"Cancel"` (account preserved) → repeat through Step 2 (`"Permanently Delete Account?"`, check `"I understand I could lose access to this account"`, tap `"Permanently Delete"`) → open menu → tap `"Security & App Lock"` → enable PIN (`"1234"`) → tap `"Lock Now"` → assert `"Everywhere Auth Locked"` → unlock with `"1234"` → open Security & App Lock → `"Wipe All Local Data"` → `"Confirm Permanent Wipe"`.
- **`e2e/mobile/README.md`:** Document Maestro installation, booting iOS Simulator / Android Emulator, installing the built `.app`/`.apk`, and running `maestro test e2e/mobile/`.

---

## 6. Environment & Build Execution Notes for the Implementer

1. **Sandbox vs. Network Commands:**
   - Run `pnpm install`, `pnpm --filter @everywhere-auth/mobile cap:sync` (runs `pod install`), and the first `./gradlew assembleDebug` individually with `BypassSandbox: true` ONLY if the sandbox blocks network/CocoaPods/Gradle downloads (never chain unrelated commands with `BypassSandbox: true`).
   - All normal verification commands (`format:check`, `lint`, `typecheck`, `test`, `build`, `test:e2e`, `test:e2e:electron`) must run cleanly **inside** the sandbox.
2. **Verify `cap sync` Discovers All Plugins:**
   - After running `pnpm --filter @everywhere-auth/mobile cap:sync`, confirm its output lists all 7 native Capacitor plugins (`@aparajita/capacitor-biometric-auth`, `@aparajita/capacitor-secure-storage`, `@capacitor-mlkit/barcode-scanning`, `@capacitor/clipboard`, `@capacitor/filesystem`, `@capacitor/share`, `@capawesome/capacitor-file-picker`) for both iOS and Android. If pnpm symlinks ever prevent discovery, check `.npmrc` (`public-hoist-pattern[]=*capacitor*`) only if needed.
3. **Android JDK / Gradle Compatibility Note (Important on This Host):**
   - Capacitor 7's generated Android Gradle 8.x wrapper requires **Java 21** (whereas Android Studio's embedded JBR on this machine may be **OpenJDK 25**, which causes Gradle 8.x to fail with `Unsupported class file major version 69`).
   - Before running `android:build:debug`, check `java -version`. If it reports Java 25 and `./gradlew assembleDebug` fails with `Unsupported class file major version 69`:
     - First check if JDK 21 is installed elsewhere (`/Library/Java/JavaVirtualMachines`, Homebrew, `~/.sdkman`, `~/.asdf`, etc.) and run with `JAVA_HOME=<jdk21>`.
     - If no JDK 21 exists on the machine, **stop and report the JDK 21 vs Java 25 blocker to the user** (do NOT weaken security configs or blindly rewrite Gradle/AGP versions without approval).
4. **iOS Simulator Build (`ios:build:sim`):**
   - Xcode + CocoaPods are installed on this macOS host (`xcodebuild` + `pod`). Run `pnpm --filter @everywhere-auth/mobile ios:build:sim` to verify the full Swift + CocoaPods + MLKit iOS build compiles cleanly with exit code `0`.

---

## 7. Verification Commands & Exit Criteria

Run every command below and confirm all exit with code `0` (record exact outputs and any host JDK/sandbox notes in `docs/PROGRESS.md`):

```bash
pnpm install
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e
pnpm test:e2e:electron
pnpm --filter @everywhere-auth/mobile ios:build:sim
pnpm --filter @everywhere-auth/mobile android:build:debug
```

### Exit Criteria Checklist
- [ ] `apps/mobile` Capacitor 7 project generated (`ios/` via CocoaPods, `android/` via Gradle) with gradient-key icons (`generate-icons.mjs`) and offline `pnpm build` (`cap copy`) syncing `apps/client/dist` with zero `__EWA_TEST__`.
- [ ] All 7 Capacitor runtime plugins discovered cleanly by `cap sync` on both iOS and Android (plugin parity between `apps/client/package.json` and `apps/mobile/package.json`).
- [ ] `apps/client/src/adapters/capacitor-adapter.ts` implements all `PlatformAdapter` surfaces cleanly, is dynamically imported only on native mobile in `apps/client/src/main.tsx`, and zero `@capacitor/*` imports exist in `packages/core`, `packages/platform`, or `packages/ui`.
- [ ] Native Privacy Screen (`FLAG_SECURE` + iOS `UIVisualEffectView` blur) and native `SensitiveClipboard` plugin (iOS `localOnly` + OS `expirationDate`; Android 13+ `EXTRA_IS_SENSITIVE`) implemented and compiled.
- [ ] NFR 1 & NFR 2 native hardening verified by `apps/mobile/test/mobile-hardening.test.ts` (iOS `ewa_install_sentinel_v1` Keychain purge, `isExcludedFromBackup`, `NSAllowsArbitraryLoads: false`; Android `tools:node="remove"` `INTERNET`, `allowBackup="false"`, `fullBackupContent="false"`, `usesCleartextTraffic="false"`, `data_extraction_rules.xml`, WebView hardening).
- [ ] Safe-area insets (`viewport-fit=cover`, `env(safe-area-inset-top/bottom)`) added with zero Web/Electron visual or Axe regressions.
- [ ] All unit tests (`pnpm test`, including `apps/client/test/capacitor-adapter.test.ts` and `apps/mobile/test/mobile-hardening.test.ts`), Web E2E (`pnpm test:e2e`), Electron E2E (`pnpm test:e2e:electron`), iOS Simulator build (`ios:build:sim`), and Android debug APK build (`android:build:debug`) verified.
- [ ] Maestro flows (`e2e/mobile/*.yaml`) and docs (`e2e/mobile/README.md`, `apps/mobile/README.md`) completed.
- [ ] `docs/PROGRESS.md` updated: `M4` status set to `READY_FOR_REVIEW` with verified command results and any caveats.
