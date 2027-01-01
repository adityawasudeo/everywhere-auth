import {
  ControllableTestClock,
  createMockPlatformAdapter,
  type CameraPermissionStatus,
  type PlatformAdapter,
} from '@everywhere-auth/platform';
import type { ClockSubscription, ThemePreference } from '@everywhere-auth/ui';

export interface EwaTestBridge {
  setClock(epochMs: number): void;
  advanceClock(deltaMs: number): void;
  getClockNow(): number;
  setNextQrScanResult(uri: string | null): void;
  setQrScanQueue(results: Array<string | null>): void;
  setCameraPermission(status: CameraPermissionStatus): void;
  setNextPickedFile(name: string, bytes: number[]): void;
  getLastSavedFile(): { filename: string; bytes: number[]; mimeType: string } | null;
  getLastCopiedText(): string | null;
  setBiometricsAvailable(available: boolean): void;
  setNextBiometricResult(result: boolean): void;
  getEncryptedVaultText(): Promise<string | null>;
}

declare global {
  interface Window {
    __EWA_TEST__?: EwaTestBridge;
  }
}

export interface TestHarnessBootstrap {
  adapter: PlatformAdapter;
  clock: ControllableTestClock;
  clockSubscription: ClockSubscription;
  initialThemePreference?: ThemePreference;
}

export function installTestBridge(): TestHarnessBootstrap {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode') === 'mobile' ? 'mobile' : 'desktop';
  const clockParam = params.get('clock');
  const initialEpoch =
    clockParam !== null && clockParam.trim() !== '' && Number.isFinite(Number(clockParam))
      ? Number(clockParam)
      : 1_700_000_000_000;
  const themeParam = params.get('theme');
  const initialThemePreference: ThemePreference | undefined =
    themeParam === 'light' || themeParam === 'dark' || themeParam === 'system'
      ? themeParam
      : undefined;

  const clock = new ControllableTestClock(initialEpoch);
  const listeners = new Set<() => void>();
  const notifyClock = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const adapter = createMockPlatformAdapter({
    clock,
    capabilities:
      mode === 'mobile'
        ? {
            platform: 'ios',
            hasLiveQrScanner: true,
            hasBiometrics: true,
            supportsClipboardAutoClear: true,
          }
        : {
            platform: 'macos',
            hasLiveQrScanner: false,
            hasBiometrics: true,
            supportsClipboardAutoClear: true,
          },
  });

  const bridge: EwaTestBridge = {
    setClock(epochMs: number) {
      clock.setTime(epochMs);
      notifyClock();
    },
    advanceClock(deltaMs: number) {
      clock.advanceBy(deltaMs);
      notifyClock();
    },
    getClockNow() {
      return clock.now();
    },
    setNextQrScanResult(uri: string | null) {
      adapter.mockControls.setNextQrScanResult(uri);
    },
    setQrScanQueue(results: Array<string | null>) {
      adapter.mockControls.setQrScanQueue(results);
    },
    setCameraPermission(status: CameraPermissionStatus) {
      adapter.mockControls.setCameraPermission(status);
    },
    setNextPickedFile(name: string, bytes: number[]) {
      adapter.mockControls.setNextPickedFile({
        name,
        data: new Uint8Array(bytes),
      });
    },
    getLastSavedFile() {
      const saved = adapter.mockControls.getLastSavedFile();
      if (!saved) return null;
      return {
        filename: saved.filename,
        bytes: Array.from(saved.data),
        mimeType: saved.mimeType,
      };
    },
    getLastCopiedText() {
      return adapter.mockControls.getLastCopiedText();
    },
    setBiometricsAvailable(available: boolean) {
      adapter.mockControls.setBiometricsAvailable(available);
    },
    setNextBiometricResult(result: boolean) {
      adapter.mockControls.setNextBiometricResult(result);
    },
    async getEncryptedVaultText() {
      const bytes = await adapter.vaultStorage.readEncryptedVault();
      if (!bytes) return null;
      return new TextDecoder().decode(bytes);
    },
  };

  window.__EWA_TEST__ = bridge;

  return {
    adapter,
    clock,
    clockSubscription: {
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    initialThemePreference,
  };
}
