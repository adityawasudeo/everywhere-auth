const MAX_HOSTNAME_LENGTH = 253;
const IPV4_LITERAL_RE = /^\d+(\.\d+){3}$/;
const VALID_HOSTNAME_RE = /^[a-z0-9.-]+$/;

/**
 * Normalizes a URL or hostname to lowercase ASCII hostname without leading `"www."`.
 * Returns `null` for invalid or non-web (`chrome:`, `file:`, `about:`, etc.) inputs or IP literals.
 * Pure and side-effect-free (safe for lightweight service worker bundles).
 */
export function normalizeHostname(raw: string | null | undefined): string | null {
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) {
    return null;
  }

  let host = trimmed;
  if (trimmed.includes('://')) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    host = parsed.hostname;
  }

  host = host.toLowerCase().replace(/\.+$/, '');
  if (host.startsWith('www.') && host.indexOf('.', 4) !== -1) {
    host = host.slice(4);
  }
  if (
    !host ||
    host.length > MAX_HOSTNAME_LENGTH ||
    host.includes(':') ||
    IPV4_LITERAL_RE.test(host) ||
    !VALID_HOSTNAME_RE.test(host) ||
    host.startsWith('.') ||
    host.includes('..')
  ) {
    return null;
  }
  return host;
}
