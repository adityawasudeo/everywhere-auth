import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ProtocolHandler = (request: Request) => Promise<Response> | Response;
let capturedHandler: ProtocolHandler | null = null;

vi.mock('electron', () => ({
  protocol: {
    registerSchemesAsPrivileged: vi.fn(),
    handle: vi.fn((_scheme: string, handler: ProtocolHandler) => {
      capturedHandler = handler;
    }),
  },
}));

import {
  BiometricsAuthSchema,
  ClipboardCopySchema,
  FilePickSchema,
  FileSaveSchema,
  isTrustedSenderUrl,
  MAX_EXPORT_FILE_BYTES,
  MAX_VAULT_BYTES,
  SecretKeySchema,
  SecretSetSchema,
  VaultWriteSchema,
} from '../src/ipc-schema.js';
import {
  DESKTOP_CSP,
  getMimeType,
  installAppProtocolHandler,
  resolveAssetPath,
} from '../src/protocol.js';

describe('IPC schemas & protocol path guard', () => {
  it('isTrustedSenderUrl accepts only strict app://everywhere-auth origin', () => {
    expect(isTrustedSenderUrl('app://everywhere-auth/index.html')).toBe(true);
    expect(isTrustedSenderUrl('app://everywhere-auth')).toBe(true);
    expect(isTrustedSenderUrl('app://everywhere-auth:8080/index.html')).toBe(false);
    expect(isTrustedSenderUrl('app://user@everywhere-auth/index.html')).toBe(false);
    expect(isTrustedSenderUrl('https://everywhere-auth.com/')).toBe(false);
    expect(isTrustedSenderUrl('file:///index.html')).toBe(false);
    expect(isTrustedSenderUrl('app://other/index.html')).toBe(false);
    expect(isTrustedSenderUrl(undefined)).toBe(false);
  });

  it('resolveAssetPath resolves valid paths and blocks traversal, backslashes, root dir, and port/userinfo', () => {
    const distRoot = path.resolve('/app/client-dist');
    expect(resolveAssetPath(distRoot, 'app://everywhere-auth/')).toBe(
      path.join(distRoot, 'index.html')
    );
    expect(resolveAssetPath(distRoot, 'app://everywhere-auth/assets/index.js')).toBe(
      path.join(distRoot, 'assets', 'index.js')
    );
    expect(resolveAssetPath(distRoot, 'app://everywhere-auth///')).toBeNull();
    expect(resolveAssetPath(distRoot, 'app://everywhere-auth/.')).toBeNull();
    expect(resolveAssetPath(distRoot, 'app://everywhere-auth/../secret')).toBeNull();
    expect(resolveAssetPath(distRoot, 'app://everywhere-auth/%2e%2e/secret')).toBeNull();
    expect(resolveAssetPath(distRoot, 'app://everywhere-auth/assets%5cindex.js')).toBeNull();
    expect(resolveAssetPath(distRoot, 'app://everywhere-auth:1234/index.html')).toBeNull();
    expect(resolveAssetPath(distRoot, 'app://user@everywhere-auth/index.html')).toBeNull();
    expect(resolveAssetPath(distRoot, 'app://evil/index.html')).toBeNull();
    expect(resolveAssetPath(distRoot, 'app://everywhere-auth/index.html%00.png')).toBeNull();
  });

  it('getMimeType maps web and WASM extensions accurately', () => {
    expect(getMimeType('index.html')).toBe('text/html; charset=utf-8');
    expect(getMimeType('crypto.worker.js')).toBe('application/javascript; charset=utf-8');
    expect(getMimeType('main.MJS')).toBe('application/javascript; charset=utf-8');
    expect(getMimeType('argon2.wasm')).toBe('application/wasm');
    expect(getMimeType('styles.css')).toBe('text/css; charset=utf-8');
    expect(getMimeType('unknown.bin')).toBe('application/octet-stream');
  });

  it('Zod schemas validate all IPC inputs strictly', () => {
    expect(SecretKeySchema.safeParse('valid.key_1-2').success).toBe(true);
    expect(SecretKeySchema.safeParse('../evil').success).toBe(false);
    expect(SecretKeySchema.safeParse('__proto__').success).toBe(false);
    expect(SecretKeySchema.safeParse('constructor').success).toBe(false);

    expect(SecretSetSchema.safeParse({ key: 'k', value: 'v' }).success).toBe(true);
    expect(SecretSetSchema.safeParse({ key: 'k', value: 'v', extra: true }).success).toBe(false);

    expect(VaultWriteSchema.safeParse(new Uint8Array(16)).success).toBe(true);
    expect(VaultWriteSchema.safeParse(new Uint8Array(MAX_VAULT_BYTES + 1)).success).toBe(false);

    expect(
      FileSaveSchema.safeParse({
        filename: 'backup.ewa',
        data: new Uint8Array(32),
        mimeType: 'application/octet-stream',
      }).success
    ).toBe(true);
    expect(
      FileSaveSchema.safeParse({
        filename: 'backup.ewa',
        data: new Uint8Array(MAX_EXPORT_FILE_BYTES + 1),
        mimeType: 'application/octet-stream',
      }).success
    ).toBe(false);

    expect(FilePickSchema.safeParse(['.ewa']).success).toBe(true);
    expect(FilePickSchema.safeParse([]).success).toBe(false);
    expect(FilePickSchema.safeParse(['../ewa']).success).toBe(false);

    expect(ClipboardCopySchema.safeParse({ text: '123456', autoClearMs: 30_000 }).success).toBe(
      true
    );
    expect(ClipboardCopySchema.safeParse({ text: '123456', extra: 1 } as unknown).success).toBe(
      false
    );
    expect(ClipboardCopySchema.safeParse({ text: '123456', autoClearMs: 500 }).success).toBe(false);
    expect(ClipboardCopySchema.safeParse({ text: '123456', autoClearMs: 500_000 }).success).toBe(
      false
    );

    expect(BiometricsAuthSchema.safeParse('Unlock Everywhere Auth').success).toBe(true);
    expect(BiometricsAuthSchema.safeParse('Line1\nLine2').success).toBe(false);
    expect(BiometricsAuthSchema.safeParse('').success).toBe(false);
  });
});

