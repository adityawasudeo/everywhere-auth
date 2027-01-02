import { KeychainAccess } from '@aparajita/capacitor-secure-storage';
import { BarcodeFormat } from '@capacitor-mlkit/barcode-scanning';
import { Directory } from '@capacitor/filesystem';
import { ControllableTestClock } from '@everywhere-auth/platform';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  base64ToBytes,
  bytesToBase64,
  createCapacitorAdapterWithPlugins,
  MAX_EXPORT_FILE_BYTES,
  MAX_SECRET_VALUE_BYTES,
  MAX_VAULT_BYTES,
  sanitizeExportFilename,
  type CapacitorPluginDeps,
} from '../src/adapters/capacitor-adapter.js';

function createMocks(platform: 'ios' | 'android' = 'ios') {
  const clock = new ControllableTestClock(1_700_000_000_000);
  const secrets = new Map<string, string>();
  const files = new Map<string, string>();

  const secureStorage = {
    setKeyPrefix: vi.fn(async (_prefix: string) => undefined),
    setSynchronize: vi.fn(async (_sync: boolean) => undefined),
    setDefaultKeychainAccess: vi.fn(async (_access: KeychainAccess) => undefined),
    get: vi.fn(async (key: string, _convertDate?: boolean) =>
      secrets.has(key) ? secrets.get(key)! : null
    ),
    set: vi.fn(async (key: string, value: string, _convertDate?: boolean) => {
      secrets.set(key, value);
    }),
    remove: vi.fn(async (key: string) => {
      if (!secrets.has(key)) {
        throw new Error('Item not found');
      }
      secrets.delete(key);
    }),
    clear: vi.fn(async () => {
      secrets.clear();
    }),
  };

  const filesystem = {
    readFile: vi.fn(async ({ path, directory }: { path: string; directory: Directory }) => {
      const k = `${directory}:${path}`;
      if (!files.has(k)) {
        throw new Error('File does not exist');
      }
      return { data: files.get(k)! };
    }),
    writeFile: vi.fn(
      async ({ path, data, directory }: { path: string; data: string; directory: Directory }) => {
        files.set(`${directory}:${path}`, data);
      }
    ),
    rename: vi.fn(
      async ({ from, to, directory }: { from: string; to: string; directory: Directory }) => {
        const src = `${directory}:${from}`;
        const dst = `${directory}:${to}`;
        if (!files.has(src)) {
          throw new Error('ENOENT: source missing');
        }
        files.set(dst, files.get(src)!);
        files.delete(src);
      }
    ),
    deleteFile: vi.fn(async ({ path, directory }: { path: string; directory?: Directory }) => {
      const k = directory ? `${directory}:${path}` : path;
      if (!files.has(k)) {
        throw new Error('File does not exist');
      }
      files.delete(k);
    }),
    rmdir: vi.fn(async ({ path, directory }: { path: string; directory: Directory }) => {
      const prefix = `${directory}:${path}/`;
      for (const k of Array.from(files.keys())) {
        if (k.startsWith(prefix)) {
          files.delete(k);
        }
      }
    }),
    getUri: vi.fn(async ({ path, directory }: { path: string; directory: Directory }) => ({
      uri: `file:///${directory}/${path}`,
    })),
  };

  const share = {
    share: vi.fn(async () => ({})),
  };

  const filePicker = {
    pickFiles: vi.fn(async () => ({
      files: [] as Array<{ name?: string; size?: number; data?: string; path?: string }>,
    })),
  };

  const barcodeScanner = {
    checkPermissions: vi.fn(async () => ({ camera: 'prompt' })),
    requestPermissions: vi.fn(async () => ({ camera: 'granted' })),
    scan: vi.fn(async () => ({
      barcodes: [{ rawValue: 'otpauth://totp/GitHub:alice@example.com?secret=JBSWY3DPEHPK3PXP' }],
    })),
  };

  let clipboardValue = '';
  const clipboard = {
    write: vi.fn(async ({ string }: { string: string }) => {
      clipboardValue = string;
    }),
    read: vi.fn(async () => ({ value: clipboardValue })),
  };

  const sensitiveClipboard = {
    copySensitive: vi.fn(async ({ text }: { text: string; autoClearMs: number }) => {
      clipboardValue = text;
    }),
  };

  const biometricAuth = {
    checkBiometry: vi.fn(async () => ({ isAvailable: true })),
    authenticate: vi.fn(async () => undefined),
  };

  const deps: CapacitorPluginDeps = {
    getPlatform: () => platform,
    clock,
    keychainAccessWhenUnlockedThisDeviceOnly: KeychainAccess.whenUnlockedThisDeviceOnly,
    libraryNoCloudDirectory: Directory.LibraryNoCloud,
    cacheDirectory: Directory.Cache,
    qrBarcodeFormat: BarcodeFormat.QrCode,
    secureStorage,
    filesystem,
    share,
    filePicker,
    barcodeScanner,
    clipboard,
    sensitiveClipboard,
    biometricAuth,
  };

  return {
    adapter: createCapacitorAdapterWithPlugins(deps),
    deps,
    clock,
    secrets,
    files,
    setClipboardValue: (val: string) => {
      clipboardValue = val;
    },
    getClipboardValue: () => clipboardValue,
  };
}

