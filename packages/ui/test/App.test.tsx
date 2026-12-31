import { createMockPlatformAdapter } from '@everywhere-auth/platform';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App.js';
import { PlatformProvider, usePlatform } from '../src/context/PlatformContext.js';

function OutsideProviderProbe() {
  usePlatform();
  return null;
}

describe('App', () => {
  it('renders heading and platform badge from PlatformProvider', () => {
    const adapter = createMockPlatformAdapter({
      capabilities: { platform: 'web' },
    });

    render(
      <PlatformProvider adapter={adapter}>
        <App />
      </PlatformProvider>
    );

    expect(screen.getByRole('heading', { name: 'Everywhere Auth' })).toBeInTheDocument();
    expect(screen.getByText(/Standalone Vault · Platform: web/)).toBeInTheDocument();
  });

  it('throws a clear error when usePlatform is called outside PlatformProvider', () => {
    expect(() => render(<OutsideProviderProbe />)).toThrow(
      'usePlatform must be used within a PlatformProvider'
    );
  });
});
