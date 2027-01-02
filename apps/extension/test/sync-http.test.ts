import { describe, expect, it, vi } from 'vitest';
import {
  executeExtensionSyncRequest,
  MAX_SYNC_REQUEST_BODY_BYTES,
  toSyncOriginPattern,
} from '../src/sync-http.js';

const getPinnedOrigin = async () => 'https://sync.example.com';

describe('extension sync-http', () => {
  it('converts valid sync server URLs into exact Chrome origin match patterns', () => {
    expect(toSyncOriginPattern('https://sync.example.com')).toBe('https://sync.example.com/*');
    expect(toSyncOriginPattern('https://sync.example.com:8443/sub')).toBe(
      'https://sync.example.com:8443/*'
    );
    expect(toSyncOriginPattern('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787/*');
    expect(() => toSyncOriginPattern('http://sync.example.com')).toThrow(/HTTPS/i);
    expect(() => toSyncOriginPattern('https://user:pass@sync.example.com')).toThrow(/credentials/i);
  });

  it('fails closed when no origin is pinned even if host permissions (<all_urls>) are granted', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const contains = vi.fn(async () => true);

    await expect(
      executeExtensionSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/health', headers: {} },
        { fetchImpl, permissionsApi: { contains }, getPinnedOrigin: async () => null }
      )
    ).rejects.toThrow(/not pinned/i);

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('refuses to fetch when origin permission is not granted', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const contains = vi.fn(async () => false);

    await expect(
      executeExtensionSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/health', headers: {} },
        { fetchImpl, permissionsApi: { contains }, getPinnedOrigin }
      )
    ).rejects.toThrow(/permission/i);

    expect(contains).toHaveBeenCalledWith({ origins: ['https://sync.example.com/*'] });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('enforces origin pinning, header allowlist, no redirects, no cookies/cache, and size caps', async () => {
    const contains = vi.fn(async () => true);
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('{"status":"ok"}', {
        status: 200,
        headers: { 'content-type': 'application/json', 'set-cookie': 'a=b' },
      })
    );

    const res = await executeExtensionSyncRequest(
      {
        method: 'GET',
        url: 'https://sync.example.com/health',
        headers: { Accept: 'application/json' },
      },
      {
        fetchImpl,
        permissionsApi: { contains },
        getPinnedOrigin,
      }
    );

    expect(res.status).toBe(200);
    expect(res.headers['set-cookie']).toBeUndefined();
    expect(fetchImpl.mock.calls[0]?.[1]?.redirect).toBe('error');
    expect(fetchImpl.mock.calls[0]?.[1]?.credentials).toBe('omit');
    expect(fetchImpl.mock.calls[0]?.[1]?.cache).toBe('no-store');

    await expect(
      executeExtensionSyncRequest(
        { method: 'GET', url: 'https://evil.example.com/health', headers: {} },
        { fetchImpl, permissionsApi: { contains }, getPinnedOrigin }
      )
    ).rejects.toThrow(/pinned/i);

    await expect(
      executeExtensionSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/v1/vaults/../admin', headers: {} },
        { fetchImpl, permissionsApi: { contains }, getPinnedOrigin }
      )
    ).rejects.toThrow(/path/i);

    await expect(
      executeExtensionSyncRequest(
        {
          method: 'GET',
          url: 'https://sync.example.com/health',
          headers: { Cookie: 'session=abc' },
        },
        { fetchImpl, permissionsApi: { contains }, getPinnedOrigin }
      )
    ).rejects.toThrow(/Disallowed/i);

    await expect(
      executeExtensionSyncRequest(
        {
          method: 'GET',
          url: 'https://sync.example.com/health',
          headers: { 'Content-Type': 'application/json', 'content-type': 'text/plain' },
        },
        { fetchImpl, permissionsApi: { contains }, getPinnedOrigin }
      )
    ).rejects.toThrow(/duplicate/i);

    await expect(
      executeExtensionSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/health', headers: {}, body: '{}' },
        { fetchImpl, permissionsApi: { contains }, getPinnedOrigin }
      )
    ).rejects.toThrow(/not allowed for GET or DELETE/i);

    await expect(
      executeExtensionSyncRequest(
        {
          method: 'POST',
          url: 'https://sync.example.com/v1/vaults',
          headers: {},
          body: 'x'.repeat(MAX_SYNC_REQUEST_BODY_BYTES + 1),
        },
        { fetchImpl, permissionsApi: { contains }, getPinnedOrigin }
      )
    ).rejects.toThrow(/maximum allowed size/i);

    const redirectFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(null, { status: 307, headers: { location: 'https://evil.example.com' } })
      );
    await expect(
      executeExtensionSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/health', headers: {} },
        { fetchImpl: redirectFetch, permissionsApi: { contains }, getPinnedOrigin }
      )
    ).rejects.toThrow(/redirect/i);

    const declaredBigFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('tiny', {
        status: 200,
        headers: { 'content-length': '99999999' },
      })
    );
    await expect(
      executeExtensionSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/health', headers: {} },
        {
          fetchImpl: declaredBigFetch,
          permissionsApi: { contains },
          getPinnedOrigin,
          maxResponseBytes: 64,
        }
      )
    ).rejects.toThrow(/maximum allowed size/i);

    const oversizedStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(64));
        controller.enqueue(new Uint8Array(64));
        controller.close();
      },
    });
    const bigStreamFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response(oversizedStream));
    await expect(
      executeExtensionSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/health', headers: {} },
        {
          fetchImpl: bigStreamFetch,
          permissionsApi: { contains },
          getPinnedOrigin,
          maxResponseBytes: 100,
        }
      )
    ).rejects.toThrow(/maximum allowed size/i);
  });

  it('passes through 204/401/409/429/500 responses and normalizes timeout/network errors', async () => {
    const contains = vi.fn(async () => true);

    for (const [status, body] of [
      [204, null],
      [401, '{"error":"unauthorized"}'],
      [409, '{"error":"conflict"}'],
      [429, '{"error":"rate_limited"}'],
      [500, '{"error":"internal"}'],
    ] as const) {
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status }));
      const res = await executeExtensionSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/v1/vaults', headers: {} },
        { fetchImpl, permissionsApi: { contains }, getPinnedOrigin }
      );
      expect(res.status).toBe(status);
      expect(res.body).toBe(body ?? '');
    }

    const timeoutErr = new Error('timed out');
    timeoutErr.name = 'TimeoutError';
    const timeoutFetch = vi.fn<typeof fetch>().mockRejectedValue(timeoutErr);
    await expect(
      executeExtensionSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/health', headers: {} },
        { fetchImpl: timeoutFetch, permissionsApi: { contains }, getPinnedOrigin }
      )
    ).rejects.toThrow('Sync request timed out.');

    const netFetch = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(
      executeExtensionSyncRequest(
        { method: 'GET', url: 'https://sync.example.com/health', headers: {} },
        { fetchImpl: netFetch, permissionsApi: { contains }, getPinnedOrigin }
      )
    ).rejects.toThrow('Sync request network error.');
  });
});
