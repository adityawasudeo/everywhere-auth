import { describe, expect, it, vi } from 'vitest';
import {
  executeDesktopSyncRequest,
  extractPinnedOriginFromConfigJson,
  MAX_SYNC_REQUEST_BODY_BYTES,
  normalizeSyncOrigin,
  validateSyncHeaders,
  validateSyncUrl,
} from '../src/sync-http.js';

const PINNED_HTTPS = { pinnedOrigin: 'https://sync.example.com' };

describe('desktop sync-http', () => {
  it('allows https origins and loopback http origins with allowlisted paths when pinned', () => {
    expect(validateSyncUrl('https://sync.example.com/health', PINNED_HTTPS).href).toBe(
      'https://sync.example.com/health'
    );
    expect(validateSyncUrl('https://sync.example.com/v1/vaults', PINNED_HTTPS).href).toBe(
      'https://sync.example.com/v1/vaults'
    );
    expect(
      validateSyncUrl('https://sync.example.com/v1/vaults/abc-123/sync', PINNED_HTTPS).href
    ).toBe('https://sync.example.com/v1/vaults/abc-123/sync');
    expect(validateSyncUrl('https://sync.example.com/v1/pair/p1/status', PINNED_HTTPS).href).toBe(
      'https://sync.example.com/v1/pair/p1/status'
    );
    expect(
      validateSyncUrl('http://127.0.0.1:8787/health', { pinnedOrigin: 'http://127.0.0.1:8787' })
        .href
    ).toBe('http://127.0.0.1:8787/health');
    expect(
      validateSyncUrl('http://localhost:8787/v1/pair', { pinnedOrigin: 'http://localhost:8787' })
        .href
    ).toBe('http://localhost:8787/v1/pair');
    expect(
      validateSyncUrl('http://[::1]:8787/health', { pinnedOrigin: 'http://[::1]:8787' }).href
    ).toBe('http://[::1]:8787/health');
    expect(normalizeSyncOrigin('https://sync.example.com/v1/vaults')).toBe(
      'https://sync.example.com'
    );
  });

  it('fails closed when pinnedOrigin is missing and rejects bad schemes, credentials, query/hash, and paths', () => {
    expect(() => validateSyncUrl('https://sync.example.com/health')).toThrow(/not pinned/i);
    expect(() =>
      validateSyncUrl('https://sync.example.com/health', { pinnedOrigin: null })
    ).toThrow(/not pinned/i);
    expect(() => validateSyncUrl('http://sync.example.com/health', PINNED_HTTPS)).toThrow(/HTTPS/i);
    expect(() => validateSyncUrl('http://10.0.0.5:8787/health', PINNED_HTTPS)).toThrow(/HTTPS/i);
    expect(() =>
      validateSyncUrl('https://user:pass@sync.example.com/health', PINNED_HTTPS)
    ).toThrow(/credentials/i);
    expect(() => validateSyncUrl('https://sync.example.com/health?foo=bar', PINNED_HTTPS)).toThrow(
      /query/i
    );
    expect(() => validateSyncUrl('https://sync.example.com/health#frag', PINNED_HTTPS)).toThrow(
      /query/i
    );
    expect(() => validateSyncUrl('https://sync.example.com/admin', PINNED_HTTPS)).toThrow(/path/i);
    expect(() => validateSyncUrl('https://sync.example.com/v1/other', PINNED_HTTPS)).toThrow(
      /path/i
    );
    expect(() =>
      validateSyncUrl('https://sync.example.com/v1/vaults/../admin', PINNED_HTTPS)
    ).toThrow(/path/i);
    expect(() =>
      validateSyncUrl('https://sync.example.com/v1/vaults/%2e%2e/admin', PINNED_HTTPS)
    ).toThrow(/path/i);
    expect(() => validateSyncUrl('https://other.example.com/v1/vaults', PINNED_HTTPS)).toThrow(
      /pinned/i
    );
  });

  it('enforces strict header allowlist, blocks duplicates, whitespace, control chars, and count/length caps', () => {
    const ok = validateSyncHeaders({
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Ewa-Auth-Key': 'auth',
      'X-Ewa-Timestamp': '123',
      'X-Ewa-Nonce': 'nonce',
      'X-Ewa-Signature': 'sig',
      'X-Ewa-Pair-Token': 'tok',
    });
    expect(ok['content-type']).toBe('application/json');
    expect(ok['x-ewa-auth-key']).toBe('auth');

    expect(() => validateSyncHeaders({ Cookie: 'sid=1' })).toThrow(/Disallowed/i);
    expect(() => validateSyncHeaders({ Authorization: 'Bearer x' })).toThrow(/Disallowed/i);
    expect(() => validateSyncHeaders({ Host: 'evil.com' })).toThrow(/Disallowed/i);
    expect(() => validateSyncHeaders({ 'X-Ewa-Auth-Key': 'a\nb' })).toThrow(/invalid/i);
    expect(() => validateSyncHeaders({ 'X-Ewa-Auth-Key': 'a\x1fb' })).toThrow(/invalid/i);
    expect(() => validateSyncHeaders({ 'X-Ewa-Auth-Key': 'a\x7fb' })).toThrow(/invalid/i);
    expect(() => validateSyncHeaders({ ' Content-Type': 'application/json' })).toThrow(/invalid/i);
    expect(() =>
      validateSyncHeaders({
        'Content-Type': 'application/json',
        'content-type': 'text/plain',
      })
    ).toThrow(/duplicate/i);
    expect(() => validateSyncHeaders({ 'X-Ewa-Auth-Key': 'a'.repeat(1025) })).toThrow(/invalid/i);
    const tooMany: Record<string, string> = {};
    for (let i = 0; i < 17; i += 1) {
      tooMany[`x-h-${i}`] = '1';
    }
    expect(() => validateSyncHeaders(tooMany)).toThrow(/too many/i);
  });

  it('extracts pinned origin safely from ewa_sync_config_v1', () => {
    expect(
      extractPinnedOriginFromConfigJson(
        JSON.stringify({ serverUrl: 'https://sync.example.com:8443/prefix' })
      )
    ).toBe('https://sync.example.com:8443');
    expect(
      extractPinnedOriginFromConfigJson(JSON.stringify({ serverUrl: 'http://127.0.0.1:8787' }))
    ).toBe('http://127.0.0.1:8787');
    expect(
      extractPinnedOriginFromConfigJson(JSON.stringify({ serverUrl: 'http://evil.example.com' }))
    ).toBeNull();
    expect(extractPinnedOriginFromConfigJson('{bad-json')).toBeNull();
    expect(extractPinnedOriginFromConfigJson(null)).toBeNull();
  });

  it('executes requests with redirect: error, credentials: omit, cache: no-store, and strips set-cookie', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('{"ok":true}', {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'set-cookie': 'tracking=1',
        },
      })
    );

    const res = await executeDesktopSyncRequest(
      {
        method: 'POST',
        url: 'https://sync.example.com/v1/vaults',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        timeoutMs: 5_000,
      },
      {
        fetchImpl,
        getPinnedOrigin: async () => 'https://sync.example.com',
      }
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://sync.example.com/v1/vaults');
    expect(init?.redirect).toBe('error');
    expect(init?.credentials).toBe('omit');
    expect(init?.cache).toBe('no-store');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(res.status).toBe(200);
    expect(res.body).toBe('{"ok":true}');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('passes through 204/401/409/429/500 responses without throwing', async () => {
    for (const [status, body] of [
      [204, null],
      [401, '{"error":"unauthorized"}'],
      [409, '{"error":"conflict","currentSeq":2}'],
      [429, '{"error":"rate_limited"}'],
      [500, '{"error":"internal"}'],
    ] as const) {
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }));
      const res = await executeDesktopSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/v1/vaults', headers: {} },
        { fetchImpl, getPinnedOrigin: async () => 'https://sync.example.com' }
      );
      expect(res.status).toBe(status);
      expect(res.body).toBe(body ?? '');
    }
  });

  it('blocks 3xx redirects, GET/DELETE bodies, oversized request/response bodies, and normalizes fetch errors', async () => {
    const getPinnedOrigin = async () => 'https://sync.example.com';

    const redirectFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(null, { status: 302, headers: { location: 'https://evil.example.com' } })
      );
    await expect(
      executeDesktopSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/health', headers: {} },
        { fetchImpl: redirectFetch, getPinnedOrigin }
      )
    ).rejects.toThrow(/redirect/i);

    const noopFetch = vi.fn<typeof fetch>();
    await expect(
      executeDesktopSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/health', headers: {}, body: '{}' },
        { fetchImpl: noopFetch, getPinnedOrigin }
      )
    ).rejects.toThrow(/not allowed for GET or DELETE/i);

    await expect(
      executeDesktopSyncRequest(
        {
          method: 'POST',
          url: 'https://sync.example.com/v1/vaults',
          headers: {},
          body: 'a'.repeat(MAX_SYNC_REQUEST_BODY_BYTES + 1),
        },
        { fetchImpl: noopFetch, getPinnedOrigin }
      )
    ).rejects.toThrow(/maximum allowed size/i);
    expect(noopFetch).not.toHaveBeenCalled();

    const declaredBigFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('tiny', {
        status: 200,
        headers: { 'content-length': '99999999' },
      })
    );
    await expect(
      executeDesktopSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/health', headers: {} },
        { fetchImpl: declaredBigFetch, getPinnedOrigin, maxResponseBytes: 100 }
      )
    ).rejects.toThrow(/maximum allowed size/i);

    const oversizedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(64));
        controller.enqueue(new Uint8Array(64));
        controller.close();
      },
    });
    const bigResFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response(oversizedStream));
    await expect(
      executeDesktopSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/health', headers: {} },
        { fetchImpl: bigResFetch, getPinnedOrigin, maxResponseBytes: 100 }
      )
    ).rejects.toThrow(/maximum allowed size/i);

    const timeoutErr = new Error('timed out');
    timeoutErr.name = 'TimeoutError';
    const timeoutFetch = vi.fn<typeof fetch>().mockRejectedValue(timeoutErr);
    await expect(
      executeDesktopSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/health', headers: {} },
        { fetchImpl: timeoutFetch, getPinnedOrigin }
      )
    ).rejects.toThrow('Sync request timed out.');

    const netFetch = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('ECONNREFUSED'));
    await expect(
      executeDesktopSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/health', headers: {} },
        { fetchImpl: netFetch, getPinnedOrigin }
      )
    ).rejects.toThrow('Sync request network error.');
  });

  it('rejects requests when no origin is pinned or origin differs before calling fetch', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(
      executeDesktopSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/health', headers: {} },
        { fetchImpl, getPinnedOrigin: async () => null }
      )
    ).rejects.toThrow(/not pinned/i);

    await expect(
      executeDesktopSyncRequest(
        { method: 'GET', url: 'https://other.example.com/health', headers: {} },
        {
          fetchImpl,
          getPinnedOrigin: async () => 'https://sync.example.com',
        }
      )
    ).rejects.toThrow(/pinned/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
