/**
 * Bounded sliding-window in-memory rate limiter with automatic pruning
 * and injectable clock for deterministic tests.
 */
export class SlidingWindowRateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxBuckets: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, number[]>();
  private lastPruneMs: number;

  constructor(options: {
    maxRequests: number;
    windowMs: number;
    maxBuckets?: number;
    now?: () => number;
  }) {
    this.maxRequests = options.maxRequests;
    this.windowMs = options.windowMs;
    this.maxBuckets = options.maxBuckets ?? 50_000;
    this.now = options.now ?? (() => Date.now());
    this.lastPruneMs = this.now();
  }

  allow(key: string): boolean {
    const current = this.now();

    if (
      this.buckets.size >= this.maxBuckets ||
      (this.buckets.size > 0 && current - this.lastPruneMs >= this.windowMs)
    ) {
      this.prune(current);
    }

    const cutoff = current - this.windowMs;
    const existing = this.buckets.get(key);
    const active = existing ? existing.filter((t) => t > cutoff) : [];

    // Maintain LRU insertion order in Map so oldest buckets evict first under pressure
    if (existing !== undefined) {
      this.buckets.delete(key);
    } else if (this.buckets.size >= this.maxBuckets) {
      const oldestKey = this.buckets.keys().next().value;
      if (oldestKey !== undefined) {
        this.buckets.delete(oldestKey);
      }
    }

    if (active.length >= this.maxRequests) {
      this.buckets.set(key, active);
      return false;
    }

    active.push(current);
    this.buckets.set(key, active);
    return true;
  }

  prune(nowMs = this.now()): void {
    this.lastPruneMs = nowMs;
    const cutoff = nowMs - this.windowMs;
    for (const [key, timestamps] of this.buckets.entries()) {
      const active = timestamps.filter((t) => t > cutoff);
      if (active.length === 0) {
        this.buckets.delete(key);
      } else {
        this.buckets.set(key, active);
      }
    }
  }

  size(): number {
    return this.buckets.size;
  }
}
