export type ExtensionBuildMode = 'production' | 'debug' | 'e2e';

export interface ExtensionManifest {
  manifest_version: 3;
  name: string;
  short_name: string;
  description: string;
  version: string;
  minimum_chrome_version: string;
  icons: Record<'16' | '32' | '48' | '128', string>;
  action: {
    default_title: string;
    default_icon: Record<'16' | '32' | '48' | '128', string>;
  };
  side_panel: {
    default_path: string;
  };
  background: {
    service_worker: string;
    type: 'module';
  };
  permissions: readonly string[];
  optional_host_permissions: readonly string[];
  content_security_policy: {
    extension_pages: string;
  };
}

export const ALLOWED_EXTENSION_PERMISSIONS = [
  'storage',
  'alarms',
  'sidePanel',
  'activeTab',
  'scripting',
] as const;

export const OPTIONAL_HOST_PERMISSIONS = ['<all_urls>'] as const;

/** Side Panel HTML stays strictly zero-network via meta CSP tag (NFR 1). */
export const SIDEPANEL_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none';";

/**
 * MV3 extension_pages CSP governs the background service worker (which has no HTML meta tag).
 * It permits connect-src only for HTTPS and loopback HTTP so the opt-in, permission-gated,
 * origin-pinned SyncHttp transport can run in background.js while sidepanel.html stays
 * strictly `connect-src 'none'`.
 */
export const EXTENSION_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src https: http://127.0.0.1:* http://localhost:*; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none';";

const ICONS = {
  '16': 'icons/icon-16.png',
  '32': 'icons/icon-32.png',
  '48': 'icons/icon-48.png',
  '128': 'icons/icon-128.png',
} as const;

export function buildManifest(mode: ExtensionBuildMode, version: string): ExtensionManifest {
  return {
    manifest_version: 3,
    name: mode === 'debug' ? 'Everywhere Auth (Dev)' : 'Everywhere Auth',
    short_name: 'Everywhere Auth',
    description:
      'Standalone, offline-first 2FA authenticator with zero telemetry and optional passphrase vault encryption.',
    version,
    minimum_chrome_version: '116',
    icons: ICONS,
    action: {
      default_title: 'Open Everywhere Auth',
      default_icon: ICONS,
    },
    side_panel: {
      default_path: 'sidepanel.html',
    },
    background: {
      service_worker: 'background.js',
      type: 'module',
    },
    permissions: [...ALLOWED_EXTENSION_PERMISSIONS],
    optional_host_permissions: [...OPTIONAL_HOST_PERMISSIONS],
    content_security_policy: {
      extension_pages: EXTENSION_CSP,
    },
  };
}
