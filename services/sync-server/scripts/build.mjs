import { build } from 'esbuild';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = resolve(root, 'dist/server.mjs');
mkdirSync(resolve(root, 'dist'), { recursive: true });

await build({
  entryPoints: [resolve(root, 'src/server.ts')],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  outfile,
  // Bundle pure-JS deps (hono, @hono/node-server, zod, @everywhere-auth/core/sync-server)
  // into a self-contained ESM artifact with zero runtime node_modules dependencies.
  external: ['node:*'],
  sourcemap: false,
  minify: false,
});

const built = readFileSync(outfile, 'utf8');
if (built.includes('hash-wasm') || built.includes('argon2id')) {
  throw new Error('Build gate failed: dist/server.mjs must not reference hash-wasm or argon2id');
}

console.log('Built services/sync-server/dist/server.mjs');
