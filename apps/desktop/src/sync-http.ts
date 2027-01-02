import type { SyncHttpRequest, SyncHttpResponse } from './ipc-contract.js';

export const MAX_SYNC_REQUEST_BODY_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_SYNC_RESPONSE_BODY_BYTES = 4 * 1024 * 1024; // 4 MiB
export const DEFAULT_SYNC_TIMEOUT_MS = 15_000;
export const MAX_SYNC_TIMEOUT_MS = 15_000;

export const ALLOWED_SYNC_HEADERS = new Set<string>([
  'content-type',
  'accept',
  'x-ewa-auth-key',
  'x-ewa-timestamp',
  'x-ewa-nonce',
  'x-ewa-signature',
  'x-ewa-pair-token',
]);

const ALLOWED_SYNC_PATH_RE = /^\/(health|v1\/(vaults|pair)(\/[A-Za-z0-9._~-]+)*)$/;
const LOOPBACK_HOSTNAMES = new Set<string>(['127.0.0.1', 'localhost', '[::1]']);
// eslint-disable-next-line no-control-regex
const HEADER_CONTROL_RE = /[\x00-\x1f\x7f]/;

export interface ValidateSyncUrlOptions {
  pinnedOrigin?: string | null;
}

export function normalizeSyncOrigin(rawUrl: string): string {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 2048) {
    throw new Error('Sync request URL is invalid.');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Sync request URL is invalid.');
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('Sync request URL must not contain embedded credentials.');
  }

  const isHttps = parsed.protocol === 'https:';
  const isLoopbackHttp =
    parsed.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase());

  if (!isHttps && !isLoopbackHttp) {
    throw new Error('Sync server must use HTTPS (HTTP is allowed only for loopback addresses).');
  }

  return parsed.origin;
}

export function validateSyncUrl(rawUrl: string, options: ValidateSyncUrlOptions = {}): URL {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > 2048) {
    throw new Error('Sync request URL is invalid.');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Sync request URL is invalid.');
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('Sync request URL must not contain embedded credentials.');
  }

  if (parsed.search !== '' || parsed.hash !== '') {
    throw new Error('Sync request URL must not contain query parameters or fragments.');
  }

  const isHttps = parsed.protocol === 'https:';
  const isLoopbackHttp =
    parsed.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase());

  if (!isHttps && !isLoopbackHttp) {
    throw new Error('Sync server must use HTTPS (HTTP is allowed only for loopback addresses).');
  }

  const rawPath = parsed.pathname;
  if (
    rawPath.includes('..') ||
    rawPath.includes('\\') ||
    /%2e|%2f|%5c/i.test(rawPath) ||
    !ALLOWED_SYNC_PATH_RE.test(rawPath)
  ) {
    throw new Error('Sync request path is not allowed.');
  }

  if (!options.pinnedOrigin) {
    throw new Error('Sync request origin is not pinned.');
  }

  if (parsed.origin !== options.pinnedOrigin) {
    throw new Error('Sync request origin does not match the pinned sync server.');
  }

  return parsed;
}

export function validateSyncHeaders(headers: Record<string, string>): Record<string, string> {
  const sanitized: Record<string, string> = Object.create(null) as Record<string, string>;
  const entries = Object.entries(headers);
  if (entries.length > 16) {
    throw new Error('Sync request contains too many headers.');
  }

  for (const [rawKey, rawValue] of entries) {
    if (rawKey !== rawKey.trim() || HEADER_CONTROL_RE.test(rawKey)) {
      throw new Error('Sync request header name is invalid.');
    }
    const key = rawKey.toLowerCase();
    if (!ALLOWED_SYNC_HEADERS.has(key)) {
      throw new Error(`Disallowed sync request header: ${key}`);
    }
    if (Object.prototype.hasOwnProperty.call(sanitized, key)) {
      throw new Error('Sync request contains duplicate headers.');
    }
    if (
      typeof rawValue !== 'string' ||
      rawValue.length > 1024 ||
      HEADER_CONTROL_RE.test(rawValue)
    ) {
      throw new Error('Sync request header value is invalid.');
    }
    sanitized[key] = rawValue;
  }

  return sanitized;
}

export function extractPinnedOriginFromConfigJson(rawConfig: string | null): string | null {
  if (!rawConfig) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawConfig) as { serverUrl?: unknown };
    if (typeof parsed?.serverUrl !== 'string' || parsed.serverUrl.length === 0) {
      return null;
    }
    const url = new URL(parsed.serverUrl);
    if (url.username !== '' || url.password !== '') {
      return null;
    }
    const isHttps = url.protocol === 'https:';
    const isLoopbackHttp =
      url.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(url.hostname.toLowerCase());
    if (!isHttps && !isLoopbackHttp) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredLength = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error('Sync response exceeds maximum allowed size.');
    }
  }

  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
      throw new Error('Sync response exceeds maximum allowed size.');
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error('Sync response exceeds maximum allowed size.');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(combined);
}

export interface ExecuteDesktopSyncRequestOptions {
  fetchImpl?: typeof globalThis.fetch;
  getPinnedOrigin?: () => Promise<string | null>;
  maxRequestBytes?: number;
  maxResponseBytes?: number;
  defaultTimeoutMs?: number;
}

export async function executeDesktopSyncRequest(
  req: SyncHttpRequest,
  options: ExecuteDesktopSyncRequestOptions = {}
): Promise<SyncHttpResponse> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const maxRequestBytes = options.maxRequestBytes ?? MAX_SYNC_REQUEST_BODY_BYTES;
  const maxResponseBytes = options.maxResponseBytes ?? MAX_SYNC_RESPONSE_BODY_BYTES;
  const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_SYNC_TIMEOUT_MS;

  const pinnedOrigin = options.getPinnedOrigin ? await options.getPinnedOrigin() : null;
  const validatedUrl = validateSyncUrl(req.url, { pinnedOrigin });
  const sanitizedHeaders = validateSyncHeaders(req.headers);

  if (req.body !== undefined) {
    if (req.method === 'GET' || req.method === 'DELETE') {
      throw new Error('Sync request body is not allowed for GET or DELETE.');
    }
    if (Buffer.byteLength(req.body, 'utf8') > maxRequestBytes) {
      throw new Error('Sync request body exceeds maximum allowed size.');
    }
  }

  const timeoutMs =
    typeof req.timeoutMs === 'number' && Number.isFinite(req.timeoutMs)
      ? Math.min(MAX_SYNC_TIMEOUT_MS, Math.max(1, Math.trunc(req.timeoutMs)))
      : defaultTimeoutMs;

  let response: Response;
  try {
    response = await fetchImpl(validatedUrl.toString(), {
      method: req.method,
      headers: sanitizedHeaders,
      body: req.body,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new Error('Sync request timed out.');
    }
    throw new Error('Sync request network error.');
  }

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('Sync request redirects are not allowed.');
  }

  const body = await readBoundedResponseText(response, maxResponseBytes);

  const responseHeaders: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    const lowerKey = key.toLowerCase();
    if (lowerKey !== 'set-cookie' && lowerKey !== 'set-cookie2') {
      responseHeaders[lowerKey] = value;
    }
  });

  return {
    status: response.status,
    headers: responseHeaders,
    body,
  };
}