describe('installAppProtocolHandler', () => {
  let tmpDir: string;

  beforeEach(async () => {
    capturedHandler = null;
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ewa-protocol-'));
    await fs.writeFile(path.join(tmpDir, 'index.html'), '<html>ok</html>');
    await fs.mkdir(path.join(tmpDir, 'assets'));
    await fs.writeFile(path.join(tmpDir, 'assets', 'worker.js'), 'console.log(1);');
    installAppProtocolHandler(tmpDir);
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  it('serves GET and HEAD with CSP, nosniff, Cache-Control, and Content-Length', async () => {
    expect(capturedHandler).not.toBeNull();
    const res = await capturedHandler!(new Request('app://everywhere-auth/index.html'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Security-Policy')).toBe(DESKTOP_CSP);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('Content-Type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('Content-Length')).toBe('15');
    expect(await res.text()).toBe('<html>ok</html>');

    const headRes = await capturedHandler!(
      new Request('app://everywhere-auth/assets/worker.js', { method: 'HEAD' })
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('Content-Type')).toBe('application/javascript; charset=utf-8');
    expect(headRes.headers.get('Content-Length')).toBe('15');
    expect(await headRes.text()).toBe('');
  });

  it('attaches CSP and nosniff headers to 403, 404, and 405 error responses and blocks symlink escape', async () => {
    const methodRes = await capturedHandler!(
      new Request('app://everywhere-auth/index.html', { method: 'POST' })
    );
    expect(methodRes.status).toBe(405);
    expect(methodRes.headers.get('Content-Security-Policy')).toBe(DESKTOP_CSP);
    expect(methodRes.headers.get('X-Content-Type-Options')).toBe('nosniff');

    const forbiddenHostRes = await capturedHandler!(new Request('app://evil/index.html'));
    expect(forbiddenHostRes.status).toBe(403);
    expect(forbiddenHostRes.headers.get('Content-Security-Policy')).toBe(DESKTOP_CSP);

    const traversalRes = await capturedHandler!({
      method: 'GET',
      url: 'app://everywhere-auth/%2e%2e/secret',
    } as Request);
    expect(traversalRes.status).toBe(403);
    expect(traversalRes.headers.get('Content-Security-Policy')).toBe(DESKTOP_CSP);

    const missingRes = await capturedHandler!(new Request('app://everywhere-auth/missing.js'));
    expect(missingRes.status).toBe(404);
    expect(missingRes.headers.get('Content-Security-Policy')).toBe(DESKTOP_CSP);

    if (process.platform !== 'win32') {
      const outsideFile = path.join(os.tmpdir(), `ewa-outside-${Date.now()}.txt`);
      await fs.writeFile(outsideFile, 'secret');
      try {
        await fs.symlink(outsideFile, path.join(tmpDir, 'escape.txt'));
        const symlinkRes = await capturedHandler!(new Request('app://everywhere-auth/escape.txt'));
        expect(symlinkRes.status).toBe(403);
      } finally {
        await fs.unlink(outsideFile).catch(() => undefined);
      }
    }
  });
});
