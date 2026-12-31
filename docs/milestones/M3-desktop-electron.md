# Milestone M3 Specification: Desktop App (`apps/desktop` — Electron)

**Status:** `SPEC_READY`  
**Owner (Implementation):** Implementer Agent  
**Reviewer:** Neon  
**References:** [`docs/TECHNICAL_SCOPE.md`](../TECHNICAL_SCOPE.md) · [`docs/PRD.md`](../PRD.md) · [`docs/DESIGN_SYSTEM.md`](../DESIGN_SYSTEM.md) · [`AGENTS.md`](../../AGENTS.md)

---

## 1. Objective

Wrap the existing production web bundle (`apps/client/dist`) in a hardened, cross-platform **Electron** desktop shell (`apps/desktop`, targeting macOS, Windows, and Linux) implementing the full `PlatformAdapter` contract over a strict, Zod-validated IPC bridge:

1. **Privileged Local Protocol (`app://everywhere-auth`) + Strict HTTP CSP:** Serve `apps/client/dist` via Electron's `protocol.handle('app', ...)` (never raw `file://`) with canonical path-traversal guards and HTTP `Content-Security-Policy` headers on every response — including the Argon2id Web Worker (`crypto.worker-*.js`) — enforcing `connect-src 'none'` and `frame-ancestors 'none'`.
2. **Hardened Process Isolation & Typed Preload Bridge:** `BrowserWindow` with `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, `allowRunningInsecureContent: false`, and a minimal `contextBridge.exposeInMainWorld('everywhereAuth', ...)` preload script (`dist/preload.cjs`). Every IPC handler in `main.ts` validates sender origin (`app://everywhere-auth/`) and Zod-validates all inputs.
3. **OS Secure Storage & Atomic Encrypted Vault:** Wrap Electron's `safeStorage` (macOS Keychain, Windows DPAPI, Linux `libsecret`/gnome-keyring/kwallet) to persist wrapped secrets in `<userData>/secrets.enc` (`0o600`, atomic write), and store `vault.enc` atomically (`tmp` + `fsync` + `rename`, `0o600`) via `vault-fs.ts`.
4. **Native File I/O, Biometrics & Sensitive Clipboard Hygiene:** Native Save/Open dialogs for `.ewa` backups (16 MiB size cap, sanitized basenames), macOS Touch ID support via `systemPreferences`, and main-process 30s clipboard auto-clear (clearing only if clipboard still matches the SHA-256 hash of the copied OTP, plus cleanup on quit).
5. **Network Isolation Guard (NFR 1):** Enforce zero outbound requests at the Electron session layer (`webRequest.onBeforeRequest`, `setPermissionRequestHandler`, `setWindowOpenHandler`, `will-navigate`).
6. **Electron Renderer Adapter (`apps/client`):** Add `apps/client/src/adapters/electron-adapter.ts` and wire automatic Electron runtime detection in `apps/client/src/main.tsx` with **zero** Electron imports in `packages/core`, `packages/platform`, or `packages/ui`.
7. **Packaging & Uninstall Cleanup (NFR 2):** Configure `electron-builder.yml` for macOS (`.dmg` + hardened entitlements), Windows (NSIS with custom `uninstaller.nsh` deleting `%APPDATA%\Everywhere Auth`), and Linux (`.AppImage` / `.deb` with `postrm` cleanup).
8. **Comprehensive Unit & Real-Runtime `_electron` E2E Verification:** Vitest unit tests for all main-process security modules + Playwright `_electron` E2E suite verifying real disk encryption, persistence across app restarts, native Export/Import, zero outbound traffic, and Wipe All Local Data.

### Explicitly Out of Scope (Do NOT Implement in M3)
- Mobile Capacitor shell (`apps/mobile`) — deferred to Milestone M4.
- Multi-frame encrypted QR transfer (`qr-transfer.ts`) or `otpauth-migration://` bulk import — deferred to Milestone M5.
- Chrome Extension / Native Messaging host (`apps/desktop/src/native-host/`) — optional Phase 1.5 (M5.5).
- Phase 2 Zero-Knowledge Sync or auto-updater network endpoints — deferred to Milestone M6 (standalone desktop must make **zero** outbound network requests!).
- Modifying `packages/core` or `packages/ui` business logic (unless a tiny, explicitly documented bug blocks M3; zero Electron imports allowed in `packages/*`).

---

## 2. Package Dependencies & Workspace Configuration Updates

### 2.1 Root `package.json`
1. Add `"test:e2e:electron": "playwright test --config=playwright.electron.config.ts"` to root `"scripts"`.
2. Add pnpm v10 build-script allowlist so `electron` and `esbuild` native binaries install cleanly under `pnpm@10.18.3`:
```json
"pnpm": {
  "onlyBuiltDependencies": [
    "electron",
    "esbuild"
  ]
}
```

