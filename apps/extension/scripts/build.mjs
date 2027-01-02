import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(extRoot, 'package.json'), 'utf8'));

const args = process.argv.slice(2);
const modeIdx = args.indexOf('--mode');
const mode = modeIdx !== -1 && args[modeIdx + 1] ? args[modeIdx + 1] : 'production';
const watch = args.includes('--watch');

if (mode !== 'production' && mode !== 'debug' && mode !== 'e2e') {
  throw new Error(`Invalid mode: ${mode}. Expected production, debug, or e2e.`);
}

const outDirName = mode === 'debug' ? 'dist-debug' : mode === 'e2e' ? 'dist-e2e' : 'dist';
const outDir = path.join(extRoot, outDirName);

const FORBIDDEN_REMOTE_URLS = [
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com',
  'https://www.google-analytics.com',
  'https://www.googletagmanager.com',
  'ingest.sentry.io',
];

async function loadManifestModule() {
  const compiled = await esbuild.build({
    entryPoints: [path.join(extRoot, 'src/manifest.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  });
  const code = compiled.outputFiles[0].text;
  const dataUrl = `data:text/javascript;base64,${Buffer.from(code, 'utf8').toString('base64')}`;
  return import(dataUrl);
}

function copyIcons() {
  const srcIcons = path.join(extRoot, 'public/icons');
  const destIcons = path.join(outDir, 'icons');
  fs.mkdirSync(destIcons, { recursive: true });
  for (const size of [16, 32, 48, 128]) {
    const filename = `icon-${size}.png`;
    const src = path.join(srcIcons, filename);
    if (!fs.existsSync(src)) {
      throw new Error(`Missing required icon: ${src}`);
    }
    const stat = fs.lstatSync(src);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Icon must be a regular file (not symlink): ${src}`);
    }
    fs.copyFileSync(src, path.join(destIcons, filename));
  }
}

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Unexpected symlink in build output: ${full}`);
    }
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function verifyBuild({
  ALLOWED_EXTENSION_PERMISSIONS,
  OPTIONAL_HOST_PERMISSIONS,
  EXTENSION_CSP,
  SIDEPANEL_CSP,
}) {
  const allowedPermissions = new Set(ALLOWED_EXTENSION_PERMISSIONS);
  const allowedOptionalHosts = [...OPTIONAL_HOST_PERMISSIONS];
  const manifestPath = path.join(outDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  if (manifest.manifest_version !== 3) {
    throw new Error(`Expected manifest_version 3, got ${manifest.manifest_version}`);
  }
  if (manifest.version !== pkg.version) {
    throw new Error(`Manifest version mismatch: ${manifest.version} !== ${pkg.version}`);
  }
  for (const perm of manifest.permissions ?? []) {
    if (!allowedPermissions.has(perm)) {
      throw new Error(`Disallowed extension permission: ${perm}`);
    }
  }
  const actualOptionalHosts = manifest.optional_host_permissions ?? [];
  if (
    actualOptionalHosts.length !== allowedOptionalHosts.length ||
    actualOptionalHosts.some((host, idx) => host !== allowedOptionalHosts[idx])
  ) {
    throw new Error(`Disallowed optional_host_permissions: ${JSON.stringify(actualOptionalHosts)}`);
  }
  for (const forbiddenField of [
    'host_permissions',
    'optional_permissions',
    'content_scripts',
    'externally_connectable',
    'web_accessible_resources',
  ]) {
    if (manifest[forbiddenField] !== undefined) {
      throw new Error(`Manifest must not declare ${forbiddenField}`);
    }
  }
  const csp = manifest.content_security_policy?.extension_pages ?? '';
  if (csp !== EXTENSION_CSP) {
    throw new Error(`Manifest extension_pages CSP mismatch: ${csp}`);
  }

  for (const rel of [
    'sidepanel.html',
    'background.js',
    'autofill-overlay.js',
    'icons/icon-16.png',
    'icons/icon-32.png',
    'icons/icon-48.png',
    'icons/icon-128.png',
  ]) {
    if (!fs.existsSync(path.join(outDir, rel))) {
      throw new Error(`Missing required build artifact: ${rel}`);
    }
  }

  const sidepanelHtml = fs.readFileSync(path.join(outDir, 'sidepanel.html'), 'utf8');
  if (!sidepanelHtml.includes(SIDEPANEL_CSP)) {
    throw new Error('sidepanel.html CSP meta tag does not enforce strict SIDEPANEL_CSP');
  }

  const files = walkFiles(outDir);
  for (const file of files) {
    const rel = path.relative(outDir, file);
    if (mode === 'production' && file.endsWith('.map')) {
      throw new Error(`Production build must not contain sourcemap: ${rel}`);
    }
    if (/\.(js|mjs|cjs|html|css|json)$/.test(file)) {
      const text = fs.readFileSync(file, 'utf8');
      if (mode !== 'e2e') {
        if (text.includes('__EWA_EXT_TEST__') || text.includes('__EWA_TEST__')) {
          throw new Error(`${mode} build leaked test bridge in: ${rel}`);
        }
      }
      if (text.includes('chrome.storage.sync')) {
        throw new Error(`${mode} build references chrome.storage.sync in: ${rel}`);
      }
      if (mode === 'production') {
        for (const remoteUrl of FORBIDDEN_REMOTE_URLS) {
          if (text.includes(remoteUrl)) {
            throw new Error(
              `Production build references forbidden remote URL (${remoteUrl}) in: ${rel}`
            );
          }
        }
      }
    }
  }

  console.log(`[extension:build] Verified ${outDirName}/ (${mode}) successfully.`);
}

async function runBuild() {
  const manifestMod = await loadManifestModule();

  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  const viteArgs = [path.join(extRoot, 'node_modules/vite/bin/vite.js'), 'build', '--mode', mode];
  if (watch) {
    viteArgs.push('--watch');
  }

  const bgOptions = {
    entryPoints: [path.join(extRoot, 'src/background.ts')],
    outfile: path.join(outDir, 'background.js'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'chrome116',
    minify: mode === 'production',
    sourcemap: mode === 'debug',
  };

  const overlayOptions = {
    entryPoints: [path.join(extRoot, 'src/autofill-overlay.ts')],
    outfile: path.join(outDir, 'autofill-overlay.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'chrome116',
    minify: mode === 'production',
    sourcemap: mode === 'debug',
  };

  let bgContext = null;
  let overlayContext = null;
  if (watch) {
    bgContext = await esbuild.context(bgOptions);
    await bgContext.rebuild();
    await bgContext.watch();
    overlayContext = await esbuild.context(overlayOptions);
    await overlayContext.rebuild();
    await overlayContext.watch();
  } else {
    await esbuild.build(bgOptions);
    await esbuild.build(overlayOptions);
  }

  copyIcons();
  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    `${JSON.stringify(manifestMod.buildManifest(mode, pkg.version), null, 2)}\n`,
    'utf8'
  );

  try {
    execFileSync(process.execPath, viteArgs, {
      cwd: extRoot,
      stdio: 'inherit',
    });
  } finally {
    if (bgContext) {
      await bgContext.dispose();
    }
    if (overlayContext) {
      await overlayContext.dispose();
    }
  }

  if (!watch) {
    verifyBuild(manifestMod);
  }
}

await runBuild();
