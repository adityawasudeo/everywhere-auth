import { ControllableTestClock, createMockPlatformAdapter } from '@everywhere-auth/platform';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App.js';
import { PlatformProvider, usePlatform } from '../src/context/PlatformContext.js';

function OutsideProviderProbe() {
  usePlatform();
  return null;
}

describe('App', () => {
  it('renders empty state onboarding inside PlatformProvider', async () => {
    const clock = new ControllableTestClock(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({
      clock,
      capabilities: { platform: 'web' },
    });

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );

    expect(await screen.findByTestId('empty-state')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Everywhere Auth' })).toBeInTheDocument();
    expect(screen.getByTestId('empty-add-button')).toBeInTheDocument();
    expect(screen.getByTestId('empty-import-button')).toBeInTheDocument();
  });

  it('throws a clear error when usePlatform is called outside PlatformProvider', () => {
    expect(() => render(<OutsideProviderProbe />)).toThrow(
      'usePlatform must be used within a PlatformProvider'
    );
  });
});
