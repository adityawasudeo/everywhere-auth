import { describe, expect, it, vi } from 'vitest';
import { ControllableTestClock, SystemClock } from '../src/clock.js';

describe('SystemClock', () => {
  it('returns a finite epoch timestamp close to Date.now()', () => {
    const clock = new SystemClock();
    const before = Date.now();
    const now = clock.now();
    const after = Date.now();

    expect(Number.isFinite(now)).toBe(true);
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(after);
  });
});

describe('ControllableTestClock', () => {
  it('initializes with default or provided epoch time', () => {
    expect(new ControllableTestClock().now()).toBe(0);
    expect(new ControllableTestClock(1_700_000_000_000).now()).toBe(1_700_000_000_000);
  });

  it('updates via setTime and advanceBy', () => {
    const clock = new ControllableTestClock(1000);
    clock.setTime(5000);
    expect(clock.now()).toBe(5000);

    clock.advanceBy(2500);
    expect(clock.now()).toBe(7500);
  });

  it('notifies listeners on time changes and supports unsubscribe', () => {
    const clock = new ControllableTestClock(100);
    const listener = vi.fn();
    const unsubscribe = clock.subscribe(listener);

    clock.setTime(200);
    clock.advanceBy(50);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(listener).toHaveBeenNthCalledWith(1, 200);
    expect(listener).toHaveBeenNthCalledWith(2, 250);

    unsubscribe();
    clock.advanceBy(50);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('throws RangeError on non-finite or negative values', () => {
    expect(() => new ControllableTestClock(Number.NaN)).toThrow(RangeError);
    expect(() => new ControllableTestClock(Number.POSITIVE_INFINITY)).toThrow(RangeError);

    const clock = new ControllableTestClock(0);
    expect(() => clock.setTime(Number.NaN)).toThrow(RangeError);
    expect(() => clock.setTime(Number.NEGATIVE_INFINITY)).toThrow(RangeError);
    expect(() => clock.advanceBy(Number.NaN)).toThrow(RangeError);
    expect(() => clock.advanceBy(-1)).toThrow(RangeError);
  });
});
