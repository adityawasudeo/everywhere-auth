import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  powerMonitor,
  safeStorage,
  session,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron';
import { ZodError, type ZodType } from 'zod';
import { authenticateWithBiometrics, isBiometricsAvailable } from './biometrics.js';
import { createSensitiveClipboardManager, type ClipboardBackend } from './clipboard-manager.js';
import { pickFileWithDialog, saveFileWithDialog } from './file-io.js';
import {
  APP_ORIGIN,
  BiometricsAuthSchema,
  ClipboardCopySchema,
  FilePickSchema,
  FileSaveSchema,
  IPC_CHANNELS,
  isTrustedSenderUrl,
  SecretKeySchema,
  SecretSetSchema,
  SyncHttpRequestSchema,
  SyncOriginUrlSchema,
  VaultWriteSchema,
} from './ipc-schema.js';
import { hardenWebContents, installNetworkGuard } from './network-guard.js';
import { installAppProtocolHandler, registerAppScheme } from './protocol.js';
import { createElectronSecureStorage } from './secure-storage.js';
import {
  executeDesktopSyncRequest,
  extractPinnedOriginFromConfigJson,
  normalizeSyncOrigin,
} from './sync-http.js';
import { createVaultFileStore } from './vault-fs.js';

app.setName('Everywhere Auth');
app.enableSandbox();

// Disable Chromium background network services in standalone offline mode (NFR 1).
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('dns-prefetch-disable');
app.commandLine.appendSwitch(
  'disable-features',
  'AutofillServerCommunication,CertificateTransparencyComponentUpdater,MediaRouter,OptimizationHints,Translate'
);

registerAppScheme();

const isE2eMode = process.env.EWA_ELECTRON_E2E === '1' && !app.isPackaged;

if (
  !app.isPackaged &&
  process.env.EWA_USER_DATA_DIR &&
  process.env.EWA_USER_DATA_DIR.trim() !== ''
) {
  app.setPath('userData', path.resolve(process.env.EWA_USER_DATA_DIR));
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDistDir = path.resolve(__dirname, '../client-dist');

let mainWindow: BrowserWindow | null = null;

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  if (
    !mainWindow ||
    mainWindow.isDestroyed() ||
    event.sender !== mainWindow.webContents ||
    event.senderFrame !== event.sender.mainFrame ||
    !isTrustedSenderUrl(event.senderFrame?.url)
  ) {
    throw new Error('Untrusted IPC sender origin');
  }
}

function toSafeIpcError(err: unknown): Error {
  if (err instanceof ZodError) {
    return new Error('Invalid IPC request payload.');
  }
  if (err instanceof Error) {
    const msg = err.message;
    // Allow known domain messages while stripping raw OS/filesystem errors containing host paths.
    if (
      msg === 'Untrusted IPC sender origin' ||
      msg.includes('OS secure keyring is unavailable') ||
      msg.includes('exceeds the 16 MiB size limit') ||
      msg.includes('exceeds maximum') ||
      msg.includes('Invalid secret key') ||
      msg.includes('Corrupted') ||
      msg.includes('Target path is not a regular file') ||
      msg.startsWith('Sync request ') ||
      msg.startsWith('Sync server must use HTTPS') ||
      msg.startsWith('Sync response exceeds') ||
      msg.startsWith('Disallowed sync request header:')
    ) {
      return new Error(msg);
    }
  }
  return new Error('Desktop operation failed.');
}

function registerValidatedHandler<TInput, TResult>(
  channel: string,
  schema: ZodType<TInput> | null,
  handler: (input: TInput, event: IpcMainInvokeEvent) => Promise<TResult> | TResult
): void {
  ipcMain.handle(channel, async (event, rawArg) => {
    try {
      assertTrustedSender(event);
      const parsed = schema ? schema.parse(rawArg) : (undefined as TInput);
      return await handler(parsed, event);
    } catch (err) {
      throw toSafeIpcError(err);
    }
  });
}

function createElectronClipboardBackend(): ClipboardBackend {
  return {
    readText: () => clipboard.readText(),
    writeText: (text: string) => clipboard.writeText(text),
    clear: () => clipboard.clear(),
    writeConcealed: (text: string) => {
      clipboard.writeText(text);
      try {
        if (process.platform === 'darwin') {
          // Prevent macOS Universal Clipboard (iCloud) & clipboard managers from syncing/storing OTPs.
          clipboard.writeBuffer('org.nspasteboard.ConcealedType', Buffer.alloc(0));
          clipboard.writeBuffer('org.nspasteboard.TransientType', Buffer.alloc(0));
        } else if (process.platform === 'win32') {
          // Prevent Windows Clipboard History (Win+V) and Cloud Clipboard sync.
          const zeroDword = Buffer.alloc(4, 0);
          clipboard.writeBuffer('ExcludeClipboardContentFromMonitorProcessing', zeroDword);
          clipboard.writeBuffer('CanIncludeInClipboardHistory', zeroDword);
          clipboard.writeBuffer('CanUploadToCloudClipboard', zeroDword);
        }
        // Some Electron versions reset plain-text pasteboard types on writeBuffer(); restore text if cleared.
        if (clipboard.readText() !== text) {
          clipboard.writeText(text);
        }
      } catch {
        clipboard.writeText(text);
      }
    },
  };
}

