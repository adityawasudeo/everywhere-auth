const LOOPBACK_HOSTNAMES = new Set<string>(['127.0.0.1', 'localhost', '[::1]']);

export function validateSyncOrigin(rawServerUrl: string): URL {
  if (typeof rawServerUrl !== 'string' || rawServerUrl.length === 0 || rawServerUrl.length > 512) {
    throw new Error('Sync server URL is invalid.');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawServerUrl);
  } catch {
    throw new Error('Sync server URL is invalid.');
  }

  if (parsed.username !== '' || parsed.password !== '') {
    throw new Error('Sync server URL must not contain embedded credentials.');
  }

  const isHttps = parsed.protocol === 'https:';
  const isLoopbackHttp =
    parsed.protocol === 'http:' && LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase());

  if (!isHttps && !isLoopbackHttp) {
    throw new Error('Sync server must use HTTPS (HTTP is allowed only for loopback addresses).');
  }

  return parsed;
}

export function toSyncOriginPattern(rawServerUrl: string): string {
  const parsed = validateSyncOrigin(rawServerUrl);
  return `${parsed.origin}/*`;
}

export function extractPinnedOriginFromConfigJson(rawConfig: unknown): string | null {
  if (typeof rawConfig !== 'string' || rawConfig.length === 0) {
    return null;
  }
  try {
    const parsed = JSON.parse(rawConfig) as { serverUrl?: unknown };
    if (typeof parsed?.serverUrl !== 'string' || parsed.serverUrl.length === 0) {
      return null;
    }
    return validateSyncOrigin(parsed.serverUrl).origin;
  } catch {
    return null;
  }
}
