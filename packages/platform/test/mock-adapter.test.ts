import { describe, expect, it } from 'vitest';
import { ControllableTestClock } from '../src/clock.js';
import { createMockPlatformAdapter } from '../src/mock-adapter.js';

describe('createMockPlatformAdapter', () => {
  it('uses default web capabilities and supports overrides', () => {
    const defaultAdapter = createMockPlatformAdapter();
    expect(defaultAdapter.capabilities).toEqual({
      platform: 'web',
      hasLiveQrScanner: false,
      hasBiometrics: false,
      supportsClipboardAutoClear: false,
    });

    const clock = new ControllableTestClock(12345);
    const customAdapter = createMockPlatformAdapter({
      capabilities: { platform: 'macos', hasBiometrics: true },
      clock,
    });
    expect(customAdapter.capabilities.platform).toBe('macos');
    expect(customAdapter.capabilities.hasBiometrics).toBe(true);
    expect(customAdapter.clock.now()).toBe(12345);
  });

  it('supports secureStorage set/get/delete/clearAll round-trips', async () => {
    const adapter = createMockPlatformAdapter();
    expect(await adapter.secureStorage.getSecret('vek')).toBeNull();

    await adapter.secureStorage.setSecret('vek', 'secret-1');
    await adapter.secureStorage.setSecret('pin', 'secret-2');
    expect(await adapter.secureStorage.getSecret('vek')).toBe('secret-1');

    await adapter.secureStorage.deleteSecret('vek');
    expect(await adapter.secureStorage.getSecret('vek')).toBeNull();
    expect(await adapter.secureStorage.getSecret('pin')).toBe('secret-2');

    await adapter.secureStorage.clearAll();
    expect(await adapter.secureStorage.getSecret('pin')).toBeNull();
  });

  it('supports vaultStorage round-trip with defensive byte copying', async () => {
    const adapter = createMockPlatformAdapter();
    expect(await adapter.vaultStorage.readEncryptedVault()).toBeNull();

    const input = new Uint8Array([1, 2, 3, 4]);
    await adapter.vaultStorage.writeEncryptedVault(input);
    input[0] = 99;

    const read1 = await adapter.vaultStorage.readEncryptedVault();
    expect(read1).toEqual(new Uint8Array([1, 2, 3, 4]));
    read1![1] = 88;

    const read2 = await adapter.vaultStorage.readEncryptedVault();
    expect(read2).toEqual(new Uint8Array([1, 2, 3, 4]));

    await adapter.vaultStorage.deleteVault();
    expect(await adapter.vaultStorage.readEncryptedVault()).toBeNull();
  });

  it('supports fileIO saveFile (defensive copy) and pickFile', async () => {
    const adapter = createMockPlatformAdapter();
    expect(adapter.mockControls.getLastSavedFile()).toBeNull();
    expect(await adapter.fileIO.pickFile(['.ewa'])).toBeNull();

    const exportBytes = new Uint8Array([10, 20, 30]);
    const saved = await adapter.fileIO.saveFile(
      'backup.ewa',
      exportBytes,
      'application/octet-stream'
    );
    exportBytes[0] = 255;

    expect(saved).toBe(true);
    const recorded = adapter.mockControls.getLastSavedFile();
    expect(recorded?.filename).toBe('backup.ewa');
    expect(recorded?.mimeType).toBe('application/octet-stream');
    expect(recorded?.data).toEqual(new Uint8Array([10, 20, 30]));

    adapter.mockControls.setNextPickedFile({
      name: 'import.ewa',
      data: new Uint8Array([7, 8, 9]),
    });
    const picked = await adapter.fileIO.pickFile(['.ewa']);
    expect(picked).toEqual({
      name: 'import.ewa',
      data: new Uint8Array([7, 8, 9]),
    });
    expect(await adapter.fileIO.pickFile(['.ewa'])).toBeNull();
  });

  it('supports camera, clipboard, and biometrics mock controls', async () => {
    const adapter = createMockPlatformAdapter();

    expect(await adapter.camera.checkPermission()).toBe('prompt');
    adapter.mockControls.setCameraPermission('granted');
    expect(await adapter.camera.checkPermission()).toBe('granted');

    expect(await adapter.camera.scanQrCode()).toBeNull();
    adapter.mockControls.setNextQrScanResult(
      'otpauth://totp/Example:alice@example.com?secret=JBSWY3DPEHPK3PXP'
    );
    expect(await adapter.camera.scanQrCode()).toBe(
      'otpauth://totp/Example:alice@example.com?secret=JBSWY3DPEHPK3PXP'
    );
    expect(await adapter.camera.scanQrCode()).toBeNull();

    adapter.mockControls.setQrScanQueue(['frame-1', 'frame-2', null]);
    expect(await adapter.camera.scanQrCode()).toBe('frame-1');
    expect(await adapter.camera.scanQrCode()).toBe('frame-2');
    expect(await adapter.camera.scanQrCode()).toBeNull();
    expect(await adapter.camera.scanQrCode()).toBeNull();

    expect(adapter.mockControls.getLastCopiedText()).toBeNull();
    await adapter.clipboard.copySensitive('123456', 30000);
    expect(adapter.mockControls.getLastCopiedText()).toBe('123456');

    expect(await adapter.biometrics.isAvailable()).toBe(false);
    expect(await adapter.biometrics.authenticate('Unlock vault')).toBe(false);
    adapter.mockControls.setBiometricsAvailable(true);
    adapter.mockControls.setNextBiometricResult(true);
    expect(await adapter.biometrics.isAvailable()).toBe(true);
    expect(await adapter.biometrics.authenticate('Unlock vault')).toBe(true);
  });
});