function buildApplicationMenu(): Menu {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: 'about' as const },
              { type: 'separator' as const },
              { role: 'hide' as const },
              { role: 'hideOthers' as const },
              { role: 'unhide' as const },
              { type: 'separator' as const },
              { role: 'quit' as const },
            ],
          },
        ]
      : []),
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'close' }],
    },
  ];
  return Menu.buildFromTemplate(template);
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 380,
    minHeight: 560,
    title: 'Everywhere Auth',
    show: false,
    skipTaskbar: isE2eMode,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });

  if (!isE2eMode) {
    win.once('ready-to-show', () => {
      win.show();
    });
  }

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  win.loadURL(`${APP_ORIGIN}/index.html`).catch((err) => {
    console.error('Failed to load Everywhere Auth renderer:', err);
  });
  return win;
}

if (gotSingleInstanceLock) {
  app.on('open-url', (event) => {
    event.preventDefault();
  });

  app.on('web-contents-created', (_event, contents) => {
    hardenWebContents(contents);
  });

  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app
    .whenReady()
    .then(() => {
      if (isE2eMode && process.platform === 'darwin') {
        app.dock?.hide();
      }
      installAppProtocolHandler(clientDistDir);
      installNetworkGuard(session.defaultSession);

      const userDataDir = app.getPath('userData');
      const vaultFs = createVaultFileStore(userDataDir);
      const secureStorage = createElectronSecureStorage({
        userDataDir,
        backend: safeStorage,
        allowEphemeralTestFallback: isE2eMode,
      });
      const clipboardManager = createSensitiveClipboardManager(createElectronClipboardBackend());

      let authorizedSyncOrigin: string | null = null;

      registerValidatedHandler(IPC_CHANNELS.SECURE_GET, SecretKeySchema, (key) =>
        secureStorage.getSecret(key)
      );
      registerValidatedHandler(IPC_CHANNELS.SECURE_SET, SecretSetSchema, ({ key, value }) =>
        secureStorage.setSecret(key, value)
      );
      registerValidatedHandler(IPC_CHANNELS.SECURE_DELETE, SecretKeySchema, (key) =>
        secureStorage.deleteSecret(key)
      );
      registerValidatedHandler(IPC_CHANNELS.SECURE_CLEAR_ALL, null, async () => {
        authorizedSyncOrigin = null;
        await secureStorage.clearAll();
      });

      registerValidatedHandler(IPC_CHANNELS.VAULT_READ, null, () => vaultFs.readEncryptedVault());
      registerValidatedHandler(IPC_CHANNELS.VAULT_WRITE, VaultWriteSchema, (data) =>
        vaultFs.writeEncryptedVault(data)
      );
      registerValidatedHandler(IPC_CHANNELS.VAULT_DELETE, null, () => vaultFs.deleteVault());

      registerValidatedHandler(
        IPC_CHANNELS.FILE_SAVE,
        FileSaveSchema,
        async ({ filename, data }, event) => {
          const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
          if (!win || win.isDestroyed()) {
            return false;
          }
          return saveFileWithDialog(win, filename, data);
        }
      );

      registerValidatedHandler(
        IPC_CHANNELS.FILE_PICK,
        FilePickSchema,
        async (extensions, event) => {
          const win = BrowserWindow.fromWebContents(event.sender) ?? mainWindow;
          if (!win || win.isDestroyed()) {
            return null;
          }
          return pickFileWithDialog(win, extensions);
        }
      );

      registerValidatedHandler(
        IPC_CHANNELS.CLIPBOARD_COPY,
        ClipboardCopySchema,
        ({ text, autoClearMs }) => {
          clipboardManager.copySensitive(text, autoClearMs);
        }
      );

      registerValidatedHandler(IPC_CHANNELS.BIOMETRICS_AVAILABLE, null, () =>
        isBiometricsAvailable()
      );
      registerValidatedHandler(IPC_CHANNELS.BIOMETRICS_AUTH, BiometricsAuthSchema, (reason) =>
        authenticateWithBiometrics(reason)
      );

      registerValidatedHandler(IPC_CHANNELS.SYNC_AUTHORIZE_ORIGIN, SyncOriginUrlSchema, (url) => {
        try {
          authorizedSyncOrigin = normalizeSyncOrigin(url);
          return true;
        } catch {
          return false;
        }
      });

      registerValidatedHandler(IPC_CHANNELS.SYNC_REVOKE_ORIGIN, null, () => {
        authorizedSyncOrigin = null;
      });

      registerValidatedHandler(IPC_CHANNELS.SYNC_REQUEST, SyncHttpRequestSchema, (req) =>
        executeDesktopSyncRequest(req, {
          getPinnedOrigin: async () =>
            extractPinnedOriginFromConfigJson(
              await secureStorage.getSecret('ewa_sync_config_v1')
            ) ?? authorizedSyncOrigin,
        })
      );

      Menu.setApplicationMenu(buildApplicationMenu());
      mainWindow = createMainWindow();

      powerMonitor.on('suspend', () => {
        clipboardManager.clearIfOwned();
      });
      powerMonitor.on('lock-screen', () => {
        clipboardManager.clearIfOwned();
      });

      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
          mainWindow = createMainWindow();
        } else if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) {
            mainWindow.restore();
          }
          mainWindow.show();
          mainWindow.focus();
        }
      });

      const cleanupSensitiveState = () => {
        clipboardManager.clearIfOwned();
        secureStorage.dispose();
      };
      app.on('before-quit', cleanupSensitiveState);
      app.on('will-quit', cleanupSensitiveState);
    })
    .catch((err) => {
      console.error('Fatal error during Everywhere Auth startup:', err);
      app.quit();
    });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || isE2eMode) {
      app.quit();
    }
  });
}
