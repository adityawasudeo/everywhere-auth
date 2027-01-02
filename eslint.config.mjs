import js from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const CORE_FORBIDDEN_IMPORTS = [
  { name: 'electron', message: 'packages/core must not import electron.' },
  { name: 'react', message: 'packages/core must not import react.' },
  { name: 'react-dom', message: 'packages/core must not import react-dom.' },
  { name: 'fs', message: 'packages/core must not import Node fs.' },
  { name: 'fs/promises', message: 'packages/core must not import Node fs.' },
  { name: 'node:fs', message: 'packages/core must not import Node fs.' },
  { name: 'node:fs/promises', message: 'packages/core must not import Node fs.' },
  { name: 'path', message: 'packages/core must not import Node path.' },
  { name: 'node:path', message: 'packages/core must not import Node path.' },
  { name: 'child_process', message: 'packages/core must not import Node child_process.' },
  { name: 'node:child_process', message: 'packages/core must not import Node child_process.' },
  { name: 'crypto', message: 'packages/core must use Web Crypto API, not Node crypto.' },
  { name: 'buffer', message: 'packages/core must not import Node buffer.' },
  { name: 'os', message: 'packages/core must not import Node os.' },
  { name: 'http', message: 'packages/core must not import Node http.' },
  { name: 'https', message: 'packages/core must not import Node https.' },
  { name: 'net', message: 'packages/core must not import Node net.' },
  { name: 'tls', message: 'packages/core must not import Node tls.' },
  { name: 'url', message: 'packages/core must use standard URL, not Node url.' },
  { name: 'util', message: 'packages/core must not import Node util.' },
  { name: 'stream', message: 'packages/core must not import Node stream.' },
  { name: '@everywhere-auth/ui', message: 'packages/core must not import @everywhere-auth/ui.' },
];

const CORE_FORBIDDEN_PATTERNS = [
  { group: ['@capacitor/*'], message: 'packages/core must not import @capacitor/*.' },
  { group: ['electron/*'], message: 'packages/core must not import electron.' },
  {
    group: ['@everywhere-auth/desktop', '@everywhere-auth/desktop/*'],
    message: 'packages/core must not import @everywhere-auth/desktop.',
  },
  {
    group: ['@everywhere-auth/extension', '@everywhere-auth/extension/*'],
    message: 'packages/core must not import @everywhere-auth/extension.',
  },
  {
    group: [
      '@everywhere-auth/sync-server',
      '@everywhere-auth/sync-server/*',
      '*services/sync-server*',
    ],
    message: 'packages/core must not import services/sync-server.',
  },
  { group: ['react/*'], message: 'packages/core must not import react.' },
  { group: ['react-dom/*'], message: 'packages/core must not import react-dom.' },
  { group: ['node:*'], message: 'packages/core must not import Node built-ins.' },
];

const PLATFORM_FORBIDDEN_IMPORTS = [
  { name: 'electron', message: 'packages/platform must not import electron.' },
  { name: 'react', message: 'packages/platform must not import react.' },
  { name: 'react-dom', message: 'packages/platform must not import react-dom.' },
  { name: 'fs', message: 'packages/platform must not import Node fs.' },
  { name: 'fs/promises', message: 'packages/platform must not import Node fs.' },
  { name: 'node:fs', message: 'packages/platform must not import Node fs.' },
  { name: 'node:fs/promises', message: 'packages/platform must not import Node fs.' },
  { name: 'child_process', message: 'packages/platform must not import Node child_process.' },
  { name: 'node:child_process', message: 'packages/platform must not import Node child_process.' },
  {
    name: '@everywhere-auth/ui',
    message: 'packages/platform must not import @everywhere-auth/ui.',
  },
];

const PLATFORM_FORBIDDEN_PATTERNS = [
  { group: ['@capacitor/*'], message: 'packages/platform must not import @capacitor/*.' },
  { group: ['electron/*'], message: 'packages/platform must not import electron.' },
  { group: ['node:*'], message: 'packages/platform must not import Node built-ins.' },
  {
    group: ['@everywhere-auth/desktop', '@everywhere-auth/desktop/*'],
    message: 'packages/platform must not import @everywhere-auth/desktop.',
  },
  {
    group: ['@everywhere-auth/extension', '@everywhere-auth/extension/*'],
    message: 'packages/platform must not import @everywhere-auth/extension.',
  },
  {
    group: [
      '@everywhere-auth/sync-server',
      '@everywhere-auth/sync-server/*',
      '*services/sync-server*',
    ],
    message: 'packages/platform must not import services/sync-server.',
  },
  { group: ['react/*'], message: 'packages/platform must not import react.' },
  { group: ['react-dom/*'], message: 'packages/platform must not import react-dom.' },
];

