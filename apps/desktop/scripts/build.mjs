import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopRoot = path.resolve(__dirname, '..');
const clientDist = path.resolve(desktopRoot, '../client/dist');
const desktopClientDist = path.resolve(desktopRoot, 'client-dist');
const distDir = path.resolve(desktopRoot, 'dist');

async function build() {
  const clientIndex = path.join(clientDist, 'index.html');
  try {
    await fs.access(clientIndex);
  } catch {
    throw new Error(
      `Missing client build at ${clientIndex}. Run "pnpm --filter @everywhere-auth/client build" first.`
    );
  }

  await fs.rm(desktopClientDist, { recursive: true, force: true });
  await fs.cp(clientDist, desktopClientDist, { recursive: true });
  await fs.rm(distDir, { recursive: true, force: true });
  await fs.mkdir(distDir, { recursive: true });

  await Promise.all([
    esbuild.build({
      entryPoints: [path.join(desktopRoot, 'src/main.ts')],
      outfile: path.join(distDir, 'main.mjs'),
      bundle: true,
      platform: 'node',
      target: 'node22',
      format: 'esm',
      external: ['electron'],
      sourcemap: false,
      minify: false,
    }),
    esbuild.build({
      entryPoints: [path.join(desktopRoot, 'src/preload.ts')],
      outfile: path.join(distDir, 'preload.cjs'),
      bundle: true,
      platform: 'node',
      target: 'node22',
      format: 'cjs',
      external: ['electron'],
      sourcemap: false,
      minify: false,
    }),
  ]);
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