describe('capacitor-adapter', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  describe('capabilities', () => {
    it('maps ios and android platforms correctly', () => {
      const ios = createMocks('ios');
      expect(ios.adapter.capabilities).toEqual({
        platform: 'ios',
        hasLiveQrScanner: true,
        hasBiometrics: true,
        supportsClipboardAutoClear: true,
        supportsSync: false,
      });

      const android = createMocks('android');
      expect(android.adapter.capabilities).toEqual({
        platform: 'android',
        hasLiveQrScanner: true,
        hasBiometrics: true,
        supportsClipboardAutoClear: true,
        supportsSync: false,
      });
    });
  });

  describe('secureStorage', () => {
    it('configures prefix, synchronize=false, and iOS keychain access once across concurrent calls', async () => {
      const { adapter, deps } = createMocks('ios');

      await Promise.all([
        adapter.secureStorage.setSecret('vek_1', 'alpha'),
        adapter.secureStorage.getSecret('vek_1'),
        adapter.secureStorage.getSecret('missing'),
      ]);

      expect(deps.secureStorage.setKeyPrefix).toHaveBeenCalledTimes(1);
      expect(deps.secureStorage.setKeyPrefix).toHaveBeenCalledWith('ewa_');
      expect(deps.secureStorage.setSynchronize).toHaveBeenCalledTimes(1);
      expect(deps.secureStorage.setSynchronize).toHaveBeenCalledWith(false);
      expect(deps.secureStorage.setDefaultKeychainAccess).toHaveBeenCalledTimes(1);
      expect(deps.secureStorage.setDefaultKeychainAccess).toHaveBeenCalledWith(
        KeychainAccess.whenUnlockedThisDeviceOnly
      );
    });

    it('skips setDefaultKeychainAccess on android', async () => {
      const { adapter, deps } = createMocks('android');
      await adapter.secureStorage.setSecret('vek_1', 'beta');
      expect(deps.secureStorage.setDefaultKeychainAccess).not.toHaveBeenCalled();
    });

    it('retries configuration if the first attempt fails transiently', async () => {
      const { adapter, deps } = createMocks('ios');
      vi.mocked(deps.secureStorage.setKeyPrefix)
        .mockRejectedValueOnce(new Error('transient keychain error'))
        .mockResolvedValueOnce(undefined);

      await expect(adapter.secureStorage.getSecret('vek_1')).rejects.toThrow(
        'transient keychain error'
      );
      await expect(adapter.secureStorage.getSecret('vek_1')).resolves.toBeNull();
      expect(deps.secureStorage.setKeyPrefix).toHaveBeenCalledTimes(2);
    });

    it('rejects invalid and reserved keys and oversized values', async () => {
      const { adapter } = createMocks('ios');
      for (const badKey of [
        '',
        '../evil',
        '__proto__',
        'constructor',
        'prototype',
        'a'.repeat(65),
      ]) {
        await expect(adapter.secureStorage.setSecret(badKey, 'val')).rejects.toThrow(
          'Invalid secure storage key'
        );
        await expect(adapter.secureStorage.getSecret(badKey)).rejects.toThrow(
          'Invalid secure storage key'
        );
      }

      const oversized = 'x'.repeat(MAX_SECRET_VALUE_BYTES + 1);
      await expect(adapter.secureStorage.setSecret('ok_key', oversized)).rejects.toThrow(/64 KiB/);
    });

    it('gets, deletes (ignoring missing), disables Date coercion, and clears all secrets', async () => {
      const { adapter, deps } = createMocks('ios');
      await adapter.secureStorage.setSecret('vek', 'secret-val');
      expect(deps.secureStorage.set).toHaveBeenCalledWith('vek', 'secret-val', false);
      expect(await adapter.secureStorage.getSecret('vek')).toBe('secret-val');
      expect(deps.secureStorage.get).toHaveBeenCalledWith('vek', false);
      await adapter.secureStorage.deleteSecret('vek');
      expect(await adapter.secureStorage.getSecret('vek')).toBeNull();
      await expect(adapter.secureStorage.deleteSecret('does_not_exist')).resolves.toBeUndefined();
      await adapter.secureStorage.setSecret('k1', 'v1');
      await adapter.secureStorage.clearAll();
      expect(await adapter.secureStorage.getSecret('k1')).toBeNull();
    });
  });

  describe('vaultStorage', () => {
    it('uses Directory.LibraryNoCloud and round-trips large (>100 KiB) payloads atomically', async () => {
      const { adapter, deps, files } = createMocks('ios');
      expect(await adapter.vaultStorage.readEncryptedVault()).toBeNull();

      const payload = new Uint8Array(120 * 1024);
      for (let i = 0; i < payload.length; i += 1) {
        payload[i] = i % 256;
      }

      await adapter.vaultStorage.writeEncryptedVault(payload);
      expect(deps.filesystem.writeFile).toHaveBeenCalledWith(
        expect.objectContaining({
          path: 'vault.enc.tmp',
          directory: Directory.LibraryNoCloud,
        })
      );
      expect(deps.filesystem.rename).toHaveBeenCalledWith({
        from: 'vault.enc.tmp',
        to: 'vault.enc',
        directory: Directory.LibraryNoCloud,
      });
      expect(files.has(`${Directory.LibraryNoCloud}:vault.enc.tmp`)).toBe(false);

      const readBack = await adapter.vaultStorage.readEncryptedVault();
      expect(readBack).toEqual(payload);
    });

    it('fails closed on non-not-found I/O errors during read', async () => {
      const { adapter, deps } = createMocks('ios');
      vi.mocked(deps.filesystem.readFile).mockRejectedValueOnce(
        new Error('EACCES: permission denied')
      );
      await expect(adapter.vaultStorage.readEncryptedVault()).rejects.toThrow('permission denied');
    });

    it('rejects oversized vault writes and cleans up tmp file on write or rename failure', async () => {
      const { adapter, deps, files } = createMocks('ios');
      await expect(
        adapter.vaultStorage.writeEncryptedVault(new Uint8Array(MAX_VAULT_BYTES + 1))
      ).rejects.toThrow(/32 MiB/);

      vi.mocked(deps.filesystem.writeFile).mockImplementationOnce(async ({ path, directory }) => {
        files.set(`${directory}:${path}`, 'partial');
        throw new Error('disk write failed');
      });
      await expect(
        adapter.vaultStorage.writeEncryptedVault(new Uint8Array([1, 2, 3]))
      ).rejects.toThrow('disk write failed');
      expect(files.has(`${Directory.LibraryNoCloud}:vault.enc.tmp`)).toBe(false);

      vi.mocked(deps.filesystem.rename).mockRejectedValueOnce(new Error('disk full'));
      await expect(
        adapter.vaultStorage.writeEncryptedVault(new Uint8Array([1, 2, 3]))
      ).rejects.toThrow('disk full');
      expect(files.has(`${Directory.LibraryNoCloud}:vault.enc.tmp`)).toBe(false);
    });

    it('rejects non-string read payloads and invalid base64', async () => {
      const { adapter, deps } = createMocks('ios');
      vi.mocked(deps.filesystem.readFile).mockResolvedValueOnce({
        data: new Blob(['binary']),
      });
      await expect(adapter.vaultStorage.readEncryptedVault()).rejects.toThrow(/non-string/);

      expect(() => base64ToBytes('not!valid')).toThrow(/Invalid base64/);
      expect(() => base64ToBytes('abc')).toThrow(/Invalid base64/);
      expect(base64ToBytes('AQID\n')).toEqual(new Uint8Array([1, 2, 3]));
    });

    it('serializes concurrent writes in order', async () => {
      const { adapter, deps } = createMocks('ios');
      const events: string[] = [];
      vi.mocked(deps.filesystem.writeFile).mockImplementation(async ({ data }) => {
        events.push(`write:${data}`);
        await Promise.resolve();
      });
      vi.mocked(deps.filesystem.rename).mockImplementation(async () => {
        events.push('rename');
      });

      await Promise.all([
        adapter.vaultStorage.writeEncryptedVault(new Uint8Array([1])),
        adapter.vaultStorage.writeEncryptedVault(new Uint8Array([2])),
      ]);

      expect(events).toEqual([
        `write:${bytesToBase64(new Uint8Array([1]))}`,
        'rename',
        `write:${bytesToBase64(new Uint8Array([2]))}`,
        'rename',
      ]);
    });

    it('deletes vault.enc, vault.enc.tmp, and cached export directory ignoring missing files', async () => {
      const { adapter, deps } = createMocks('ios');
      await expect(adapter.vaultStorage.deleteVault()).resolves.toBeUndefined();
      expect(deps.filesystem.deleteFile).toHaveBeenCalledTimes(2);
      expect(deps.filesystem.rmdir).toHaveBeenCalledWith({
        path: 'ewa-exports',
        directory: Directory.Cache,
        recursive: true,
      });
    });
  });

  describe('fileIO', () => {
    it('sanitizes traversal filenames', () => {
      expect(sanitizeExportFilename('../../evil/my backup.ewa')).toBe('my_backup.ewa');
      expect(sanitizeExportFilename('...hidden.ewa')).toBe('hidden.ewa');
      expect(sanitizeExportFilename('')).toBe('everywhere-auth-backup.ewa');
    });

    it('saves via Share Sheet, returns false on cancel, and always cleans up temp cache file', async () => {
      const { adapter, deps, files } = createMocks('ios');
      const data = new Uint8Array([10, 20, 30]);

      expect(
        await adapter.fileIO.saveFile('../../backup.ewa', data, 'application/octet-stream')
      ).toBe(true);
      expect(deps.share.share).toHaveBeenCalledWith(
        expect.objectContaining({
          url: expect.stringContaining(`file:///${Directory.Cache}/ewa-exports/ewa-export-`),
        })
      );
      expect(files.size).toBe(0);

      vi.mocked(deps.share.share).mockRejectedValueOnce(new Error('Share canceled'));
      expect(await adapter.fileIO.saveFile('backup.ewa', data, 'application/octet-stream')).toBe(
        false
      );
      expect(files.size).toBe(0);

      vi.mocked(deps.share.share).mockRejectedValueOnce(new Error('Unexpected share failure'));
      await expect(
        adapter.fileIO.saveFile('backup.ewa', data, 'application/octet-stream')
      ).rejects.toThrow('Unexpected share failure');
      expect(files.size).toBe(0);
    });

    it('enforces 16 MiB cap on saveFile and pickFile', async () => {
      const { adapter, deps } = createMocks('ios');
      await expect(
        adapter.fileIO.saveFile(
          'big.ewa',
          new Uint8Array(MAX_EXPORT_FILE_BYTES + 1),
          'application/octet-stream'
        )
      ).rejects.toThrow(/16 MiB/);

      vi.mocked(deps.filePicker.pickFiles).mockResolvedValueOnce({
        files: [{ name: 'big.ewa', size: MAX_EXPORT_FILE_BYTES + 1, data: '' }],
      });
      await expect(adapter.fileIO.pickFile(['.ewa'])).rejects.toThrow(/16 MiB/);
    });

    it('handles pickFile cancel, empty result, and valid base64 decode', async () => {
      const { adapter, deps } = createMocks('ios');
      vi.mocked(deps.filePicker.pickFiles).mockRejectedValueOnce(new Error('pickFiles canceled'));
      expect(await adapter.fileIO.pickFile(['.ewa'])).toBeNull();

      vi.mocked(deps.filePicker.pickFiles).mockResolvedValueOnce({ files: [] });
      expect(await adapter.fileIO.pickFile(['.ewa'])).toBeNull();

      vi.mocked(deps.filePicker.pickFiles).mockResolvedValueOnce({
        files: [{ name: 'missing-data.ewa', size: 10 }],
      });
      await expect(adapter.fileIO.pickFile(['.ewa'])).rejects.toThrow(/could not be read/);

      const expected = new Uint8Array([1, 2, 3, 4, 5]);
      vi.mocked(deps.filePicker.pickFiles).mockResolvedValueOnce({
        files: [
          {
            name: 'vault.ewa',
            size: expected.byteLength,
            data: bytesToBase64(expected),
            path: 'file:///var/mobile/Caches/uuid/vault.ewa',
          },
        ],
      });
      expect(await adapter.fileIO.pickFile(['.ewa'])).toEqual({
        name: 'vault.ewa',
        data: expected,
      });
      expect(deps.filesystem.deleteFile).toHaveBeenCalledWith({
        path: 'file:///var/mobile/Caches/uuid/vault.ewa',
      });
    });
  });

  describe('camera', () => {
    it('maps camera permissions accurately', async () => {
      const { adapter, deps } = createMocks('ios');
      vi.mocked(deps.barcodeScanner.checkPermissions)
        .mockResolvedValueOnce({ camera: 'granted' })
        .mockResolvedValueOnce({ camera: 'limited' })
        .mockResolvedValueOnce({ camera: 'denied' })
        .mockResolvedValueOnce({ camera: 'prompt' })
        .mockResolvedValueOnce({ camera: 'prompt-with-rationale' });

      expect(await adapter.camera.checkPermission()).toBe('granted');
      expect(await adapter.camera.checkPermission()).toBe('granted');
      expect(await adapter.camera.checkPermission()).toBe('denied');
      expect(await adapter.camera.checkPermission()).toBe('prompt');
      expect(await adapter.camera.checkPermission()).toBe('prompt');
    });

    it('requests permission when prompt, returns null on deny/cancel, and returns rawValue when granted', async () => {
      const { adapter, deps } = createMocks('ios');
      const scanned = await adapter.camera.scanQrCode();
      expect(deps.barcodeScanner.requestPermissions).toHaveBeenCalledTimes(1);
      expect(scanned).toBe('otpauth://totp/GitHub:alice@example.com?secret=JBSWY3DPEHPK3PXP');

      vi.mocked(deps.barcodeScanner.checkPermissions).mockResolvedValueOnce({ camera: 'denied' });
      vi.mocked(deps.barcodeScanner.requestPermissions).mockResolvedValueOnce({ camera: 'denied' });
      expect(await adapter.camera.scanQrCode()).toBeNull();

      vi.mocked(deps.barcodeScanner.checkPermissions).mockResolvedValueOnce({ camera: 'granted' });
      vi.mocked(deps.barcodeScanner.scan).mockRejectedValueOnce(new Error('Scan canceled'));
      expect(await adapter.camera.scanQrCode()).toBeNull();
    });
  });

  describe('clipboard', () => {
    it('on iOS relies on OS UIPasteboard expirationDate without calling Clipboard.read()', async () => {
      vi.useFakeTimers();
      const { adapter, deps, getClipboardValue } = createMocks('ios');

      await adapter.clipboard.copySensitive('123456', 100); // clamped to 1_000 ms
      expect(deps.sensitiveClipboard?.copySensitive).toHaveBeenCalledWith({
        text: '123456',
        autoClearMs: 1_000,
      });
      expect(getClipboardValue()).toBe('123456');

      await vi.advanceTimersByTimeAsync(5_000);
      // Must NOT invoke Clipboard.read() on iOS when native expirationDate succeeded,
      // preventing iOS 16+ system paste-permission prompts on unrelated clipboard items.
      expect(deps.clipboard.read).not.toHaveBeenCalled();
    });

    it('on Android uses SensitiveClipboard and auto-clears matching content after clamped timeout', async () => {
      vi.useFakeTimers();
      const { adapter, deps, getClipboardValue } = createMocks('android');

      await adapter.clipboard.copySensitive('123456', 100); // clamped to 1_000 ms
      expect(deps.sensitiveClipboard?.copySensitive).toHaveBeenCalledWith({
        text: '123456',
        autoClearMs: 1_000,
      });
      expect(getClipboardValue()).toBe('123456');

      await vi.advanceTimersByTimeAsync(999);
      expect(getClipboardValue()).toBe('123456');

      await vi.advanceTimersByTimeAsync(1);
      vi.useRealTimers();
      await vi.waitFor(() => {
        expect(getClipboardValue()).toBe('');
      });
    });

    it('on Android prefers native clearSensitiveIfMatching without reading foreign clipboard into JS', async () => {
      vi.useFakeTimers();
      const { adapter, deps, setClipboardValue } = createMocks('android');
      const clearNative = vi.fn(async () => {
        setClipboardValue('');
        return { cleared: true };
      });
      deps.sensitiveClipboard!.clearSensitiveIfMatching = clearNative;

      await adapter.clipboard.copySensitive('123456', 1_000);
      await vi.advanceTimersByTimeAsync(1_000);
      vi.useRealTimers();
      await vi.waitFor(() => {
        expect(clearNative).toHaveBeenCalledWith({
          expectedSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        });
      });
      expect(deps.clipboard.read).not.toHaveBeenCalled();
    });

    it('on Android defers auto-clear while hidden and clears upon returning to foreground', async () => {
      vi.useFakeTimers();
      const listeners = new Map<string, Set<() => void>>();
      let visibilityState: 'visible' | 'hidden' = 'visible';
      const fakeDoc = {
        get visibilityState() {
          return visibilityState;
        },
        addEventListener(type: string, fn: () => void) {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(fn);
        },
        removeEventListener(type: string, fn: () => void) {
          listeners.get(type)?.delete(fn);
        },
      };
      vi.stubGlobal('document', fakeDoc);

      try {
        const { adapter, deps, clock, getClipboardValue } = createMocks('android');
        await adapter.clipboard.copySensitive('987654', 2_000);

        // User switches to browser to paste the OTP
        visibilityState = 'hidden';
        clock.advanceBy(2_000);
        await vi.advanceTimersByTimeAsync(2_000);

        // Must NOT have read clipboard or disarmed while hidden
        expect(deps.clipboard.read).not.toHaveBeenCalled();
        expect(getClipboardValue()).toBe('987654');

        // User returns to Everywhere Auth -> visibilitychange triggers immediate clear
        visibilityState = 'visible';
        for (const fn of listeners.get('visibilitychange') ?? []) {
          fn();
        }
        vi.useRealTimers();
        await vi.waitFor(() => {
          expect(getClipboardValue()).toBe('');
        });
        expect(listeners.get('visibilitychange')?.size ?? 0).toBe(0);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it('preserves clipboard if user copied something else before timeout', async () => {
      vi.useFakeTimers();
      const { adapter, setClipboardValue, getClipboardValue } = createMocks('android');

      await adapter.clipboard.copySensitive('123456', 5_000);
      setClipboardValue('different-text');

      await vi.advanceTimersByTimeAsync(5_000);
      expect(getClipboardValue()).toBe('different-text');
    });

    it('falls back to Capacitor Clipboard when native plugin is unimplemented', async () => {
      vi.useFakeTimers();
      const { adapter, deps, getClipboardValue } = createMocks('android');
      vi.mocked(deps.sensitiveClipboard!.copySensitive).mockRejectedValueOnce(
        new Error('UNIMPLEMENTED')
      );

      await adapter.clipboard.copySensitive('654321', 500_000); // clamped to 300_000
      expect(deps.clipboard.write).toHaveBeenCalledWith({ string: '654321' });
      expect(getClipboardValue()).toBe('654321');
    });

    it('prevents a stale auto-clear from wiping a newer overlapping copy', async () => {
      vi.useFakeTimers();
      const { adapter, deps, getClipboardValue } = createMocks('android');

      await adapter.clipboard.copySensitive('111111', 2_000);
      let resolveRead!: (value: { value?: string }) => void;
      vi.mocked(deps.clipboard.read).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRead = resolve;
          })
      );

      // Start first auto-clear (now suspended inside clipboard.read)
      await vi.advanceTimersByTimeAsync(2_000);

      // User copies the same OTP again while the stale clear is in flight
      await adapter.clipboard.copySensitive('111111', 5_000);
      expect(getClipboardValue()).toBe('111111');

      // Resolving the stale read must NOT wipe the newly copied OTP
      resolveRead({ value: '111111' });
      await Promise.resolve();
      await Promise.resolve();
      expect(getClipboardValue()).toBe('111111');
      expect(deps.clipboard.write).not.toHaveBeenCalledWith({ string: '' });
    });
  });

  describe('biometrics', () => {
    it('checks availability and handles errors gracefully', async () => {
      const { adapter, deps } = createMocks('ios');
      expect(await adapter.biometrics.isAvailable()).toBe(true);

      vi.mocked(deps.biometricAuth.checkBiometry).mockRejectedValueOnce(new Error('not enrolled'));
      expect(await adapter.biometrics.isAvailable()).toBe(false);
    });

    it('returns true on authenticate success and false on rejection', async () => {
      const { adapter, deps } = createMocks('ios');
      expect(await adapter.biometrics.authenticate('Unlock vault')).toBe(true);

      vi.mocked(deps.biometricAuth.authenticate).mockRejectedValueOnce(new Error('user cancelled'));
      expect(await adapter.biometrics.authenticate('Unlock vault')).toBe(false);
    });
  });

  describe('syncTransport', () => {
    it('sets supportsSync=true, validates URLs, pins/revokes origins, and forwards requests to SyncHttpPlugin', async () => {
      const { deps } = createMocks('ios');
      const authorizeOrigin = vi.fn().mockResolvedValue(undefined);
      const revokeOrigin = vi.fn().mockResolvedValue(undefined);
      const syncRequest = vi.fn().mockResolvedValue({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: '{"ok":true}',
      });
      const adapter = createCapacitorAdapterWithPlugins({
        ...deps,
        syncHttp: { authorizeOrigin, revokeOrigin, request: syncRequest },
      });

      expect(adapter.capabilities.supportsSync).toBe(true);
      expect(await adapter.syncTransport?.checkPermission('https://sync.example.com')).toBe(
        'granted'
      );
      expect(await adapter.syncTransport?.checkPermission('http://evil.example.com')).toBe(
        'denied'
      );
      expect(await adapter.syncTransport?.requestPermission('http://evil.example.com')).toBe(false);
      expect(authorizeOrigin).not.toHaveBeenCalled();

      expect(await adapter.syncTransport?.requestPermission('https://sync.example.com')).toBe(true);
      expect(authorizeOrigin).toHaveBeenCalledWith({ url: 'https://sync.example.com' });

      const res = await adapter.syncTransport?.request({
        method: 'GET',
        url: 'https://sync.example.com/health',
        headers: { Accept: 'application/json' },
      });
      expect(syncRequest).toHaveBeenCalledWith({
        method: 'GET',
        url: 'https://sync.example.com/health',
        headers: { Accept: 'application/json' },
      });
      expect(res).toEqual({
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: '{"ok":true}',
      });

      await adapter.syncTransport?.revokePermission?.('https://sync.example.com');
      expect(revokeOrigin).toHaveBeenCalledTimes(1);

      await adapter.secureStorage.clearAll();
      expect(revokeOrigin).toHaveBeenCalledTimes(2);
    });

    it('auto-authorizes saved ewa_sync_config_v1 origin on first request after restart', async () => {
      const { deps } = createMocks('android');
      const authorizeOrigin = vi.fn().mockResolvedValue(undefined);
      const syncRequest = vi.fn().mockResolvedValue({
        status: 200,
        headers: {},
        body: '{}',
      });
      const adapter = createCapacitorAdapterWithPlugins({
        ...deps,
        syncHttp: { authorizeOrigin, request: syncRequest },
      });

      await adapter.secureStorage.setSecret(
        'ewa_sync_config_v1',
        JSON.stringify({ serverUrl: 'https://sync.example.com' })
      );

      await adapter.syncTransport?.request({
        method: 'GET',
        url: 'https://sync.example.com/health',
        headers: {},
      });

      expect(authorizeOrigin).toHaveBeenCalledTimes(1);
      expect(authorizeOrigin).toHaveBeenCalledWith({ url: 'https://sync.example.com' });
    });

    it('sets supportsSync=false and omits syncTransport when SyncHttpPlugin is absent', () => {
      const { adapter } = createMocks('android');
      expect(adapter.capabilities.supportsSync).toBe(false);
      expect(adapter.syncTransport).toBeUndefined();
    });
  });
});
