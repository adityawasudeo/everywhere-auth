import { describe, expect, it } from 'vitest';
import { CORE_SCHEMA_VERSION } from '../src/index.js';

describe('core smoke test', () => {
  it('exports CORE_SCHEMA_VERSION === 1', () => {
    expect(CORE_SCHEMA_VERSION).toBe(1);
  });

  it('has Web Crypto subtle SHA-256 available', async () => {
    expect(globalThis.crypto?.subtle).toBeDefined();
    const input = new TextEncoder().encode('everywhere-auth');
    const digest = await globalThis.crypto.subtle.digest('SHA-256', input);
    const bytes = new Uint8Array(digest);
    expect(bytes.byteLength).toBe(32);
  });
});
