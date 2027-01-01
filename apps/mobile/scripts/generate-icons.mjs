import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const mobileDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const sourceIcon = resolve(mobileDir, '../desktop/build/icon.png');

if (process.platform !== 'darwin') {
  console.error(
    'Icon generation requires macOS (/usr/bin/sips). Generated icons are committed to the repo.'
  );
  process.exit(1);
}

if (!existsSync(sourceIcon)) {
  console.error(`Missing source icon: ${sourceIcon}`);
  process.exit(1);
}

function resizeIcon(outputPath, size) {
  mkdirSync(dirname(outputPath), { recursive: true });
  const result = spawnSync(
    '/usr/bin/sips',
    ['-z', String(size), String(size), sourceIcon, '--out', outputPath],
    { stdio: 'pipe', encoding: 'utf8' }
  );
  if (result.error) {
    console.error(`sips error for ${outputPath}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    console.error(`sips failed for ${outputPath}: ${result.stderr || result.stdout}`);
    process.exit(result.status ?? 1);
  }
}

const iosIconPath = resolve(
  mobileDir,
  'ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png'
);
if (existsSync(resolve(mobileDir, 'ios'))) {
  resizeIcon(iosIconPath, 1024);
  console.log(`Generated ${iosIconPath} (1024x1024)`);
}

const androidResDir = resolve(mobileDir, 'android/app/src/main/res');
if (existsSync(androidResDir)) {
  const densities = [
    { name: 'mipmap-mdpi', launcher: 48, foreground: 108 },
    { name: 'mipmap-hdpi', launcher: 72, foreground: 162 },
    { name: 'mipmap-xhdpi', launcher: 96, foreground: 216 },
    { name: 'mipmap-xxhdpi', launcher: 144, foreground: 324 },
    { name: 'mipmap-xxxhdpi', launcher: 192, foreground: 432 },
  ];

  for (const density of densities) {
    const dir = resolve(androidResDir, density.name);
    resizeIcon(resolve(dir, 'ic_launcher.png'), density.launcher);
    resizeIcon(resolve(dir, 'ic_launcher_round.png'), density.launcher);
    resizeIcon(resolve(dir, 'ic_launcher_foreground.png'), density.foreground);
  }

  const valuesDir = resolve(androidResDir, 'values');
  mkdirSync(valuesDir, { recursive: true });
  writeFileSync(
    resolve(valuesDir, 'ic_launcher_background.xml'),
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#2563EB</color>\n</resources>\n`,
    'utf8'
  );
  console.log('Generated Android launcher icons and ic_launcher_background.xml');
}