### 2.2 `apps/desktop/package.json`
Replace the M0 placeholder with the real desktop package config:
```json
{
  "name": "@everywhere-auth/desktop",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "main": "dist/main.mjs",
  "scripts": {
    "build": "node scripts/build.mjs",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "start": "pnpm build && electron .",
    "package:dir": "pnpm build && electron-builder --dir",
    "package": "pnpm build && electron-builder"
  },
  "dependencies": {
    "@everywhere-auth/platform": "workspace:*",
    "zod": "^3.24.2"
  },
  "devDependencies": {
    "@everywhere-auth/client": "workspace:*",
    "@types/node": "^22.15.0",
    "electron": "^35.2.0",
    "electron-builder": "^26.0.12",
    "esbuild": "^0.25.2",
    "typescript": "^5.8.0",
    "vitest": "^3.1.0"
  }
}
```
> **Note on Turborepo Build Order:** Listing `"@everywhere-auth/client": "workspace:*"` in `apps/desktop/package.json` ensures `turbo run build` (`"dependsOn": ["^build"]`) **always** builds `apps/client/dist` before running `apps/desktop`'s `scripts/build.mjs` (which copies `apps/client/dist` → `apps/desktop/client-dist`).

### 2.3 `turbo.json`, `.gitignore`, `.prettierignore`, and `eslint.config.mjs`
- **`turbo.json`:** Update `"build"` `"outputs"` to `["dist/**", "client-dist/**"]`.
- **`.gitignore` & `.prettierignore`:** Add `apps/desktop/client-dist/` and `apps/desktop/release/` (if not already present).
- **`eslint.config.mjs`:** Add `'**/client-dist/**'` and `'**/release/**'` to `ignores`, and include `apps/desktop/scripts/**/*.mjs` in Node globals if needed (`languageOptions: { globals: { ...globals.es2022, ...globals.node } }` for `apps/desktop/**/*.{ts,mts,mjs,js}`). Ensure `packages/core`, `packages/platform`, `packages/ui`, and `apps/client/src` boundary rules remain intact and untouched!

---

## 3. Exact Files to Create or Modify

```text
package.json                                         # Modify: add test:e2e:electron script & pnpm.onlyBuiltDependencies
turbo.json                                           # Modify: include client-dist/** in build outputs
.gitignore                                           # Modify: ignore apps/desktop/client-dist/
.prettierignore                                      # Modify: ignore client-dist and release
eslint.config.mjs                                    # Modify: ignore client-dist/release, add Node globals for apps/desktop
playwright.electron.config.ts                        # Create: Playwright config targeting e2e/electron

apps/client/
└── src/
    ├── adapters/
    │   └── electron-adapter.ts                      # Create: PlatformAdapter implementation wrapping window.everywhereAuth
    └── main.tsx                                     # Modify: detect Electron runtime via isElectronRuntime() -> createElectronAdapter()

apps/desktop/
├── package.json                                     # Modify: real Electron scripts & dependencies
├── tsconfig.json                                    # Create: extends ../../tsconfig.base.json (Node + ES2022 + DOM)
├── vitest.config.ts                                 # Create: Vitest Node environment config
├── electron-builder.yml                             # Create: macOS dmg, Windows NSIS, Linux AppImage/deb packaging config
├── scripts/
│   └── build.mjs                                    # Create: esbuild bundler (main.mjs + preload.cjs) + copy apps/client/dist -> client-dist
├── build/
│   ├── entitlements.mac.plist                       # Create: macOS Hardened Runtime entitlements (zero network entitlements)
│   ├── installer.nsh                                # Create: Windows NSIS customUnInstall cleanup of %APPDATA%\Everywhere Auth
│   └── linux-postrm.sh                              # Create: Linux .deb postrm purge cleanup script
├── src/
│   ├── ipc-schema.ts                                # Create: IPC channel constants, Zod input schemas, ElectronBridgeApi interface, sender guard
│   ├── protocol.ts                                  # Create: app://everywhere-auth privileged scheme handler, path traversal guard, HTTP CSP headers
│   ├── network-guard.ts                             # Create: session webRequest blocker, permission denial, window-open & will-navigate guards
│   ├── vault-fs.ts                                  # Create: atomic 0o600 read/write/delete for <userData>/vault.enc
│   ├── secure-storage.ts                            # Create: safeStorage-backed encrypted <userData>/secrets.enc store (fail-closed + E2E Linux CI fallback)
│   ├── clipboard-manager.ts                         # Create: sensitive clipboard copy with SHA-256-verified 30s auto-clear & quit cleanup
│   ├── file-io.ts                                   # Create: native Save/Open dialog handlers with 16 MiB limit & basename sanitization
│   ├── biometrics.ts                                # Create: macOS Touch ID bridge (safe false fallback on Windows/Linux)
│   ├── preload.ts                                   # Create: sandbox-safe contextBridge.exposeInMainWorld('everywhereAuth', ...)
│   └── main.ts                                      # Create: Electron app lifecycle, BrowserWindow, menu, IPC registration
└── test/
    ├── vault-fs.test.ts                             # Create: atomic writes, permissions, size bounds, tmp cleanup
    ├── secure-storage.test.ts                       # Create: safeStorage encryption, zero plaintext on disk, fail-closed, key validation, clearAll
    ├── clipboard-manager.test.ts                    # Create: auto-clear when unchanged, preserve if user overwrote, timer reset, clearIfOwned
    ├── ipc-schema.test.ts                           # Create: Zod schemas, sender origin guard, protocol path traversal guard
    └── network-guard.test.ts                        # Create: blocks external URLs, allows app://everywhere-auth/, tracks blocked count

e2e/
└── electron/
    └── desktop.spec.ts                              # Create: Playwright _electron E2E verifying hardening, disk encryption, restarts, export/import, network block, wipe
```

