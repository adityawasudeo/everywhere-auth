import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    server: {
      deps: {
        inline: [
          '@aparajita/capacitor-biometric-auth',
          '@aparajita/capacitor-secure-storage',
          '@capacitor-mlkit/barcode-scanning',
          '@capacitor/core',
          '@capacitor/filesystem',
          '@capacitor/share',
          '@capacitor/clipboard',
          '@capawesome/capacitor-file-picker',
        ],
      },
    },
  },
});
