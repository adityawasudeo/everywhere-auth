# Everywhere Auth — Standalone Chrome Extension (MV3 Side Panel)

Standalone, offline-first Manifest V3 Chrome Side Panel extension with zero Desktop App dependency, zero telemetry (`connect-src 'none'`), zero `host_permissions`, optional Argon2id + AES-256-GCM passphrase VEK wrapping, and `activeTab`-scoped domain sorting & QR code scanning.

Works on **Google Chrome (116+)**, **Microsoft Edge**, **Brave**, and **Arc**.

---

## Architecture & Security Highlights

- **Standalone Local Vault:** Stores `vault.enc` (AES-256-GCM) strictly in `chrome.storage.local` (never `chrome.storage.sync`).
- **Optional Passphrase VEK Wrapping:**
  - **Default (Zero-Friction):** Unlocks immediately on open; protected by Chrome origin isolation and OS disk encryption.
  - **Passphrase Enabled (Recommended):** Wraps the 256-bit VEK using Argon2id (`m = 65536 KiB, t = 3, p = 1`) + AES-256-GCM in a dedicated MV3 Web Worker, deletes the raw VEK from `chrome.storage.local`, caches the unlocked VEK only in RAM-backed `chrome.storage.session` (`TRUSTED_CONTEXTS`), and auto-locks via `chrome.alarms` (`1`, `2`, `5`, or `15` minutes).
- **Minimal Permissions:** `storage`, `alarms`, `sidePanel`, `activeTab`. Zero `host_permissions`, zero `content_scripts`, zero `externally_connectable`, zero `web_accessible_resources`.
- **Offline QR Scanning:** Captures the visible tab on click via `activeTab` or reads a local QR screenshot, decodes 100% locally via `BarcodeDetector` / `jsqr`, and immediately wipes pixel buffers.

---

## Quick Start — Build & Load Unpacked

From the repository root:

```bash
# Install dependencies
pnpm install

# Build Debug extension (unminified + sourcemaps, named "Everywhere Auth (Dev)")
pnpm extension:build:debug
# Output: apps/extension/dist-debug/

# Build Production extension (minified, zero sourcemaps, strict security gate)
pnpm --filter @everywhere-auth/extension build
# Output: apps/extension/dist/

# Watch mode for active development (rebuilds both Side Panel and background.js)
pnpm --filter @everywhere-auth/extension dev
```

### Loading Unpacked in Chrome / Edge / Brave / Arc

1. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked**.
4. Select either:
   - `apps/extension/dist` for testing the exact **production** bundle, or
   - `apps/extension/dist-debug` for **debug** mode with sourcemaps (`Everywhere Auth (Dev)`).
5. Pin **Everywhere Auth** to your toolbar and click the toolbar icon to open the Side Panel.

---

## Debugging & Inspecting

- **Side Panel DevTools:** Right-click anywhere inside the open Side Panel → **Inspect**. Check the **Console** and **Network** tabs (Network should show zero external requests).
- **Background Service Worker DevTools:** Open `chrome://extensions`, find **Everywhere Auth**, and click the **service worker** link under *Inspect views* to inspect `ewa-autolock` alarms and `chrome.storage.session`.
- **Inspecting Storage:** In the Side Panel DevTools Console, run:
  ```js
  await chrome.storage.local.get(null);
  await chrome.storage.session.get(null);
  ```
  When Optional Passphrase Protection is active, `ewa_vek_v1` is absent, `ewa_wrapped_vek_v1` holds the Argon2id + AES-256-GCM envelope, and `ewa_vault_enc_v1` holds the encrypted vault blob.

---

## Automated Testing

```bash
# Unit & hardening tests (adapter, offline QR decoder, manifest/CSP/dist invariants)
pnpm --filter @everywhere-auth/extension test

# Shared UI component tests (passphrase VEK wrapping & activeTab features)
pnpm --filter @everywhere-auth/ui test

# Real Chromium unpacked MV3 extension E2E + Axe Light/Dark accessibility suite
pnpm --filter @everywhere-auth/extension build:e2e
pnpm test:e2e:extension
```

---

## Release Packaging (Chrome Web Store & Edge Add-ons)

```bash
# Production release ZIP + SHA-256 checksum (passes strict security gate)
pnpm extension:package
# Output:
#   apps/extension/release/everywhere-auth-extension-v<version>.zip
#   apps/extension/release/everywhere-auth-extension-v<version>.zip.sha256

# Debug ZIP + SHA-256 checksum
pnpm extension:package:debug
```

### Verify Checksum Before Upload

```bash
# macOS / Linux
shasum -a 256 -c apps/extension/release/everywhere-auth-extension-v0.0.3.zip.sha256
```

### Store Submission Checklist & Permission Justifications

1. Upload `apps/extension/release/everywhere-auth-extension-v<version>.zip` to the **Chrome Web Store Developer Dashboard** or **Microsoft Partner Center (Edge Add-ons)**.
2. Use these exact permission justifications for store review:
   - **`storage`**: Stores the user's encrypted 2FA vault (`vault.enc`) locally in `chrome.storage.local` and caches the unlocked vault key exclusively in RAM-backed `chrome.storage.session` when passphrase protection is enabled. Never syncs secrets to cloud storage.
   - **`alarms`**: Enforces the user-configured background auto-lock timeout (`1`, `2`, `5`, or `15` minutes) by clearing `chrome.storage.session` even when the Side Panel is closed.
   - **`sidePanel`**: Renders the standalone 2FA authenticator inside Chrome's native Side Panel so users can view/copy codes alongside login forms without popup dismissal.
   - **`activeTab`**: Strictly user-initiated on toolbar click; reads the active tab's hostname to float matching 2FA accounts to the top and captures the visible tab locally on click to decode a 2FA setup QR code offline. Zero background access and zero `host_permissions`.
3. Privacy Practices disclosure: **No user data is collected, transmitted, or sold.** `connect-src 'none'` enforces zero network access at the browser CSP level.

---

## Troubleshooting

- **"Click the Everywhere Auth toolbar icon once on this tab to grant one-time scan access":** Chrome's `activeTab` permission grants tab capture only for tabs where the user clicked the extension's toolbar icon. Click the toolbar icon on the tab displaying the QR code and click **Scan Current Tab** again, or use **Scan QR Image** to upload a screenshot.
- **Clipboard auto-clear while switched to another tab:** Chrome restricts `navigator.clipboard.readText()` when the Side Panel does not have focus (and we intentionally omit `clipboardRead` permission). Auto-clear runs automatically when the Side Panel retains focus; otherwise, copy/paste normally and clear clipboard if on a shared machine.
- **WASM / Argon2id CSP error in custom builds:** Ensure `manifest.json` and `sidepanel.html` retain `script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'`. Run `pnpm --filter @everywhere-auth/extension test` to verify manifest/HTML parity.
- **Regenerating extension icons (macOS):** Run `pnpm --filter @everywhere-auth/extension generate:icons` to regenerate `public/icons/icon-{16,32,48,128}.png` from `apps/desktop/build/icon.png`.