---

## 4. Detailed Architecture & Module Specifications

### 4.1 Renderer Bridge Contract (`apps/desktop/src/ipc-schema.ts`)

Define shared constants, schemas, and the exact preload surface:

```ts
export const APP_SCHEME = 'app' as const;
export const APP_HOST = 'everywhere-auth' as const;
export const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}` as const;

export const MAX_VAULT_BYTES = 32 * 1024 * 1024; // 32 MiB
export const MAX_EXPORT_FILE_BYTES = 16 * 1024 * 1024; // 16 MiB
export const MAX_SECRET_VALUE_BYTES = 64 * 1024; // 64 KiB
export const SECRET_KEY_RE = /^[a-zA-Z0-9._-]{1,64}$/;

export const IPC_CHANNELS = {
  SECURE_GET: 'ewa:secure:get',
  SECURE_SET: 'ewa:secure:set',
  SECURE_DELETE: 'ewa:secure:delete',
  SECURE_CLEAR_ALL: 'ewa:secure:clearAll',
  VAULT_READ: 'ewa:vault:read',
  VAULT_WRITE: 'ewa:vault:write',
  VAULT_DELETE: 'ewa:vault:delete',
  FILE_SAVE: 'ewa:file:save',
  FILE_PICK: 'ewa:file:pick',
  CLIPBOARD_COPY: 'ewa:clipboard:copy',
  BIOMETRICS_AVAILABLE: 'ewa:biometrics:available',
  BIOMETRICS_AUTH: 'ewa:biometrics:auth',
} as const;
```

**Zod Validation Schemas (validated in `main.ts` on EVERY `ipcMain.handle` call):**
- `SecretKeySchema`: `z.string().regex(SECRET_KEY_RE)`
- `SecretSetSchema`: `z.object({ key: SecretKeySchema, value: z.string().max(MAX_SECRET_VALUE_BYTES) }).strict()`
- `VaultWriteSchema`: `z.instanceof(Uint8Array).refine((b) => b.byteLength <= MAX_VAULT_BYTES)`
- `FileSaveSchema`: `z.object({ filename: z.string().min(1).max(255), data: z.instanceof(Uint8Array).refine((b) => b.byteLength <= MAX_EXPORT_FILE_BYTES), mimeType: z.string().min(1).max(128) }).strict()`
- `FilePickSchema`: `z.array(z.string().regex(/^\.?[a-zA-Z0-9]{1,16}$/)).min(1).max(10)`
- `ClipboardCopySchema`: `z.object({ text: z.string().max(4096), autoClearMs: z.number().int().min(1_000).max(300_000).optional() }).strict()`
- `BiometricsAuthSchema`: `z.string().min(1).max(200)`

**Sender Frame Origin Guard (`isTrustedSenderUrl(url: string | undefined): boolean`):**
- Returns `true` ONLY when `url` starts with `${APP_ORIGIN}/` (or equals `APP_ORIGIN`).
- Every `ipcMain.handle` wrapper checks `isTrustedSenderUrl(event.senderFrame?.url)`; if false, throws `new Error('Untrusted IPC sender origin')`.

**`ElectronBridgeApi` interface (replicated cleanly in `apps/client/src/adapters/electron-adapter.ts` without importing `apps/desktop`):**
```ts
export interface ElectronBridgeApi {
  capabilities: {
    platform: 'macos' | 'windows' | 'linux';
    hasLiveQrScanner: false;
    hasBiometrics: boolean;
    supportsClipboardAutoClear: true;
  };
  secureStorage: {
    getSecret(key: string): Promise<string | null>;
    setSecret(key: string, value: string): Promise<void>;
    deleteSecret(key: string): Promise<void>;
    clearAll(): Promise<void>;
  };
  vaultStorage: {
    readEncryptedVault(): Promise<Uint8Array | null>;
    writeEncryptedVault(data: Uint8Array): Promise<void>;
    deleteVault(): Promise<void>;
  };
  fileIO: {
    saveFile(filename: string, data: Uint8Array, mimeType: string): Promise<boolean>;
    pickFile(extensions: string[]): Promise<{ name: string; data: Uint8Array } | null>;
  };
  clipboard: {
    copySensitive(text: string, autoClearMs?: number): Promise<void>;
  };
  biometrics: {
    isAvailable(): Promise<boolean>;
    authenticate(reason: string): Promise<boolean>;
  };
}
```

---

### 4.2 Privileged Local Protocol & HTTP CSP (`apps/desktop/src/protocol.ts`)

1. **`DESKTOP_CSP` constant:**
   ```text
   default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none';
   ```
   Attach `Content-Security-Policy: DESKTOP_CSP` AND `X-Content-Type-Options: nosniff` to **every** response served by `app://everywhere-auth` (so both `index.html` and `crypto.worker-*.js` receive strict HTTP CSP enforcement!).