const UI_FORBIDDEN_IMPORTS = [
  { name: 'electron', message: 'packages/ui must not import electron.' },
  { name: 'fs', message: 'packages/ui must not import Node fs.' },
  { name: 'fs/promises', message: 'packages/ui must not import Node fs.' },
  { name: 'node:fs', message: 'packages/ui must not import Node fs.' },
  { name: 'node:fs/promises', message: 'packages/ui must not import Node fs.' },
  { name: 'child_process', message: 'packages/ui must not import Node child_process.' },
  { name: 'node:child_process', message: 'packages/ui must not import Node child_process.' },
];

const UI_FORBIDDEN_PATTERNS = [
  { group: ['@capacitor/*'], message: 'packages/ui must not import @capacitor/*.' },
  { group: ['node:*'], message: 'packages/ui must not import Node built-ins.' },
  { group: ['electron/*'], message: 'packages/ui must not import electron.' },
  {
    group: ['@everywhere-auth/desktop', '@everywhere-auth/desktop/*'],
    message: 'packages/ui must not import @everywhere-auth/desktop.',
  },
  {
    group: ['@everywhere-auth/extension', '@everywhere-auth/extension/*'],
    message: 'packages/ui must not import @everywhere-auth/extension.',
  },
  {
    group: [
      '@everywhere-auth/sync-server',
      '@everywhere-auth/sync-server/*',
      '*services/sync-server*',
    ],
    message: 'packages/ui must not import services/sync-server.',
  },
];

const CLIENT_FORBIDDEN_IMPORTS = [
  {
    name: 'electron',
    message: 'apps/client must not import electron; use window.everywhereAuth bridge.',
  },
  { name: 'fs', message: 'apps/client must not import Node fs.' },
  { name: 'fs/promises', message: 'apps/client must not import Node fs.' },
  { name: 'child_process', message: 'apps/client must not import Node child_process.' },
];

const CLIENT_FORBIDDEN_PATTERNS = [
  { group: ['electron/*'], message: 'apps/client must not import electron.' },
  { group: ['node:*'], message: 'apps/client must not import Node built-ins.' },
  {
    group: ['@everywhere-auth/desktop', '@everywhere-auth/desktop/*'],
    message: 'apps/client must not import @everywhere-auth/desktop.',
  },
  {
    group: ['@everywhere-auth/extension', '@everywhere-auth/extension/*'],
    message: 'apps/client must not import @everywhere-auth/extension.',
  },
  {
    group: [
      '@everywhere-auth/sync-server',
      '@everywhere-auth/sync-server/*',
      '*services/sync-server*',
    ],
    message: 'apps/client must not import services/sync-server.',
  },
];

const EXTENSION_FORBIDDEN_IMPORTS = [
  { name: 'electron', message: 'apps/extension must not import electron.' },
  { name: 'fs', message: 'apps/extension must not import Node fs.' },
  { name: 'fs/promises', message: 'apps/extension must not import Node fs.' },
  { name: 'child_process', message: 'apps/extension must not import Node child_process.' },
];

const EXTENSION_FORBIDDEN_PATTERNS = [
  { group: ['electron/*'], message: 'apps/extension must not import electron.' },
  { group: ['@capacitor/*'], message: 'apps/extension must not import @capacitor/*.' },
  { group: ['node:*'], message: 'apps/extension must not import Node built-ins.' },
  {
    group: ['@everywhere-auth/desktop', '@everywhere-auth/desktop/*'],
    message: 'apps/extension must not import @everywhere-auth/desktop.',
  },
  {
    group: ['@everywhere-auth/mobile', '@everywhere-auth/mobile/*'],
    message: 'apps/extension must not import @everywhere-auth/mobile.',
  },
  {
    group: ['@everywhere-auth/client', '@everywhere-auth/client/*'],
    message: 'apps/extension must not import @everywhere-auth/client.',
  },
  {
    group: [
      '@everywhere-auth/sync-server',
      '@everywhere-auth/sync-server/*',
      '*services/sync-server*',
    ],
    message: 'apps/extension must not import services/sync-server.',
  },
];

