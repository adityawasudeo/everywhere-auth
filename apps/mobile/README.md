# Everywhere Auth — Mobile App (Capacitor 7)

Standalone, offline-first **Capacitor 7** mobile shell for **Everywhere Auth** targeting **iOS** (CocoaPods + Google MLKit) and **Android** (Gradle).

This package wraps the compiled React web bundle (`apps/client/dist`) inside hardened native iOS and Android WebViews with hardware-backed Keychain / Keystore storage, atomic encrypted vault persistence (`vault.enc`), native privacy screens (`FLAG_SECURE` / `UIVisualEffectView`), first-party `SensitiveClipboard` plugins, on-device QR scanning, and OS-level zero-network enforcement.

---

## Prerequisites

- **Node.js:** `>= 22.0.0` (verified on `v24.x`)
- **pnpm:** `10.18.3` (managed via `corepack enable`)
- **iOS Builds (macOS only):**
  - Xcode `>= 15.x` with Command Line Tools (`xcode-select --install`) and an iOS Simulator runtime (`>= 15.5`)
  - CocoaPods (`brew install cocoapods` or `sudo gem install cocoapods`)
- **Android Builds:**
  - Android Studio (or standalone Android SDK + Platform-Tools + Build-Tools)
  - **JDK 21** (required for Capacitor 7 / Gradle 8.x; Java 25 causes `Unsupported class file major version 69`). On macOS with Temurin 21 installed:
    ```bash
    export JAVA_HOME=/Library/Java/JavaVirtualMachines/temurin-21.jdk/Contents/Home
    ```
  - `ANDROID_HOME` configured (e.g. `~/Library/Android/sdk` on macOS) or `android/local.properties` pointing to your SDK path (`sdk.dir=/path/to/Android/sdk`)

---

## Setup

Run from the monorepo root:

```bash
# Install all workspace dependencies
pnpm install

# Build the shared web bundle (apps/client/dist) and copy it into ios/ & android/
pnpm build

# Full native plugin sync (updates CocoaPods & Gradle bindings whenever plugins change)
pnpm --filter @everywhere-auth/mobile cap:sync
```

> **Note on Monorepo Plugin Parity:** `cap sync` runs inside `apps/mobile` and discovers plugins strictly from `apps/mobile/package.json`. Every Capacitor runtime plugin must stay declared with the exact same version range in both `apps/client/package.json` and `apps/mobile/package.json` (enforced by `test/mobile-hardening.test.ts`).

### Regenerating App Icons (macOS only)

Native app icons are generated from the shared gradient-key icon at `apps/desktop/build/icon.png` and committed to the repo. To regenerate after updating the source icon:

```bash
pnpm --filter @everywhere-auth/mobile icons
```

---

## Local Development & Opening Native IDEs

`apps/mobile#build` runs `scripts/sync.mjs --copy-only`, which verifies `apps/client/dist` contains **zero** `__EWA_TEST__` markers (recursively across `.html`, `.js`, `.mjs`, `.cjs`) and copies it offline into `ios/App/App/public` and `android/app/src/main/assets/public`.

```bash
# Rebuild web bundle and copy into both native projects
pnpm build

# Open in Xcode (run on Simulator or physical iOS device)
pnpm --filter @everywhere-auth/mobile ios:open

# Open in Android Studio (run on Emulator or physical Android device)
pnpm --filter @everywhere-auth/mobile android:open
```

---

## Running Tests & Quality Checks

### Mobile & Adapter Unit Tests (Vitest)

```bash
# Native hardening, manifest, Info.plist, plugin parity & Maestro YAML checks
pnpm --filter @everywhere-auth/mobile test

# Capacitor PlatformAdapter unit suite (secureStorage, vaultStorage, fileIO, camera, clipboard, biometrics)
pnpm --filter @everywhere-auth/client test

# Type-check mobile config/scripts/tests
pnpm --filter @everywhere-auth/mobile typecheck
```

