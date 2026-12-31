import { createMockPlatformAdapter } from '@everywhere-auth/platform';
import { App, PlatformProvider } from '@everywhere-auth/ui';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

const adapter = createMockPlatformAdapter({
  capabilities: { platform: 'web' },
});

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Root element #root not found');
}

createRoot(rootElement).render(
  <StrictMode>
    <PlatformProvider adapter={adapter}>
      <App />
    </PlatformProvider>
  </StrictMode>
);