const SHELL_SYNC_SERVER_FORBIDDEN_PATTERNS = [
  {
    group: [
      '@everywhere-auth/sync-server',
      '@everywhere-auth/sync-server/*',
      '*services/sync-server*',
    ],
    message: 'App shells must not import services/sync-server.',
  },
];

const SYNC_SERVER_FORBIDDEN_IMPORTS = [
  { name: 'react', message: 'services/sync-server must not import react.' },
  { name: 'react-dom', message: 'services/sync-server must not import react-dom.' },
  { name: 'electron', message: 'services/sync-server must not import electron.' },
  {
    name: '@everywhere-auth/ui',
    message: 'services/sync-server must not import @everywhere-auth/ui.',
  },
];

const SYNC_SERVER_FORBIDDEN_PATTERNS = [
  { group: ['react/*'], message: 'services/sync-server must not import react.' },
  { group: ['react-dom/*'], message: 'services/sync-server must not import react-dom.' },
  { group: ['electron/*'], message: 'services/sync-server must not import electron.' },
  { group: ['@capacitor/*'], message: 'services/sync-server must not import @capacitor/*.' },
  {
    group: [
      '@everywhere-auth/desktop',
      '@everywhere-auth/desktop/*',
      '@everywhere-auth/mobile',
      '@everywhere-auth/mobile/*',
      '@everywhere-auth/extension',
      '@everywhere-auth/extension/*',
      '@everywhere-auth/client',
      '@everywhere-auth/client/*',
    ],
    message: 'services/sync-server must not import app shells.',
  },
];

