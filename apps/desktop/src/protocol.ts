import fs from 'node:fs/promises';
import path from 'node:path';
import { protocol } from 'electron';
import { APP_HOST, APP_ORIGIN, APP_SCHEME } from './ipc-schema.js';

export const DESKTOP_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'; frame-ancestors 'none';";

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': DESKTOP_CSP,
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
};

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

export function getMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES[ext] ?? 'application/octet-stream';
}

export function resolveAssetPath(distRoot: string, requestUrl: string): string | null {
  const rawPathPart = requestUrl.split(/[?#]/, 1)[0] ?? '';
  let rawDecoded: string;
  try {
    rawDecoded = decodeURIComponent(rawPathPart);
  } catch {
    return null;
  }

  const rawSegments = rawDecoded.split(/[\\/]/);
  if (
    rawDecoded.includes('\0') ||
    rawDecoded.includes('\\') ||
    rawSegments.includes('..') ||
    rawSegments.includes('.')
  ) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return null;
  }

  if (
    parsed.protocol !== `${APP_SCHEME}:` ||
    parsed.hostname !== APP_HOST ||
    parsed.host !== APP_HOST ||
    (parsed.origin !== APP_ORIGIN && parsed.origin !== 'null') ||
    parsed.port !== '' ||
    parsed.username !== '' ||
    parsed.password !== ''
  ) {
    return null;
  }

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(parsed.pathname);
  } catch {
    return null;
  }

  if (
    decodedPath.includes('\0') ||
    decodedPath.includes('\\') ||
    decodedPath.split(/[\\/]/).includes('..')
  ) {
    return null;
  }

  const normalized =
    decodedPath === '/' || decodedPath === '' ? 'index.html' : decodedPath.replace(/^\/+/, '');
  if (normalized === '' || normalized === '.') {
    return null;
  }

  const root = path.resolve(distRoot);
  const resolved = path.resolve(root, normalized);

  if (!resolved.startsWith(root + path.sep)) {
    return null;
  }

  return resolved;
}

function createTextErrorResponse(status: number, text: string): Response {
  return new Response(text, {
    status,
    headers: {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
}

export function registerAppScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: false,
      },
    },
  ]);
}

export function installAppProtocolHandler(distRoot: string): void {
  const realRootPromise = fs.realpath(distRoot).catch(() => path.resolve(distRoot));

  protocol.handle(APP_SCHEME, async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return createTextErrorResponse(405, 'Method Not Allowed');
    }

    const filePath = resolveAssetPath(distRoot, request.url);
    if (!filePath) {
      return createTextErrorResponse(403, 'Forbidden');
    }

    try {
      const realRoot = await realRootPromise;
      const realFile = await fs.realpath(filePath);
      if (!realFile.startsWith(realRoot + path.sep)) {
        return createTextErrorResponse(403, 'Forbidden');
      }

      const stat = await fs.stat(realFile);
      if (!stat.isFile()) {
        return createTextErrorResponse(404, 'Not Found');
      }

      const body = request.method === 'HEAD' ? null : await fs.readFile(realFile);
      return new Response(body, {
        status: 200,
        headers: {
          ...SECURITY_HEADERS,
          'Content-Type': getMimeType(realFile),
          'Content-Length': String(stat.size),
        },
      });
    } catch {
      return createTextErrorResponse(404, 'Not Found');
    }
  });
}