2. **`resolveAssetPath(distRoot: string, requestUrl: string): string | null`** (pure exported function for unit testing!):
   - Parses `new URL(requestUrl)`.
   - Rejects unless `url.protocol === 'app:' && url.hostname === 'everywhere-auth'`.
   - Decodes `url.pathname` safely (`try { decodeURIComponent(...) } catch { return null }`), rejecting null bytes (`\0`).
   - Maps `'/'` or `''` to `'index.html'`.
   - Strips leading `'/'`, resolves `const resolved = path.resolve(root, relative)`.
   - Verifies `resolved === root || resolved.startsWith(root + path.sep)` (strict path traversal defense against `../` or `%2e%2e`).
   - Returns `resolved` (or `null` if rejected).
3. **`getMimeType(filePath: string): string`:** Maps `.html`, `.js`, `.mjs`, `.css`, `.wasm`, `.svg`, `.png`, `.json`, `.ico` to exact MIME types (critical: `.js`/`.mjs` → `application/javascript; charset=utf-8`, `.wasm` → `application/wasm`).
4. **Protocol Registration:**
   - Export `registerAppScheme()` calling `protocol.registerSchemesAsPrivileged([{ scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: false } }])` — MUST be called synchronously at top level of `main.ts` before `app.whenReady()`.
   - Export `installAppProtocolHandler(distRoot: string)` calling `protocol.handle(APP_SCHEME, async (request) => ...)`:
     - Only allows `request.method === 'GET' || request.method === 'HEAD'` (returns `405` otherwise).
     - Uses `resolveAssetPath(distRoot, request.url)`; returns `403` on traversal/invalid host, `404` if file missing or is a directory, `200` with file bytes + `Content-Type` + `Content-Security-Policy` + `X-Content-Type-Options: nosniff` + `Cache-Control: no-store`.

---

### 4.3 Network Isolation Guard (`apps/desktop/src/network-guard.ts`)

Enforces NFR 1 (zero outbound network requests in standalone mode) at the Electron session layer:

1. Export pure helper `isAllowedDesktopUrl(rawUrl: string): boolean`:
   - Parses `new URL(rawUrl)` inside `try/catch` (invalid URL → `false`).
   - Allows ONLY:
     - `url.protocol === 'app:' && url.hostname === 'everywhere-auth'`
     - `url.protocol === 'data:'` (for inline SVG/image data URLs only)
     - `url.protocol === 'blob:'` when `rawUrl.startsWith('blob:app://everywhere-auth/')`
   - Blocks **everything else**: `http:`, `https:`, `ws:`, `wss:`, `ftp:`, `file:`, `mailto:`, etc.!
2. Export `installNetworkGuard(ses: Session)` returning `{ getBlockedCount(): number }`:
   - `ses.webRequest.onBeforeRequest((details, callback) => { const allowed = isAllowedDesktopUrl(details.url); if (!allowed) blockedCount++; callback({ cancel: !allowed }); })`
   - `ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))`
   - `ses.setPermissionCheckHandler(() => false)`
3. Export `hardenWebContents(webContents: WebContents)`:
   - `webContents.setWindowOpenHandler(() => ({ action: 'deny' }))`
   - `webContents.on('will-navigate', (event, url) => { if (!isAllowedDesktopUrl(url)) event.preventDefault(); })`
   - `webContents.on('will-attach-webview', (event) => event.preventDefault())`

---

### 4.4 Atomic Vault Storage (`apps/desktop/src/vault-fs.ts`)

Export `createVaultFileStore(userDataDir: string): VaultStorageAdapter` (pure Node `fs/promises` + `crypto.randomBytes`, zero `electron` import so unit tests run directly in Vitest!):
- Vault path: `path.join(userDataDir, 'vault.enc')`.
- **`readEncryptedVault()`:**
  - Calls `fs.stat(vaultPath)` → if `ENOENT`, returns `null`.
  - Enforces `stat.size <= MAX_VAULT_BYTES` (throws if exceeded).
  - Returns `new Uint8Array(await fs.readFile(vaultPath))`.
- **`writeEncryptedVault(data: Uint8Array)`:**
  - Validates `data.byteLength <= MAX_VAULT_BYTES`.
  - Ensures `userDataDir` exists (`await fs.mkdir(userDataDir, { recursive: true, mode: 0o700 })`).
  - Writes to unique temp file `path.join(userDataDir, \`vault.enc.\${process.pid}.\${randomBytes(6).toString('hex')}.tmp\`)`:
    1. `const fh = await fs.open(tmpPath, 'w', 0o600);`
    2. `try { await fh.writeFile(data); await fh.sync(); } finally { await fh.close(); }`
    3. `await fs.rename(tmpPath, vaultPath);`
    4. Best-effort `await fs.chmod(vaultPath, 0o600).catch(() => undefined);`
  - On any error, unlinks `tmpPath` in `catch` before rethrowing so no partial `.tmp` file lingers.
- **`deleteVault()`:**
  - Unlinks `vaultPath` (ignoring `ENOENT`).
  - Scans `userDataDir` and removes any leftover `vault.enc.*.tmp` files (ignoring errors).

