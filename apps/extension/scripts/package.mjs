import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(extRoot, 'package.json'), 'utf8'));

const args = process.argv.slice(2);
const modeIdx = args.indexOf('--mode');
const mode = modeIdx !== -1 && args[modeIdx + 1] ? args[modeIdx + 1] : 'production';

if (mode !== 'production' && mode !== 'debug') {
  throw new Error(`Invalid package mode: ${mode}. Expected production or debug.`);
}

execFileSync(process.execPath, [path.join(__dirname, 'build.mjs'), '--mode', mode], {
  cwd: extRoot,
  stdio: 'inherit',
});

const outDirName = mode === 'debug' ? 'dist-debug' : 'dist';
const outDir = path.join(extRoot, outDirName);
const releaseDir = path.join(extRoot, 'release');
fs.mkdirSync(releaseDir, { recursive: true });

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing to package symlink: ${full}`);
    }
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

const files = walkFiles(outDir)
  .map((fullPath) => {
    const zipPath = path.relative(outDir, fullPath).split(path.sep).join('/');
    if (!zipPath || zipPath.startsWith('..') || path.isAbsolute(zipPath)) {
      throw new Error(`Invalid ZIP entry path: ${zipPath}`);
    }
    return { fullPath, zipPath };
  })
  .sort((a, b) => (a.zipPath < b.zipPath ? -1 : a.zipPath > b.zipPath ? 1 : 0));

// Use local calendar components so fflate's DOS timestamp is identical across all developer & CI timezones.
const FIXED_MTIME = new Date(2026, 0, 1, 0, 0, 0);
const entries = {};
for (const file of files) {
  entries[file.zipPath] = [new Uint8Array(fs.readFileSync(file.fullPath)), { mtime: FIXED_MTIME }];
}

const zipBytes = zipSync(entries, { level: 9 });
const zipFilename =
  mode === 'debug'
    ? `everywhere-auth-extension-v${pkg.version}-debug.zip`
    : `everywhere-auth-extension-v${pkg.version}.zip`;
const zipPath = path.join(releaseDir, zipFilename);
fs.writeFileSync(zipPath, zipBytes);

const sha256 = crypto.createHash('sha256').update(zipBytes).digest('hex');
const shaPath = `${zipPath}.sha256`;
fs.writeFileSync(shaPath, `${sha256}  ${zipFilename}\n`, 'utf8');

console.log(
  `[extension:package] Created ${path.relative(extRoot, zipPath)} (${files.length} files, ${zipBytes.byteLength} bytes)`
);
console.log(`[extension:package] SHA-256: ${sha256}`);
