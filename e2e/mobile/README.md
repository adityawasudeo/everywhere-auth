# Mobile E2E Tests (Maestro)

These Maestro YAML flows verify the core PRD user journeys on iOS Simulator and Android Emulator.

## Prerequisites

1. Install Maestro CLI:
   ```bash
   curl -fsSL "https://get.maestro.mobile.dev" | bash
   ```
2. Boot an iOS Simulator (`open -a Simulator`) or Android Emulator (`emulator -avd <avd-name>`).
3. Build and install the debug app binary:
   - **iOS Simulator:**
     ```bash
     pnpm --filter @everywhere-auth/mobile ios:build:sim
     xcrun simctl install booted apps/mobile/ios/DerivedData/Build/Products/Debug-iphonesimulator/App.app
     ```
   - **Android Emulator:**
     ```bash
     pnpm --filter @everywhere-auth/mobile android:build:debug
     adb install -r apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk
     ```

## Running the Flows

```bash
maestro test e2e/mobile/
```

Run an individual flow:

```bash
maestro test e2e/mobile/01-add-and-view.yaml
```
