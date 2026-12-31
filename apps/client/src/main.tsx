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

const adapter = testHarness
  ? testHarness.adapter
  : isElectronRuntime()
    ? createElectronAdapter()
    : createWebAdapter();

createRoot(rootElement).render(
  <StrictMode>
    <PlatformProvider adapter={adapter}>
      <App
        clock={testHarness?.clock}
        clockSubscription={testHarness?.clockSubscription}
        cryptoWorker={cryptoWorker}
        initialThemePreference={testHarness?.initialThemePreference}
      />
    </PlatformProvider>
  </StrictMode>
);
