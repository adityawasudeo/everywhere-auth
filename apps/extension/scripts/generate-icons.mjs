import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const extRoot = path.resolve(__dirname, '..');
const sourceIcon = path.resolve(extRoot, '../desktop/build/icon.png');
const outDir = path.resolve(extRoot, 'public/icons');
const SIZES = [16, 32, 48, 128];

if (!fs.existsSync(sourceIcon)) {
  throw new Error(`Source icon not found: ${sourceIcon}`);
}

if (process.platform !== 'darwin') {
  console.warn(
    '[generate-icons] macOS `sips` is unavailable on this platform; using committed icons.'
  );
  process.exit(0);
}

fs.mkdirSync(outDir, { recursive: true });

for (const size of SIZES) {
  const dest = path.join(outDir, `icon-${size}.png`);
  execFileSync('sips', ['-z', String(size), String(size), sourceIcon, '--out', dest], {
    stdio: 'pipe',
  });
  console.log(`[generate-icons] Generated ${path.relative(extRoot, dest)} (${size}x${size})`);
}