---

### 4.5 OS Secure Storage (`apps/desktop/src/secure-storage.ts`)

Define an injectable backend interface for clean unit testing:
```ts
export interface SafeStorageBackend {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}
```

Export `createElectronSecureStorage(options: { userDataDir: string; backend: SafeStorageBackend; allowEphemeralTestFallback?: boolean }): SecureStorageAdapter & { dispose(): void }`:

- Persists an encrypted JSON map (`Record<string, string>`) at `path.join(userDataDir, 'secrets.enc')` using atomic `tmp` + `fsync` + `rename` with `0o600` permissions (same atomic helper pattern as `vault-fs.ts`!).
- **Encryption Behavior:**
  - If `backend.isEncryptionAvailable()` is `true`:
    - Serialize JSON map to UTF-8 string → `backend.encryptString(json)` → write raw encrypted `Buffer` to `secrets.enc` prefixed with magic header `EWA_SS1\0` (8 bytes).
    - On read: verify magic header `EWA_SS1\0` → `backend.decryptString(payload)` → `JSON.parse`.
  - If `backend.isEncryptionAvailable()` is `false`:
    - **Default (`allowEphemeralTestFallback !== true`):** **Fail closed!** Throw `new Error('OS secure keyring is unavailable. Please unlock or install your system keyring (Keychain, DPAPI, or gnome-keyring/kwallet).')`. NEVER write plaintext secrets to disk!
    - **Headless Linux CI E2E ONLY (`allowEphemeralTestFallback === true`, passed by `main.ts` ONLY when `process.env.EWA_ELECTRON_E2E === '1'` AND `!app.isPackaged`):**
      - Derive a deterministic per-`userDataDir` 256-bit test key (stored in `<userData>/.e2e-test-key.bin` with `0o600`, NEVER enabled in packaged builds!) and encrypt `secrets.enc` with Node `crypto` AES-256-GCM (magic header `EWA_TS1\0` + 12-byte IV + 16-byte auth tag + ciphertext). That guarantees headless Linux CI `_electron` restarts work AND `secrets.enc` on disk still contains **zero** plaintext secrets!
- **Key & Value Validation:** Validate every `key` against `SECRET_KEY_RE` and `value.length <= MAX_SECRET_VALUE_BYTES`.
- **Concurrency Safety:** Serialize mutations (`setSecret`, `deleteSecret`, `clearAll`) through an internal promise queue so rapid parallel calls (e.g., `setSecret(VEK)` + `setSecret(THEME)`) never clobber each other!
- **`clearAll()`:** Clears in-memory cache and unlinks `secrets.enc` (and any `secrets.enc.*.tmp`, plus `.e2e-test-key.bin` if present).
- **`dispose()`:** Clears in-memory cache on app quit.

---

### 4.6 Sensitive Clipboard Auto-Clear (`apps/desktop/src/clipboard-manager.ts`)

Define an injectable interface:
```ts
export interface ClipboardBackend {
  readText(): string;
  writeText(text: string): void;
  clear(): void;
}
```

Export `createSensitiveClipboardManager(backend: ClipboardBackend)`:
- `copySensitive(text: string, autoClearMs = 30_000): void`:
  1. Clamps `autoClearMs` to `[1_000, 300_000]`.
  2. Cancels any existing pending timer.
  3. Writes `backend.writeText(text)`.
  4. Stores `lastCopiedHash = sha256Hex(text)` (never retains the plaintext OTP string!).
  5. Schedules `timer = setTimeout(() => clearIfOwned(), clampedMs)`.
- `clearIfOwned(): boolean`:
  - Cancels pending timer.
  - If `lastCopiedHash === null`, returns `false`.
  - Computes `currentHash = sha256Hex(backend.readText())`.
  - Resets `lastCopiedHash = null`.
  - If `currentHash === expectedHash`, calls `backend.clear()` and returns `true`; otherwise leaves the user's newer clipboard contents untouched and returns `false`.

---

### 4.7 Native File I/O & Biometrics (`apps/desktop/src/file-io.ts`, `apps/desktop/src/biometrics.ts`)

- **`file-io.ts`:**
  - `sanitizeFilename(raw: string): string`: strips path components via `path.basename(raw)`, removes control chars and `[/\\:*?"<>|]`, falls back to `'everywhere-auth-backup.ewa'` if empty.
  - `saveFile(window, filename, data)`:
    - Validates `data.byteLength <= MAX_EXPORT_FILE_BYTES`.
    - Calls `dialog.showSaveDialog(window, { title: 'Save Encrypted Backup', defaultPath: sanitizeFilename(filename), filters: [{ name: 'Everywhere Auth Backup', extensions: ['ewa'] }] })`.
    - If `canceled || !filePath`, returns `false`.
    - Writes atomically (`tmp` + `fsync` + `rename`, `0o600`) and returns `true`.
  - `pickFile(window, extensions)`:
    - Normalizes extensions by stripping leading `.` (e.g. `['.ewa']` → `['ewa']`).
    - Calls `dialog.showOpenDialog(window, { title: 'Select Encrypted Backup', properties: ['openFile'], filters: [{ name: 'Everywhere Auth Backup', extensions: cleanExts }] })`.
    - If `canceled || filePaths.length === 0`, returns `null`.
    - Checks `stat.size <= MAX_EXPORT_FILE_BYTES` **before** reading (throws descriptive error if oversized).
    - Reads file and returns `{ name: path.basename(selectedPath), data: new Uint8Array(buf) }`.
