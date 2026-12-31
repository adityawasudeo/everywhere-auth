import type { ClockProvider } from './types.js';

export class SystemClock implements ClockProvider {
  now(): number {
    return Date.now();
  }
}

export type ClockListener = (nowMs: number) => void;

export class ControllableTestClock implements ClockProvider {
  private currentMs: number;
  private readonly listeners = new Set<ClockListener>();

  constructor(initialEpochMs = 0) {
    if (!Number.isFinite(initialEpochMs)) {
      throw new RangeError(`initialEpochMs must be a finite number, got ${initialEpochMs}`);
    }
    this.currentMs = initialEpochMs;
  }

  now(): number {
    return this.currentMs;
  }

  setTime(epochMs: number): void {
    if (!Number.isFinite(epochMs)) {
      throw new RangeError(`epochMs must be a finite number, got ${epochMs}`);
    }
    this.currentMs = epochMs;
    this.notify();
  }

  advanceBy(deltaMs: number): void {
    if (!Number.isFinite(deltaMs) || deltaMs < 0) {
      throw new RangeError(`deltaMs must be a finite non-negative number, got ${deltaMs}`);
    }
    this.currentMs += deltaMs;
    this.notify();
  }

  subscribe(listener: ClockListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener(this.currentMs);
    }
  }
}
