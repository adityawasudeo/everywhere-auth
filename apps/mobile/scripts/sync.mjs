import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { extname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const mobileDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const clientDistDir = resolve(mobileDir, '../client/dist');
const clientIndexHtml = resolve(clientDistDir, 'index.html');
const SCANNED_EXTENSIONS = new Set(['.html', '.js', '.mjs', '.cjs']);

if (!existsSync(clientIndexHtml)) {
  console.error(
    `Missing ${clientIndexHtml}. Run "pnpm --filter @everywhere-auth/client build" first.`
  );
  process.exit(1);
}

const indexHtmlContent = readFileSync(clientIndexHtml, 'utf8');
if (!indexHtmlContent.includes("connect-src 'none'")) {
  console.error(
    `Refusing to sync mobile bundle: ${clientIndexHtml} is missing strict CSP "connect-src 'none'".`
  );
  process.exit(1);
}

function scanForTestMarker(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      scanForTestMarker(fullPath);
    } else if (entry.isFile() && SCANNED_EXTENSIONS.has(extname(entry.name))) {
      const content = readFileSync(fullPath, 'utf8');
      if (content.includes('__EWA_TEST__')) {
        console.error(
          `Refusing to sync mobile bundle: forbidden __EWA_TEST__ marker found in ${relative(clientDistDir, fullPath)}.`
        );
        process.exit(1);
      }
    }
  }
}

scanForTestMarker(clientDistDir);

const copyOnly = process.argv.includes('--copy-only');
const platformIdx = process.argv.indexOf('--platform');
const targetPlatform = platformIdx !== -1 ? process.argv[platformIdx + 1] : undefined;

if (targetPlatform !== undefined && targetPlatform !== 'android' && targetPlatform !== 'ios') {
  console.error(`Invalid --platform "${targetPlatform}". Expected "android" or "ios".`);
  process.exit(1);
}

const hasIos = existsSync(resolve(mobileDir, 'ios'));
const hasAndroid = existsSync(resolve(mobileDir, 'android'));

if (targetPlatform === 'ios' && !hasIos) {
  console.error('Native iOS project (ios/) not found.');
  process.exit(1);
}
if (targetPlatform === 'android' && !hasAndroid) {
  console.error('Native Android project (android/) not found.');
  process.exit(1);
}
if (!hasIos && !hasAndroid) {
  console.log('No native Capacitor projects (ios/ or android/) found yet. Skipping sync.');
  process.exit(0);
}

const require = createRequire(import.meta.url);
const capCliBin = require.resolve('@capacitor/cli/bin/capacitor');
const command = copyOnly ? 'copy' : 'sync';
const capArgs = targetPlatform ? [capCliBin, command, targetPlatform] : [capCliBin, command];
const result = spawnSync(process.execPath, capArgs, {
  cwd: mobileDir,
  stdio: 'inherit',
});

if (result.error) {
  console.error(result.error);
  process.exit(1);
}

if ((result.status ?? 1) === 0 && hasIos && (!targetPlatform || targetPlatform === 'ios')) {
  // Capacitor CLI regenerates ios/App/App/config.xml with a legacy Cordova wildcard
  // <access origin="*" /> stub on every copy/sync; strip it to keep static analysis clean.
  const iosCordovaConfig = resolve(mobileDir, 'ios/App/App/config.xml');
  if (existsSync(iosCordovaConfig)) {
    const raw = readFileSync(iosCordovaConfig, 'utf8');
    const stripped = raw.replace(/\s*<access\s+origin="\*"\s*\/>\s*/g, '\n');
    if (stripped !== raw) {
      writeFileSync(iosCordovaConfig, stripped, 'utf8');
    }
  }
}

process.exit(result.status ?? 1);