const BROWSER_RESTRICTED_PROPERTIES = [
  {
    object: 'window',
    property: 'localStorage',
    message: 'Use PlatformAdapter.secureStorage instead of localStorage.',
  },
  {
    object: 'globalThis',
    property: 'localStorage',
    message: 'Use PlatformAdapter.secureStorage instead of localStorage.',
  },
  {
    object: 'self',
    property: 'localStorage',
    message: 'Use PlatformAdapter.secureStorage instead of localStorage.',
  },
  {
    object: 'window',
    property: 'sessionStorage',
    message: 'Use PlatformAdapter.secureStorage instead of sessionStorage.',
  },
  {
    object: 'globalThis',
    property: 'sessionStorage',
    message: 'Use PlatformAdapter.secureStorage instead of sessionStorage.',
  },
  {
    object: 'self',
    property: 'sessionStorage',
    message: 'Use PlatformAdapter.secureStorage instead of sessionStorage.',
  },
  {
    object: 'window',
    property: 'fetch',
    message: 'Offline-first standalone mode forbids network requests.',
  },
  {
    object: 'globalThis',
    property: 'fetch',
    message: 'Offline-first standalone mode forbids network requests.',
  },
  {
    object: 'self',
    property: 'fetch',
    message: 'Offline-first standalone mode forbids network requests.',
  },
  {
    object: 'navigator',
    property: 'sendBeacon',
    message: 'Offline-first standalone mode forbids network beacons.',
  },
];

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/dist-debug/**',
      '**/dist-e2e/**',
      '**/client-dist/**',
      '**/release/**',
      '**/coverage/**',
      '**/node_modules/**',
      'playwright-report/**',
      'test-results/**',
      '.turbo/**',
      '.pnpm-store/**',
      'apps/mobile/ios/**',
      'apps/mobile/android/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mts,mjs}'],
    languageOptions: {
      globals: {
        ...globals.es2022,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: [
      'packages/ui/**/*.{ts,tsx}',
      'apps/client/**/*.{ts,tsx}',
      'apps/extension/**/*.{ts,tsx}',
    ],
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
    },
  },
  {
    files: ['packages/core/**/*.{ts,tsx,mts,mjs,js}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: CORE_FORBIDDEN_IMPORTS,
          patterns: CORE_FORBIDDEN_PATTERNS,
        },
      ],
      'no-restricted-globals': [
        'error',
        'window',
        'document',
        'localStorage',
        'sessionStorage',
        'navigator',
        'Buffer',
        'process',
        'btoa',
        'atob',
        'fetch',
        'XMLHttpRequest',
        'WebSocket',
        'EventSource',
        'chrome',
      ],
    },
  },
  {
    files: ['packages/platform/**/*.{ts,tsx,mts,mjs,js}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: PLATFORM_FORBIDDEN_IMPORTS,
          patterns: PLATFORM_FORBIDDEN_PATTERNS,
        },
      ],
      'no-restricted-globals': [
        'error',
        'window',
        'document',
        'localStorage',
        'sessionStorage',
        'fetch',
        'XMLHttpRequest',
        'WebSocket',
        'EventSource',
        'chrome',
      ],
    },
  },
  {
    files: ['packages/ui/**/*.{ts,tsx,mts,mjs,js}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: UI_FORBIDDEN_IMPORTS,
          patterns: UI_FORBIDDEN_PATTERNS,
        },
      ],
    },
  },
  {
    files: ['apps/client/src/**/*.{ts,tsx,mts,mjs,js}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: CLIENT_FORBIDDEN_IMPORTS,
          patterns: CLIENT_FORBIDDEN_PATTERNS,
        },
      ],
    },
  },
  {
    files: ['apps/extension/src/**/*.{ts,tsx,mts,mjs,js}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: EXTENSION_FORBIDDEN_IMPORTS,
          patterns: EXTENSION_FORBIDDEN_PATTERNS,
        },
      ],
      'no-restricted-properties': [
        'error',
        ...BROWSER_RESTRICTED_PROPERTIES,
        {
          object: 'storage',
          property: 'sync',
          message: 'Standalone extension must NEVER use chrome.storage.sync (use local/session).',
        },
      ],
    },
  },
  {
    files: ['packages/ui/src/**/*.{ts,tsx,mts,mjs,js}'],
    rules: {
      'no-restricted-globals': [
        'error',
        'localStorage',
        'sessionStorage',
        'fetch',
        'XMLHttpRequest',
        'WebSocket',
        'EventSource',
        'chrome',
      ],
      'no-restricted-properties': ['error', ...BROWSER_RESTRICTED_PROPERTIES],
    },
  },
  {
    files: [
      'apps/client/src/**/*.{ts,tsx,mts,mjs,js}',
      'apps/extension/src/**/*.{ts,tsx,mts,mjs,js}',
    ],
    ignores: ['apps/extension/src/sync-http.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        'localStorage',
        'sessionStorage',
        'fetch',
        'XMLHttpRequest',
        'WebSocket',
        'EventSource',
      ],
    },
  },
  {
    files: ['apps/extension/src/sync-http.ts'],
    rules: {
      'no-restricted-globals': [
        'error',
        'localStorage',
        'sessionStorage',
        'XMLHttpRequest',
        'WebSocket',
        'EventSource',
      ],
    },
  },
  {
    files: ['apps/client/src/**/*.{ts,tsx,mts,mjs,js}'],
    rules: {
      'no-restricted-properties': ['error', ...BROWSER_RESTRICTED_PROPERTIES],
    },
  },
  {
    files: ['apps/extension/scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        ...globals.es2022,
        ...globals.node,
      },
    },
  },
  {
    files: ['apps/desktop/**/*.{ts,mts,mjs,js}'],
    languageOptions: {
      globals: {
        ...globals.es2022,
        ...globals.node,
      },
    },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: SHELL_SYNC_SERVER_FORBIDDEN_PATTERNS,
        },
      ],
    },
  },
  {
    files: ['apps/mobile/**/*.{ts,mts,mjs,js}'],
    languageOptions: {
      globals: {
        ...globals.es2022,
        ...globals.node,
      },
    },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: SHELL_SYNC_SERVER_FORBIDDEN_PATTERNS,
        },
      ],
    },
  },
  {
    files: ['services/sync-server/**/*.{ts,mts,mjs,js}'],
    languageOptions: {
      globals: {
        ...globals.es2022,
        ...globals.node,
      },
    },
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: SYNC_SERVER_FORBIDDEN_IMPORTS,
          patterns: SYNC_SERVER_FORBIDDEN_PATTERNS,
        },
      ],
    },
  },
  eslintConfigPrettier
);
