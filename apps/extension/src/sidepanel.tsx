import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, PlatformProvider } from '@everywhere-auth/ui';
import { createChromeExtensionAdapter } from './chrome-adapter.js';
import { attachExtensionE2eBridge } from './e2e-bridge.js';
import { createExtensionCryptoWorkerClient } from './workers/crypto-client.js';
import './styles.css';

const baseAdapter = createChromeExtensionAdapter();
const cryptoWorker = createExtensionCryptoWorkerClient();

window.addEventListener('pagehide', () => {
  cryptoWorker.terminate?.();
});

const e2eBridge =
  import.meta.env.VITE_ENABLE_EXT_E2E === 'true' ? attachExtensionE2eBridge(baseAdapter) : null;

const adapter = e2eBridge ? e2eBridge.adapter : baseAdapter;

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <PlatformProvider adapter={adapter}>
        <App
          clock={e2eBridge?.clock}
          clockSubscription={e2eBridge ? { subscribe: e2eBridge.subscribe } : undefined}
          cryptoWorker={cryptoWorker}
        />
      </PlatformProvider>
    </StrictMode>
  );
}