- **`biometrics.ts`:**
  - `isAvailable()`: returns `process.platform === 'darwin' && typeof systemPreferences.canPromptTouchID === 'function' && systemPreferences.canPromptTouchID()`.
  - `authenticate(reason: string)`: if `!isAvailable()` returns `false`; otherwise awaits `systemPreferences.promptTouchID(reason)` returning `true` on resolve, `false` on catch.

---

### 4.8 Electron Main & Preload (`apps/desktop/src/main.ts`, `apps/desktop/src/preload.ts`)

- **`preload.ts`:**
  - Maps `process.platform` (`'darwin' -> 'macos'`, `'win32' -> 'windows'`, else `'linux'`).
  - Exposes `window.everywhereAuth` via `contextBridge.exposeInMainWorld('everywhereAuth', bridge)` forwarding strictly to `ipcRenderer.invoke(IPC_CHANNELS.*)`.
  - Zero Node APIs, zero raw `ipcRenderer`, zero `process` object leaked to renderer!
- **`main.ts`:**
  1. Synchronously calls `registerAppScheme()` BEFORE `app.whenReady()`.
  2. Supports `process.env.EWA_USER_DATA_DIR`: if set (non-empty), calls `app.setPath('userData', path.resolve(process.env.EWA_USER_DATA_DIR))` before `app.whenReady()` so E2E tests have 100% isolated `userData` directories!
  3. Resolves `clientDistDir`: `path.resolve(__dirname, '../client-dist')` (works identically in dev, E2E, and packaged ASAR!).
  4. In `app.whenReady()`:
     - Calls `installAppProtocolHandler(clientDistDir)`.
     - Calls `installNetworkGuard(session.defaultSession)` (stores `getBlockedCount` on a module export or `globalThis` internal symbol only if needed; better yet, E2E can verify network blocking directly from the renderer + main process!).
     - Instantiates `vaultFs`, `secureStorage`, `clipboardManager`.
     - Registers all 12 `ipcMain.handle(channel, ...)` handlers wrapped in a `registerValidatedHandler(channel, schema, handler)` helper that:
       1. Verifies `isTrustedSenderUrl(event.senderFrame?.url)`.
       2. Parses args with Zod `schema.parse(...)`.
       3. Runs `handler(parsed, event)`.
     - Sets a minimal, clean native `Menu.setApplicationMenu(...)` (App menu on macOS + Edit menu with Undo/Redo/Cut/Copy/Paste/SelectAll + Window menu; **no** DevTools menu item in packaged builds, **no** external links).
     - Creates `BrowserWindow`:
       ```ts
       const win = new BrowserWindow({
         width: 1120,
         height: 760,
         minWidth: 380,
         minHeight: 560,
         title: 'Everywhere Auth',
         show: false,
         webPreferences: {
           preload: path.join(__dirname, 'preload.cjs'),
           contextIsolation: true,
           nodeIntegration: false,
           sandbox: true,
           webSecurity: true,
           allowRunningInsecureContent: false,
           devTools: !app.isPackaged,
         },
       });
       ```
     - Calls `hardenWebContents(win.webContents)`.
     - Shows window cleanly on `'ready-to-show'`.
     - Loads `${APP_ORIGIN}/index.html`.
  5. On `app.on('before-quit')`: calls `clipboardManager.clearIfOwned()` and `secureStorage.dispose()`.
  6. On `app.on('window-all-closed')`: quits on non-macOS (and in `EWA_ELECTRON_E2E === '1'` quits on all platforms cleanly).

---

### 4.9 Build Script (`apps/desktop/scripts/build.mjs`) & Packaging Config

- **`apps/desktop/scripts/build.mjs`:**
  1. Verifies `apps/client/dist/index.html` exists (throws clear message if not built yet).
  2. Cleanly copies `apps/client/dist` → `apps/desktop/client-dist` (`fs.rm` + `fs.cp(..., { recursive: true })`).
  3. Runs `esbuild.build` for:
     - `src/main.ts` → `dist/main.mjs` (`bundle: true`, `platform: 'node'`, `target: 'node22'`, `format: 'esm'`, `external: ['electron']`, `banner: { js: "import { createRequire as __ewaCreateRequire } from 'node:module';" }` only if needed — `zod` is pure ESM!).
     - `src/preload.ts` → `dist/preload.cjs` (`bundle: true`, `platform: 'node'`, `target: 'node22'`, `format: 'cjs'`, `external: ['electron']`).
