import { ControllableTestClock, createMockPlatformAdapter } from '@everywhere-auth/platform';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { App } from '../src/App.js';
import { PlatformProvider } from '../src/context/PlatformContext.js';

const SECRET_A = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const SECRET_B = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

describe('Export, Import & Conflict Resolution', () => {
  it('validates export passphrases, exports zero-plaintext .ewa, handles wrong passphrase retry/cancel, Keep Both (2)/(3), Overwrite, and Skip', async () => {
    const user = userEvent.setup();
    const clock = new ControllableTestClock(1_700_000_000_000);
    const adapter = createMockPlatformAdapter({ clock });

    render(
      <PlatformProvider adapter={adapter}>
        <App clock={clock} />
      </PlatformProvider>
    );

    await screen.findByTestId('empty-state');

    // Add 2 accounts
    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-display-name'), 'GitHub');
    await user.type(screen.getByTestId('input-issuer'), 'GitHub');
    await user.type(screen.getByTestId('input-account-id'), 'alice@acme.io');
    await user.type(screen.getByTestId('input-secret'), SECRET_A);
    await user.click(screen.getByTestId('submit-add-account'));

    await user.click(screen.getByTestId('add-account-button'));
    await user.type(screen.getByTestId('input-display-name'), 'Gmail');
    await user.type(screen.getByTestId('input-issuer'), 'Gmail');
    await user.type(screen.getByTestId('input-account-id'), 'alice@gmail.com');
    await user.type(screen.getByTestId('input-secret'), SECRET_B);
    await user.click(screen.getByTestId('submit-add-account'));

    await waitFor(() => expect(screen.getAllByTestId('account-tile')).toHaveLength(2));

    // Export validation: short & mismatched passphrases
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-export'));
    await user.type(screen.getByTestId('export-passphrase'), 'short');
    expect(screen.getByText(/Strength: Too short/)).toBeInTheDocument();
    expect(screen.getByTestId('export-submit')).toBeDisabled();

    await user.clear(screen.getByTestId('export-passphrase'));
    await user.type(screen.getByTestId('export-passphrase'), 'correct-horse-battery');
    await user.type(screen.getByTestId('export-passphrase-confirm'), 'different-passphrase');
    expect(screen.getByTestId('export-mismatch-hint')).toBeInTheDocument();
    expect(screen.getByTestId('export-submit')).toBeDisabled();

    // Valid export
    await user.clear(screen.getByTestId('export-passphrase-confirm'));
    await user.type(screen.getByTestId('export-passphrase-confirm'), 'correct-horse-battery');
    expect(screen.getByTestId('export-submit')).toBeEnabled();
    await user.click(screen.getByTestId('export-submit'));

    await screen.findByTestId('export-success', {}, { timeout: 5000 });
    const saved = adapter.mockControls.getLastSavedFile();
    expect(saved).not.toBeNull();
    const rawText = new TextDecoder().decode(saved!.data);
    expect(rawText).not.toContain(SECRET_A);
    expect(rawText).not.toContain(SECRET_B);
    expect(rawText).not.toContain('alice@acme.io');
    expect(rawText).not.toContain('GitHub');

    await user.click(screen.getByTestId('export-done-button'));

    // Delete Gmail so import has 1 non-conflicting + 1 conflict
    const gmailTile = screen
      .getAllByTestId('account-tile')
      .find((t) => t.getAttribute('data-brand-slug') === 'gmail')!;
    await user.click(gmailTile);
    await user.click(screen.getByTestId('delete-account-button'));
    await user.click(screen.getByTestId('delete-continue-1'));
    await user.click(screen.getByTestId('delete-confirm-checkbox'));
    await user.click(screen.getByTestId('delete-confirm-final'));

    await waitFor(() => expect(screen.getAllByTestId('account-tile')).toHaveLength(1));

    // Import with wrong passphrase -> error -> cancel leaves vault untouched
    adapter.mockControls.setNextPickedFile({
      name: saved!.filename,
      data: new Uint8Array(saved!.data),
    });
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-import'));
    await user.click(screen.getByTestId('import-pick-file'));
    await user.type(screen.getByTestId('import-passphrase'), 'wrong-passphrase');
    await user.click(screen.getByTestId('import-decrypt'));

    await screen.findByTestId('import-error', {}, { timeout: 5000 });
    await user.click(screen.getByTestId('import-cancel'));
    expect(screen.getAllByTestId('account-tile')).toHaveLength(1);

    // Import with wrong passphrase -> retry IN-PLACE with right passphrase -> Keep Both -> GitHub (2) + Gmail restored
    adapter.mockControls.setNextPickedFile({
      name: saved!.filename,
      data: new Uint8Array(saved!.data),
    });
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-import'));
    await user.click(screen.getByTestId('import-pick-file'));
    await user.type(screen.getByTestId('import-passphrase'), 'wrong-again');
    await user.click(screen.getByTestId('import-decrypt'));
    await screen.findByTestId('import-error', {}, { timeout: 5000 });

    await user.type(screen.getByTestId('import-passphrase'), 'correct-horse-battery');
    await user.click(screen.getByTestId('import-decrypt'));

    await screen.findByTestId('conflict-dialog', {}, { timeout: 5000 });
    expect(screen.getByText(/GitHub \(2\)/)).toBeInTheDocument();
    await user.click(screen.getByTestId('confirm-import'));

    await waitFor(() => expect(screen.getAllByTestId('account-tile')).toHaveLength(3));
    expect(screen.getByText('GitHub (2)')).toBeInTheDocument();
    expect(screen.getByText('Gmail')).toBeInTheDocument();

    // Re-import -> Keep Both -> GitHub (3), Overwrite on Gmail
    adapter.mockControls.setNextPickedFile({
      name: saved!.filename,
      data: new Uint8Array(saved!.data),
    });
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-import'));
    await user.click(screen.getByTestId('import-pick-file'));
    await user.type(screen.getByTestId('import-passphrase'), 'correct-horse-battery');
    await user.click(screen.getByTestId('import-decrypt'));

    await screen.findByTestId('conflict-dialog', {}, { timeout: 5000 });
    await user.click(screen.getByTestId('conflict-1-overwrite'));
    await user.click(screen.getByTestId('confirm-import'));

    await waitFor(() => expect(screen.getAllByTestId('account-tile')).toHaveLength(4));
    expect(screen.getByText('GitHub (3)')).toBeInTheDocument();

    // Re-import -> Apply all Skip -> vault count stays 4
    adapter.mockControls.setNextPickedFile({
      name: saved!.filename,
      data: new Uint8Array(saved!.data),
    });
    await user.click(screen.getByTestId('menu-button'));
    await user.click(screen.getByTestId('menu-import'));
    await user.click(screen.getByTestId('import-pick-file'));
    await user.type(screen.getByTestId('import-passphrase'), 'correct-horse-battery');
    await user.click(screen.getByTestId('import-decrypt'));

    await screen.findByTestId('conflict-dialog', {}, { timeout: 5000 });
    await user.click(screen.getAllByRole('button', { name: 'Skip' })[0]!);
    await user.click(screen.getByTestId('confirm-import'));

    await waitFor(() => expect(screen.queryByTestId('import-modal')).not.toBeInTheDocument());
    expect(screen.getAllByTestId('account-tile')).toHaveLength(4);
  }, 25_000);
});
