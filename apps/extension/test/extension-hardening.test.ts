import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ALLOWED_EXTENSION_PERMISSIONS,
  EXTENSION_CSP,
  OPTIONAL_HOST_PERMISSIONS,
  SIDEPANEL_CSP,
  buildManifest,
} from '../src/manifest.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(extRoot, 'package.json'), 'utf8')) as {
  version: string;
};

function walkFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

describe('extension-hardening', () => {
  it('builds hardened production and debug manifests with zero forbidden fields', () => {
    const prod = buildManifest('production', pkg.version);
    expect(prod.manifest_version).toBe(3);
    expect(prod.name).toBe('Everywhere Auth');
    expect(prod.version).toBe(pkg.version);
    expect(prod.permissions).toEqual([...ALLOWED_EXTENSION_PERMISSIONS]);
    expect(prod.optional_host_permissions).toEqual([...OPTIONAL_HOST_PERMISSIONS]);
    expect(prod.content_security_policy.extension_pages).toBe(EXTENSION_CSP);
    expect(prod).not.toHaveProperty('host_permissions');
    expect(prod).not.toHaveProperty('optional_permissions');
    expect(prod).not.toHaveProperty('content_scripts');
    expect(prod).not.toHaveProperty('externally_connectable');
    expect(prod).not.toHaveProperty('web_accessible_resources');

    const debug = buildManifest('debug', pkg.version);
    expect(debug.name).toBe('Everywhere Auth (Dev)');
  });

  it('enforces strict connect-src none CSP on sidepanel.html and hardened service-worker CSP in manifest.ts', () => {
    const html = fs.readFileSync(path.join(extRoot, 'sidepanel.html'), 'utf8');
    expect(html).toContain(`content="${SIDEPANEL_CSP}"`);
    expect(SIDEPANEL_CSP).toContain("connect-src 'none'");
    expect(EXTENSION_CSP).toContain('connect-src https: http://127.0.0.1:* http://localhost:*');
    expect(EXTENSION_CSP).not.toContain('connect-src *');
  });

  it('has all 4 icon PNGs present and non-empty', () => {
    for (const size of [16, 32, 48, 128]) {
      const iconPath = path.join(extRoot, `public/icons/icon-${size}.png`);
      expect(fs.existsSync(iconPath)).toBe(true);
      expect(fs.statSync(iconPath).size).toBeGreaterThan(0);
    }
  });

  it('has zero chrome.storage.sync references in src/', () => {
    const srcFiles = walkFiles(path.join(extRoot, 'src'));
    for (const full of srcFiles) {
      const text = fs.readFileSync(full, 'utf8');
      expect(text).not.toContain('chrome.storage.sync');
    }
  });

  it('verifies built production dist/ invariants when dist/ exists', () => {
    const distDir = path.join(extRoot, 'dist');
    if (!fs.existsSync(path.join(distDir, 'manifest.json'))) {
      return;
    }

    const builtManifest = JSON.parse(
      fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8')
    ) as Record<string, unknown>;
    expect(builtManifest).toEqual(buildManifest('production', pkg.version));

    const bgPath = path.join(distDir, 'background.js');
    const bgSize = fs.statSync(bgPath).size;
    // Background SW stays lightweight and never bundles hash-wasm/argon2 WASM
    expect(bgSize).toBeLessThan(220_000);
    const bgText = fs.readFileSync(bgPath, 'utf8');
    expect(bgText).not.toContain('hash-wasm');
    expect(bgText).not.toContain('argon2_wasm');
    expect(fs.existsSync(path.join(distDir, 'autofill-overlay.js'))).toBe(true);

    for (const size of [16, 32, 48, 128]) {
      const iconPath = path.join(distDir, `icons/icon-${size}.png`);
      expect(fs.existsSync(iconPath)).toBe(true);
      expect(fs.statSync(iconPath).size).toBeGreaterThan(0);
    }

    const distFiles = walkFiles(distDir);
    for (const full of distFiles) {
      expect(full.endsWith('.map')).toBe(false);
      if (/\.(js|mjs|cjs|html|css|json)$/.test(full)) {
        const text = fs.readFileSync(full, 'utf8');
        expect(text).not.toContain('__EWA_EXT_TEST__');
        expect(text).not.toContain('__EWA_TEST__');
        expect(text).not.toContain('chrome.storage.sync');
      }
    }
  });
});
