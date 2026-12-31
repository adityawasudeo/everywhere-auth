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
];

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      'playwright-report/**',
      'test-results/**',
      '.turbo/**',
      '.pnpm-store/**',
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
    files: ['packages/ui/**/*.{ts,tsx}', 'apps/client/**/*.{ts,tsx}'],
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
      'no-restricted-globals': ['error', 'window', 'document', 'localStorage', 'sessionStorage'],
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
  eslintConfigPrettier
);