- **`apps/desktop/electron-builder.yml`:**
  - `appId: com.everywhereauth.desktop`, `productName: Everywhere Auth`
  - `directories: { output: release, buildResources: build }`
  - `files: ["dist/**/*", "client-dist/**/*", "package.json"]`
  - `asar: true`
  - `mac`: `target: ["dmg"]`, `hardenedRuntime: true`, `gatekeeperAssess: false`, `entitlements: build/entitlements.mac.plist`, `entitlementsInherit: build/entitlements.mac.plist`, `category: public.app-category.utilities`
  - `win`: `target: ["nsis"]`
  - `nsis`: `oneClick: false`, `allowToChangeInstallationDirectory: true`, `perMachine: false`, `include: build/installer.nsh`
  - `linux`: `target: ["AppImage", "deb"]`, `category: Utility`, `deb: { afterRemove: build/linux-postrm.sh }`
- **`build/entitlements.mac.plist`:** Minimal Hardened Runtime entitlements (`com.apple.security.cs.allow-jit` for V8/WASM Argon2id, `com.apple.security.cs.allow-unsigned-executable-memory` if needed by V8/WASM — explicitly **NO** `com.apple.security.network.client` or `com.apple.security.network.server`!).
- **`build/installer.nsh`:**
  ```nsi
  !macro customUnInstall
    RMDir /r "$APPDATA\Everywhere Auth"
    RMDir /r "$LOCALAPPDATA\everywhere-auth-updater"
  !macroend
  ```
- **`build/linux-postrm.sh`:** Executable bash script handling `purge` case cleanly (removing `/etc/everywhere-auth` if any and printing cleanup reminder for user home `~/.config/Everywhere Auth`, since system `postrm` runs as root and shouldn't blindly traverse unrelated `/home/*` dirs unless purging the invoking user's `$SUDO_USER` config safely).

---

### 4.10 Renderer Electron Adapter (`apps/client/src/adapters/electron-adapter.ts` & `main.tsx`)

- **`apps/client/src/adapters/electron-adapter.ts`:**
  - Declares `interface ElectronBridgeApi` and `declare global { interface Window { everywhereAuth?: ElectronBridgeApi; } }`.
  - Exports `isElectronRuntime(): boolean`.
  - Exports `createElectronAdapter(): PlatformAdapter`:
    - Uses `new SystemClock()`.
    - Wraps `window.everywhereAuth.capabilities`, `secureStorage`, `vaultStorage`, `fileIO`, `clipboard`, `biometrics`.
    - `camera`: `{ checkPermission: async () => 'denied', scanQrCode: async () => null }` (desktop direct-to-manual mode).
    - Defensively normalizes `vaultStorage.readEncryptedVault()` / `fileIO.pickFile()` buffers via `new Uint8Array(...)` so renderer always receives a clean `Uint8Array`.
- **`apps/client/src/main.tsx`:**
  ```ts
  const testHarness = import.meta.env.VITE_ENABLE_TEST_BRIDGE === 'true' ? installTestBridge() : null;
  const adapter = testHarness
    ? testHarness.adapter
    : isElectronRuntime()
      ? createElectronAdapter()
      : createWebAdapter();
  ```
  - Zero `electron` imports in `apps/client`! `pnpm lint` and `pnpm build` remain 100% clean.

---

## 5. Required Automated Tests

### 5.1 Main-Process Unit Tests (`apps/desktop/test/`)
1. **`vault-fs.test.ts`:**
   - Returns `null` when `vault.enc` does not exist.
   - Writes and reads back identical bytes atomically; overwrites cleanly with zero leftover `.tmp` files.
   - Verifies `0o600` file permissions on POSIX (`process.platform !== 'win32'`).
   - Rejects payloads exceeding `MAX_VAULT_BYTES`.
   - `deleteVault()` removes `vault.enc` and any orphaned `vault.enc.*.tmp` files; idempotent when missing.
2. **`secure-storage.test.ts`:**
   - Round-trips `setSecret` / `getSecret` / `deleteSecret` / `clearAll` across fresh store instances using a mock `SafeStorageBackend`.
   - Asserts `secrets.enc` on disk contains **zero** plaintext secret values or key names.
   - Asserts **fail-closed** rejection when `isEncryptionAvailable() === false` and `allowEphemeralTestFallback` is `false`.
   - Tests `allowEphemeralTestFallback: true` produces AES-256-GCM ciphertext on disk (zero plaintext) and persists across instances.
   - Rejects invalid secret key names (e.g., `../evil`, empty string, `> 64` chars) and oversized values.
   - Verifies concurrent `Promise.all([setSecret('a', '1'), setSecret('b', '2')])` preserves both keys without race loss.
3. **`clipboard-manager.test.ts`:**
   - Uses Vitest fake timers (`vi.useFakeTimers()`): `copySensitive('123456', 30_000)` writes to clipboard and clears it at `30_000ms` when clipboard still equals `'123456'`.
   - If user copies `'other-text'` before `30_000ms`, timer does **NOT** clear `'other-text'`.
   - Copying a second code resets the timer and tracks only the new code.
   - `clearIfOwned()` clears immediately when unchanged and preserves when changed.
4. **`ipc-schema.test.ts`:**
   - Verifies `isTrustedSenderUrl` accepts `app://everywhere-auth/index.html` and rejects `https://`, `file://`, `app://other/`, `undefined`.
   - Verifies `resolveAssetPath` maps `/` → `index.html`, `/assets/index.js` → `<dist>/assets/index.js`, and rejects `../secret`, `/%2e%2e/secret`, `app://evil/index.html`, null bytes.
   - Verifies Zod schemas reject invalid keys, oversized `Uint8Array`, path-like extensions, and out-of-range `autoClearMs`.
