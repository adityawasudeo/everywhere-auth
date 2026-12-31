import { generateTotp } from '@everywhere-auth/core';
import { ControllableTestClock, createMockPlatformAdapter } from '@everywhere-auth/platform';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App.js';
import type { ClockSubscription } from '../src/context/ClockContext.js';
import { PlatformProvider } from '../src/context/PlatformContext.js';

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

function createClockHarness(initialMs: number) {
  const clock = new ControllableTestClock(initialMs);
  const listeners = new Set<() => void>();
  const subscription: ClockSubscription = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    clock,
    subscription,
    advance(ms: number) {
      clock.advanceBy(ms);
      for (const l of listeners) l();
    },
  };
}

describe('AccountGrid and CodeDetailModal', () => {
  it('renders brand tiles, supports search/sort, urgency transitions, live rollover, copy, and inline displayName rename', async () => {
    const user = userEvent.setup();
    const harness = createClockHarness(45_000); // 15s remaining in 30s period -> normal urgency
    const adapter = createMockPlatformAdapter({
      clock: harness.clock,
      capabilities: { platform: 'macos', supportsClipboardAutoClear: true },
    });

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={harness.clock} clockSubscription={harness.subscription} />
      </PlatformProvider>
    );

    await screen.findByTestId('empty-state');

    // Add GitHub account (t=45s)
    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-display-name'), 'Zeta GitHub');
    await user.type(screen.getByTestId('input-issuer'), 'GitHub');
    await user.type(screen.getByTestId('input-account-id'), 'alice@acme.io');
    await user.type(screen.getByTestId('input-secret'), RFC_SECRET);
    await user.click(screen.getByTestId('submit-add-account'));

    // Add Gmail account slightly later
    harness.advance(100);
    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-display-name'), 'Alpha Gmail');
    await user.type(screen.getByTestId('input-issuer'), 'Gmail');
    await user.type(screen.getByTestId('input-account-id'), 'alice@gmail.com');
    await user.type(screen.getByTestId('input-secret'), RFC_SECRET);
    await user.click(screen.getByTestId('submit-add-account'));

    // Add unknown brand account (fallback monogram)
    harness.advance(100);
    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-display-name'), 'Beta Intranet');
    await user.type(screen.getByTestId('input-issuer'), 'Acme Internal');
    await user.type(screen.getByTestId('input-account-id'), 'bob@acme.io');
    await user.type(screen.getByTestId('input-secret'), RFC_SECRET);
    await user.click(screen.getByTestId('submit-add-account'));

    await waitFor(() => {
      expect(screen.getAllByTestId('account-tile')).toHaveLength(3);
    });

    // Verify brand colors, offline SVG icons, and fallback monogram
    const tiles = screen.getAllByTestId('account-tile');
    const githubTile = tiles.find((t) => t.getAttribute('data-brand-slug') === 'github')!;
    const gmailTile = tiles.find((t) => t.getAttribute('data-brand-slug') === 'gmail')!;
    const fallbackTile = tiles.find((t) => t.getAttribute('data-brand-slug') === 'fallback')!;

    expect(githubTile).toHaveStyle({ backgroundColor: '#181717', color: '#FFFFFF' });
    expect(githubTile.querySelector('svg')).not.toBeNull();
    expect(gmailTile).toHaveStyle({ backgroundColor: '#C5221F', color: '#FFFFFF' });
    expect(gmailTile.querySelector('svg')).not.toBeNull();
    expect(fallbackTile.querySelector('svg')).toBeNull();
    expect(fallbackTile).toHaveTextContent('AI'); // monogram for "Acme Internal"

    // Default sort (displayName): Alpha Gmail, Beta Intranet, Zeta GitHub
    expect(tiles.map((t) => t.textContent)).toEqual([
      expect.stringContaining('Alpha Gmail'),
      expect.stringContaining('Beta Intranet'),
      expect.stringContaining('Zeta GitHub'),
    ]);

    // Sort by createdAt: Zeta GitHub (first), Alpha Gmail (second), Beta Intranet (third)
    await user.selectOptions(screen.getByTestId('sort-select'), 'createdAt');
    expect(screen.getAllByTestId('account-tile').map((t) => t.textContent)).toEqual([
      expect.stringContaining('Zeta GitHub'),
      expect.stringContaining('Alpha Gmail'),
      expect.stringContaining('Beta Intranet'),
    ]);

    // Sort by issuer: Acme Internal, GitHub, Gmail
    await user.selectOptions(screen.getByTestId('sort-select'), 'issuer');
    expect(screen.getAllByTestId('account-tile').map((t) => t.textContent)).toEqual([
      expect.stringContaining('Beta Intranet'),
      expect.stringContaining('Zeta GitHub'),
      expect.stringContaining('Alpha Gmail'),
    ]);

    // Search filter + empty search state + Clear search
    await user.type(screen.getByTestId('search-input'), 'no-such-service');
    const emptySearch = screen.getByTestId('empty-search-state');
    expect(emptySearch).toBeInTheDocument();
    await user.click(within(emptySearch).getByRole('button', { name: 'Clear search' }));
    expect(screen.getAllByTestId('account-tile')).toHaveLength(3);

    // Open CodeDetailModal for GitHub (clock at 45_200 -> 15s remaining -> normal urgency)
    await user.click(
      screen
        .getAllByTestId('account-tile')
        .find((t) => t.getAttribute('data-brand-slug') === 'github')!
    );
    await screen.findByTestId('code-detail-modal');

    const expected1 = await generateTotp({ secret: RFC_SECRET, nowMs: 45_200 });
    const formatted1 = `${expected1.code.slice(0, 3)} ${expected1.code.slice(3)}`;
    await waitFor(() => {
      expect(screen.getByTestId('otp-code')).toHaveTextContent(formatted1);
    });
    expect(screen.getByTestId('countdown-seconds')).toHaveTextContent('15s remaining');
    expect(screen.getByRole('progressbar').closest('[data-urgency]')).toHaveAttribute(
      'data-urgency',
      'normal'
    );

    // Advance to 8s remaining (52_200ms) -> warning urgency
    harness.advance(7_000);
    await waitFor(() => {
      expect(screen.getByRole('progressbar').closest('[data-urgency]')).toHaveAttribute(
        'data-urgency',
        'warning'
      );
    });
    expect(screen.getByTestId('countdown-seconds')).toHaveTextContent('8s remaining');

    // Advance to 4s remaining (56_200ms) -> critical urgency
    harness.advance(4_000);
    await waitFor(() => {
      expect(screen.getByRole('progressbar').closest('[data-urgency]')).toHaveAttribute(
        'data-urgency',
        'critical'
      );
    });
    expect(screen.getByTestId('countdown-seconds')).toHaveTextContent('4s remaining');

    // Advance clock across period boundary (+10s -> 66_200) -> rollover
    harness.advance(10_000);
    const expected2 = await generateTotp({ secret: RFC_SECRET, nowMs: 66_200 });
    const formatted2 = `${expected2.code.slice(0, 3)} ${expected2.code.slice(3)}`;
    await waitFor(() => {
      expect(screen.getByTestId('otp-code')).toHaveTextContent(formatted2);
    });
    expect(formatted2).not.toBe(formatted1);

    // Copy code
    await user.click(screen.getByTestId('copy-code-button'));
    expect(adapter.mockControls.getLastCopiedText()).toBe(expected2.code);
    expect(screen.getByText(/auto-clears in 30s/)).toBeInTheDocument();

    // Inline displayName edit: Escape cancels even when focused on Save button, without closing modal
    await user.click(screen.getByTestId('edit-display-name-button'));
    const editInput = screen.getByTestId('edit-display-name-input');
    expect(editInput).toHaveFocus();
    expect(screen.getByTestId('otp-code')).toHaveTextContent(formatted2);

    await user.clear(editInput);
    await user.type(editInput, 'Temporary Name');
    screen.getByTestId('save-display-name-button').focus();
    await user.keyboard('{Escape}');
    expect(screen.getByTestId('code-detail-modal')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Zeta GitHub' })).toBeInTheDocument();
    expect(screen.getByTestId('edit-display-name-button')).toHaveFocus();

    // Inline displayName edit: Enter saves and updates modal + tile
    await user.click(screen.getByTestId('edit-display-name-button'));
    const editInput2 = screen.getByTestId('edit-display-name-input');
    await user.clear(editInput2);
    await user.type(editInput2, 'GitHub Work{Enter}');

    await waitFor(() => {
      expect(screen.getByRole('heading', { name: 'GitHub Work' })).toBeInTheDocument();
    });
    await user.click(screen.getByTestId('close-code-detail'));
    expect(screen.getByText('GitHub Work')).toBeInTheDocument();
  });

  it('supports HOTP counter increment with exact RFC 4226 vectors', async () => {
    const user = userEvent.setup();
    const harness = createClockHarness(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({ clock: harness.clock });

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={harness.clock} clockSubscription={harness.subscription} />
      </PlatformProvider>
    );

    await screen.findByTestId('empty-state');
    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-display-name'), 'HOTP Token');
    await user.type(screen.getByTestId('input-secret'), RFC_SECRET);
    await user.click(screen.getByTestId('toggle-advanced'));
    await user.selectOptions(screen.getByTestId('select-otp-type'), 'hotp');
    await user.click(screen.getByTestId('submit-add-account'));

    await waitFor(() => expect(screen.getByTestId('account-tile')).toBeInTheDocument());
    await user.click(screen.getByTestId('account-tile'));

    // Official RFC 4226 Appendix D counter=0 -> 755224, counter=1 -> 287082
    await waitFor(() => {
      expect(screen.getByTestId('otp-code')).toHaveTextContent('755 224');
    });

    await user.click(screen.getByTestId('hotp-next-button'));
    await waitFor(() => {
      expect(screen.getByTestId('otp-code')).toHaveTextContent('287 082');
    });
  });
});
