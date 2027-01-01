import path from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ mode }) => {
  const isDebug = mode === 'debug';
  const isE2e = mode === 'e2e';
  const outDir = isDebug ? 'dist-debug' : isE2e ? 'dist-e2e' : 'dist';

  return {
    base: './',
    plugins: [react(), tailwindcss()],
    worker: {
      format: 'es',
    },
    define: {
      'import.meta.env.VITE_ENABLE_EXT_E2E': JSON.stringify(isE2e ? 'true' : 'false'),
    },
    build: {
      outDir,
      emptyOutDir: false,
      minify: isDebug || isE2e ? false : 'esbuild',
      sourcemap: isDebug,
      target: 'chrome116',
      rollupOptions: {
        input: {
          sidepanel: path.resolve(__dirname, 'sidepanel.html'),
        },
      },
    },
  };
});