### Maestro Mobile E2E Flows

On-device / simulator E2E flows live in [`e2e/mobile/`](../../e2e/mobile/). See [`e2e/mobile/README.md`](../../e2e/mobile/README.md) for Maestro installation and running instructions:

```bash
maestro test e2e/mobile/
```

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

## Building Debug & Production Apps

Use the single helper script [`scripts/build-native.mjs`](./scripts/build-native.mjs) to build **one platform at a time** — it rebuilds `@everywhere-auth/client`, verifies zero `__EWA_TEST__` markers, runs `cap copy <platform>` (or `cap sync <platform>` with `--sync`), auto-detects **JDK 21** on Android, and runs Gradle or `xcodebuild`:

```bash
# Android debug APK (builds web bundle + copies Android only + auto-detects JDK 21)
pnpm --filter @everywhere-auth/mobile build:native --platform android

# Android release App Bundle (.aab) or APK
pnpm --filter @everywhere-auth/mobile build:native --platform android --release
pnpm --filter @everywhere-auth/mobile build:native --platform android --release --apk

# iOS Simulator debug build (macOS only; builds web bundle + copies iOS only)
pnpm --filter @everywhere-auth/mobile build:native --platform ios

# Sync native plugins (CocoaPods / Gradle) before building or opening IDE
pnpm --filter @everywhere-auth/mobile build:native --platform android --sync --open
pnpm --filter @everywhere-auth/mobile build:native --platform ios --sync --open

# Skip web rebuild when only native code changed
pnpm --filter @everywhere-auth/mobile build:native --platform android --skip-web
```

> **Shortcuts:** `ios:build:sim` and `android:build:debug` wrap `build-native.mjs --skip-web` so CI and fast native rebuilds work after `pnpm build`.

### iOS

#### Simulator Debug Build (CLI)

```bash
pnpm --filter @everywhere-auth/mobile build:native --platform ios
```

#### Production Archive / `.ipa` (Xcode)

1. Run `pnpm --filter @everywhere-auth/mobile build:native --platform ios --sync --open` (always open `App.xcworkspace`, **not** `App.xcodeproj`, because MLKit uses CocoaPods).
2. Select the **App** target → **Signing & Capabilities**:
   - Choose your Apple Developer **Team**.
   - Confirm Bundle Identifier (`com.everywhereauth.mobile`) or update it to your organization's identifier.
   - Verify the **Minimum Deployments** target is **iOS 15.5** (required by `GoogleMLKit/BarcodeScanning`).
3. Select **Any iOS Device (arm64)** as the run destination.
4. Choose **Product → Archive**.
5. From **Window → Organizer**, validate and distribute to **TestFlight / App Store Connect** (or export an Ad Hoc / Enterprise `.ipa`).

> **CLI Archive Example (CI):**
> ```bash
> pnpm --filter @everywhere-auth/mobile build:native --platform ios --release
> ```

### Android

#### Debug APK (CLI)

```bash
pnpm --filter @everywhere-auth/mobile build:native --platform android
```

Output: `apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk`

#### Production Signed APK / App Bundle (`.aab`)

1. Generate or obtain an upload keystore (store it safely **outside** the repository):
   ```bash
   keytool -genkey -v -keystore ~/ewa-upload.jks \
     -alias everywhere-auth -keyalg RSA -keysize 2048 -validity 10000
   ```
2. Build a release **App Bundle (`.aab`)** for Google Play or a release **APK**:
   - **Via helper script (CLI):**
     ```bash
     pnpm --filter @everywhere-auth/mobile build:native --platform android --release
     # or for a release APK:
     pnpm --filter @everywhere-auth/mobile build:native --platform android --release --apk
     ```
   - **Via Android Studio:** Run `pnpm --filter @everywhere-auth/mobile build:native --platform android --sync --open` → **Build → Generate Signed Bundle / APK...** → choose **Android App Bundle** (Play Store) or **APK** → select your keystore and `release` variant.
   Configure signing in `apps/mobile/android/app/build.gradle` via environment variables or an untracked `keystore.properties` file—never commit keystores or passwords.
