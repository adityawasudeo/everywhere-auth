import type { PlatformAdapter } from '@everywhere-auth/platform';
import { App, PlatformProvider } from '@everywhere-auth/ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createElectronAdapter, isElectronRuntime } from './adapters/electron-adapter.js';
import { createWebAdapter } from './adapters/web-adapter.js';
import './styles.css';
import { installTestBridge } from './test-bridge.js';
import { createCryptoWorkerClient } from './workers/crypto-client.js';

const cryptoWorker = createCryptoWorkerClient();

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root not found');
}

const testHarness = import.meta.env.VITE_ENABLE_TEST_BRIDGE === 'true' ? installTestBridge() : null;
const defaultSyncServerUrl =
  typeof import.meta.env.VITE_DEFAULT_SYNC_SERVER_URL === 'string' &&
  import.meta.env.VITE_DEFAULT_SYNC_SERVER_URL.trim().length > 0
    ? import.meta.env.VITE_DEFAULT_SYNC_SERVER_URL.trim()
    : undefined;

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

async function bootstrap(): Promise<void> {
  const adapter = await resolvePlatformAdapter();
  createRoot(rootElement!).render(
    <StrictMode>
      <PlatformProvider adapter={adapter}>
        <App
          clock={testHarness?.clock}
          clockSubscription={testHarness?.clockSubscription}
          cryptoWorker={cryptoWorker}
          initialThemePreference={testHarness?.initialThemePreference}
          defaultSyncServerUrl={defaultSyncServerUrl}
        />
      </PlatformProvider>
    </StrictMode>
  );
}

bootstrap().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  const banner = document.createElement('div');
  banner.setAttribute('role', 'alert');
  banner.style.padding = '16px';
  banner.style.fontFamily = 'system-ui, sans-serif';
  banner.textContent = `Failed to initialize Everywhere Auth: ${message}`;
  rootElement.replaceChildren(banner);
});
