import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSensitiveClipboardManager,
  type ClipboardBackend,
} from '../src/clipboard-manager.js';

function createMockClipboard(): ClipboardBackend & {
  getValue(): string;
  clearCount: number;
  concealedCount: number;
} {
  let current = '';
  let clearCount = 0;
  let concealedCount = 0;
  return {
    readText: () => current,
    writeText: (text: string) => {
      current = text;
    },
    writeConcealed: (text: string) => {
      current = text;
      concealedCount += 1;
    },
    clear: () => {
      current = '';
      clearCount += 1;
    },
    getValue: () => current,
    get clearCount() {
      return clearCount;
    },
    get concealedCount() {
      return concealedCount;
    },
  };
}

describe('createSensitiveClipboardManager', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('clears clipboard after autoClearMs when content is unchanged and uses concealed write when provided', () => {
    const backend = createMockClipboard();
    const manager = createSensitiveClipboardManager(backend);

    manager.copySensitive('123456', 30_000);
    expect(backend.getValue()).toBe('123456');
    expect(backend.concealedCount).toBe(1);

    vi.advanceTimersByTime(29_999);
    expect(backend.getValue()).toBe('123456');

    vi.advanceTimersByTime(1);
    expect(backend.getValue()).toBe('');
    expect(backend.clearCount).toBe(1);
  });

  it('does not clear clipboard if user overwrote it with other text', () => {
    const backend = createMockClipboard();
    const manager = createSensitiveClipboardManager(backend);

    manager.copySensitive('123456', 30_000);
    backend.writeText('user-copied-something-else');

    vi.advanceTimersByTime(30_000);
    expect(backend.getValue()).toBe('user-copied-something-else');
    expect(backend.clearCount).toBe(0);
  });

  it('resets timer when copying a second code', () => {
    const backend = createMockClipboard();
    const manager = createSensitiveClipboardManager(backend);

    manager.copySensitive('111111', 30_000);
    vi.advanceTimersByTime(20_000);
    manager.copySensitive('222222', 30_000);

    vi.advanceTimersByTime(15_000);
    expect(backend.getValue()).toBe('222222');

    vi.advanceTimersByTime(15_000);
    expect(backend.getValue()).toBe('');
  });

  it('clamps autoClearMs bounds, handles NaN, empty text, and backend exceptions safely', () => {
    const backend = createMockClipboard();
    const manager = createSensitiveClipboardManager(backend);

    // Unowned clearIfOwned returns false without calling clear()
    expect(manager.clearIfOwned()).toBe(false);
    expect(backend.clearCount).toBe(0);

    // NaN defaults to 30_000ms (never fires immediately)
    manager.copySensitive('999999', Number.NaN);
    vi.advanceTimersByTime(29_999);
    expect(backend.getValue()).toBe('999999');
    vi.advanceTimersByTime(1);
    expect(backend.getValue()).toBe('');

    // Clamp below 1_000ms up to 1_000ms
    manager.copySensitive('777777', 50);
    vi.advanceTimersByTime(999);
    expect(backend.getValue()).toBe('777777');
    vi.advanceTimersByTime(1);
    expect(backend.getValue()).toBe('');

    // Empty string cancels pending timer without scheduling a new one
    manager.copySensitive('888888', 5_000);
    manager.copySensitive('');
    vi.advanceTimersByTime(10_000);
    expect(backend.getValue()).toBe('888888');

    // Throwing backend during timer clear does not crash
    const throwingBackend: ClipboardBackend = {
      readText: () => {
        throw new Error('X11 disconnected');
      },
      writeText: () => undefined,
      clear: () => undefined,
    };
    const safeManager = createSensitiveClipboardManager(throwingBackend);
    safeManager.copySensitive('123456', 1_000);
    expect(() => vi.advanceTimersByTime(1_000)).not.toThrow();
  });

  it('clearIfOwned clears immediately when unchanged and preserves when changed', () => {
    const backend = createMockClipboard();
    const manager = createSensitiveClipboardManager(backend);

    manager.copySensitive('654321', 30_000);
    expect(manager.clearIfOwned()).toBe(true);
    expect(backend.getValue()).toBe('');

    manager.copySensitive('654321', 30_000);
    backend.writeText('different');
    expect(manager.clearIfOwned()).toBe(false);
    expect(backend.getValue()).toBe('different');
  });
});