3. *(Before store release)* Enable R8/ProGuard shrinking (`minifyEnabled true`) in `apps/mobile/android/app/build.gradle` and test the release build end-to-end (including MLKit QR scanning, biometrics, Keystore, and Share Sheet).

---

## Troubleshooting

- **`Unsupported class file major version 69` on Android build:** Your `JAVA_HOME` is pointing to Java 25 (e.g. Android Studio's embedded JBR). Point `JAVA_HOME` to **JDK 21** before running `./gradlew`.
- **CocoaPods / MLKit deployment target errors on iOS:** `GoogleMLKit/BarcodeScanning (= 7.0.0)` requires iOS `15.5+`. Ensure `apps/mobile/ios/App/Podfile` and `App.xcodeproj` build settings both stay at `15.5`, then re-run `pod install` via `cap:sync`.
- **Stale web UI inside Simulator / Emulator:** Run `pnpm build` from the repo root so `scripts/sync.mjs --copy-only` refreshes `public/` from `apps/client/dist`.

---

## Architecture & Security Highlights

- **Lazy Adapter Loading (`apps/client/src/main.tsx`):** Detects `window.Capacitor.isNativePlatform()` and dynamically imports `capacitor-adapter.ts` into a separate Vite chunk so Web and Electron bundles never load or execute Capacitor plugin code.
- **Zero-Network OS Enforcement (NFR 1):**
  - **Android:** Strips `android.permission.INTERNET`, `android.permission.ACCESS_NETWORK_STATE`, and transitive MLKit `datatransport` telemetry services/receivers via `tools:node="remove"`, disables cleartext traffic, and hardens `WebSettings` (`allowFileAccess`, `allowContentAccess`, `allowFileAccessFromFileURLs`, `allowUniversalAccessFromFileURLs`, `MIXED_CONTENT_NEVER_ALLOW`, `javaScriptCanOpenWindowsAutomatically = false`).
  - **iOS:** Disables ATS arbitrary and local loads (`NSAllowsArbitraryLoads: false`, `NSAllowsLocalNetworking: false`).
  - **Capacitor:** Enforces `server.allowNavigation: []`, `allowMixedContent: false`, and `webContentsDebuggingEnabled: false`.
- **Clean Uninstall & Backup Exclusion (NFR 2):**
  - **iOS:** `AppDelegate.swift` checks a non-backed-up `UserDefaults` sentinel (`ewa_install_sentinel_v1`) on launch and purges all Keychain classes (including `kSecAttrSynchronizableAny`) on fresh install/reinstall, marks app directories `isExcludedFromBackup = true`, and stores `vault.enc` in `Library/NoCloud`.
  - **Android:** `allowBackup="false"`, `fullBackupContent="false"`, and `data_extraction_rules.xml` exclude all cloud-backup and device-transfer domains.
- **Privacy Screen & Sensitive Clipboard:**
  - Native `FLAG_SECURE` on Android (blocks screenshots, screen recording, and Recents previews) + `UIVisualEffectView` blur on iOS app-switcher snapshots.
  - First-party `SensitiveClipboard` plugin sets iOS `.localOnly: true` + OS `.expirationDate` and Android 13+ `ClipDescription.EXTRA_IS_SENSITIVE`. On Android, clipboard clearing relies on JS timers and foreground-resume checks (if the OS kills the process within 30s, the OTP remains masked on Android 13+ until overwritten).
- **Scoped File Sharing:** `.ewa` export temp files are written under `Directory.Cache/ewa-exports/` and deleted in `finally`; Android `FileProvider` (`res/xml/file_paths.xml`) exposes only `path="ewa-exports/"`.