5. **`network-guard.test.ts`:**
   - Verifies `isAllowedDesktopUrl` allows `app://everywhere-auth/index.html`, `data:image/png;base64,...`, `blob:app://everywhere-auth/uuid`, and blocks `https://example.com`, `http://127.0.0.1:8080`, `ws://localhost:1234`, `file:///etc/passwd`.

### 5.2 Real-Runtime Playwright `_electron` E2E Suite (`e2e/electron/desktop.spec.ts`)
Configured via `playwright.electron.config.ts` (`testDir: './e2e/electron'`, `workers: 1`, `timeout: 60_000`), launching real Electron (`_electron.launch({ args: [path.resolve('apps/desktop/dist/main.mjs')], env: { ...process.env, EWA_USER_DATA_DIR: tmpDir, EWA_ELECTRON_E2E: '1' } })`):

1. **Process & Sandbox Hardening Check:**
   - Asserts `window.everywhereAuth` is defined, `typeof (window as unknown as Record<string, unknown>).require === 'undefined'`, `typeof (window as unknown as Record<string, unknown>).process === 'undefined'`, and renderer URL starts with `app://everywhere-auth/`.
2. **Add Account, Live Code, Copy & Real OS Clipboard Check:**
   - Verifies desktop direct-to-manual form opens on `+ Add Account`.
   - Adds **GitHub** (`alice@acme.io`, `GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ`) and **Gmail** (`alice@gmail.com`, `JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP`).
   - Opens GitHub Code Detail modal, clicks **Copy Code**, verifies real Electron `clipboard.readText()` matches the displayed 6-digit OTP!
3. **Zero Plaintext on Disk Verification:**
   - Reads `<tmpDir>/vault.enc` and `<tmpDir>/secrets.enc` directly via Node `fs.readFileSync`.
   - Asserts both files exist and **neither** contains `GEZDGNBVGY3TQOJQ`, `JBSWY3DPEHPK3PXP`, `alice@acme.io`, `GitHub`, or `Gmail`!
4. **Encrypted Persistence Across App Restarts:**
   - Closes the Electron app cleanly, relaunches a brand-new Electron instance pointing at the **same** `EWA_USER_DATA_DIR`.
   - Asserts both **GitHub** and **Gmail** tiles load automatically from encrypted disk storage!
5. **Native Export, Zero-Plaintext `.ewa`, Delete & Import Conflict Resolution:**
   - Stubs `dialog.showSaveDialog` via `electronApp.evaluate(...)` to return `<tmpDir>/backup.ewa`; exports encrypted `.ewa` via Hamburger Menu → Export Credentials; verifies `<tmpDir>/backup.ewa` exists on disk and contains **zero** plaintext secrets/emails/names.
   - Deletes Gmail via double confirmation.
   - Stubs `dialog.showOpenDialog` to return `<tmpDir>/backup.ewa`; imports via Hamburger Menu → Import Accounts; tests wrong passphrase error → retry with correct passphrase → Keep Both → verifies `GitHub (2)` and restored `Gmail` appear!
6. **Network Isolation Verification (NFR 1):**
   - Evaluates `fetch('https://example.com')` inside the renderer and asserts it rejects (blocked by CSP + `network-guard`).
7. **Wipe All Local Data:**
   - Opens Security & App Lock → Danger Zone → Wipe All Local Data → Confirm Permanent Wipe.
   - Verifies UI resets to Empty State (`empty-state`) and existing accounts are gone even after restart!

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
pnpm test:e2e:electron
pnpm --filter @everywhere-auth/desktop package:dir
```

### Exit Criteria Checklist
- [ ] `apps/desktop` builds cleanly via `pnpm build` (`dist/main.mjs`, `dist/preload.cjs`, `client-dist/`), and production `apps/client/dist` remains free of `__EWA_TEST__`.
- [ ] Privileged `app://everywhere-auth` protocol serves `client-dist` with strict HTTP CSP (`connect-src 'none'`, `frame-ancestors 'none'`, `'wasm-unsafe-eval'`, `worker-src 'self'`) and path-traversal protection.
- [ ] `BrowserWindow` enforces `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`; every IPC handler verifies sender origin and Zod schemas.
- [ ] `vault.enc` and `secrets.enc` use atomic writes (`0o600`), fail closed if OS keyring is unavailable (in normal mode), and contain zero plaintext secrets on disk.
- [ ] Sensitive clipboard auto-clears after 30s only if unchanged, and clears owned OTP on quit.
- [ ] Zero Electron imports in `packages/core`, `packages/platform`, `packages/ui`, or `apps/client`.
- [ ] All unit tests (`pnpm test`), Playwright Web E2E (`pnpm test:e2e`), Playwright `_electron` E2E (`pnpm test:e2e:electron`), and unpacked desktop packaging (`package:dir`) pass cleanly.
- [ ] `docs/PROGRESS.md` updated: `M3` status set to `READY_FOR_REVIEW` with verified command output summary.
