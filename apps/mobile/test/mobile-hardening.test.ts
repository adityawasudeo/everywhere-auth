import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import config from '../capacitor.config.js';

const mobileDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const repoRoot = resolve(mobileDir, '../..');

function readText(relativePath: string): string {
  return readFileSync(resolve(mobileDir, relativePath), 'utf8');
}

describe('mobile-hardening', () => {
  it('enforces hardened Capacitor configuration', () => {
    expect(config.appId).toBe('com.everywhereauth.mobile');
    expect(config.appName).toBe('Everywhere Auth');
    expect(config.webDir).toBe('../client/dist');
    expect(config.server?.allowNavigation).toEqual([]);
    expect(config.ios?.allowsLinkPreview).toBe(false);
    expect(config.ios?.webContentsDebuggingEnabled).toBe(false);
    expect(config.android?.allowMixedContent).toBe(false);
    expect(config.android?.webContentsDebuggingEnabled).toBe(false);
  });

  it('maintains exact Capacitor 7 plugin parity between apps/client and apps/mobile', () => {
    const clientPkg = JSON.parse(
      readFileSync(resolve(repoRoot, 'apps/client/package.json'), 'utf8')
    ) as { dependencies: Record<string, string> };
    const mobilePkg = JSON.parse(readText('package.json')) as {
      dependencies: Record<string, string>;
    };

    const isCapacitorRuntimePlugin = (name: string) =>
      name.startsWith('@capacitor/') ||
      name.startsWith('@capacitor-mlkit/') ||
      name.startsWith('@aparajita/capacitor-') ||
      name.startsWith('@capawesome/capacitor-');

    const clientPlugins = Object.entries(clientPkg.dependencies).filter(([name]) =>
      isCapacitorRuntimePlugin(name)
    );
    expect(clientPlugins.length).toBeGreaterThanOrEqual(8);

    for (const [name, version] of clientPlugins) {
      expect(mobilePkg.dependencies[name], `Missing ${name} in apps/mobile/package.json`).toBe(
        version
      );
    }
  });

  it('enforces Android NFR 1/2 manifest, backup, WebView, and SensitiveClipboard hardening', () => {
    const manifest = readText('android/app/src/main/AndroidManifest.xml');
    expect(manifest).toContain(
      '<uses-permission android:name="android.permission.INTERNET" tools:node="remove" />'
    );
    expect(manifest).toContain(
      '<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" tools:node="remove" />'
    );
    expect(manifest).toContain(
      'com.google.android.datatransport.runtime.backends.TransportBackendDiscovery'
    );
    expect(manifest).toContain('android.permission.CAMERA');
    expect(manifest).toContain('android.permission.USE_BIOMETRIC');
    expect(manifest).toContain('android:allowBackup="false"');
    expect(manifest).toContain('android:fullBackupContent="false"');
    expect(manifest).toContain('android:usesCleartextTraffic="false"');
    expect(manifest).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');
    expect(manifest).toContain('com.google.mlkit.vision.DEPENDENCIES');
    expect(manifest).toContain('android:value="barcode_ui"');

    const rules = readText('android/app/src/main/res/xml/data_extraction_rules.xml');
    for (const section of ['<cloud-backup>', '<device-transfer>']) {
      expect(rules).toContain(section);
    }
    for (const domain of ['root', 'file', 'database', 'sharedpref', 'external']) {
      const matches = rules.match(new RegExp(`<exclude domain="${domain}" path="\\." />`, 'g'));
      expect(matches?.length, `Expected ${domain} excluded in both sections`).toBe(2);
    }

    const filePaths = readText('android/app/src/main/res/xml/file_paths.xml');
    expect(filePaths).toContain('<cache-path name="ewa_exports" path="ewa-exports/" />');
    expect(filePaths).not.toContain('<external-path');

    const mainActivity = readText(
      'android/app/src/main/java/com/everywhereauth/mobile/MainActivity.java'
    );
    expect(mainActivity).toContain('registerPlugin(SensitiveClipboardPlugin.class)');
    expect(mainActivity).toContain('WindowManager.LayoutParams.FLAG_SECURE');
    expect(mainActivity).toContain('WebView.setWebContentsDebuggingEnabled(false)');
    expect(mainActivity.indexOf('FLAG_SECURE')).toBeLessThan(
      mainActivity.indexOf('super.onCreate')
    );
    expect(mainActivity).toContain('settings.setAllowFileAccess(false)');
    expect(mainActivity).toContain('settings.setAllowContentAccess(false)');
    expect(mainActivity).toContain('settings.setAllowFileAccessFromFileURLs(false)');
    expect(mainActivity).toContain('settings.setAllowUniversalAccessFromFileURLs(false)');
    expect(mainActivity).toContain(
      'settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW)'
    );
    expect(mainActivity).toContain('settings.setJavaScriptCanOpenWindowsAutomatically(false)');
    expect(mainActivity).toContain('settings.setSupportMultipleWindows(false)');
    expect(mainActivity).toContain('settings.setDatabaseEnabled(false)');
    expect(mainActivity).toContain('settings.setCacheMode(WebSettings.LOAD_NO_CACHE)');

    const rootGradle = readText('android/build.gradle');
    expect(rootGradle).not.toContain('com.google.gms:google-services');
    const appGradle = readText('android/app/build.gradle');
    expect(appGradle).not.toContain('com.google.gms.google-services');

    const sensitiveClipboard = readText(
      'android/app/src/main/java/com/everywhereauth/mobile/SensitiveClipboardPlugin.java'
    );
    expect(sensitiveClipboard).toContain('ClipDescription.EXTRA_IS_SENSITIVE');
    expect(sensitiveClipboard).toContain('clearSensitiveIfMatching');
    expect(sensitiveClipboard).toContain('clearPrimaryClip()');
    expect(sensitiveClipboard).toContain('MessageDigest.isEqual');
  });

  it('enforces iOS Info.plist, Keychain purge sentinel, backup exclusion, privacy blur, and plugin linking', () => {
    const infoPlist = readText('ios/App/App/Info.plist');
    expect(infoPlist).toContain('NSCameraUsageDescription');
    expect(infoPlist).toContain('NSFaceIDUsageDescription');
    expect(infoPlist).toMatch(/<key>NSAllowsArbitraryLoads<\/key>\s*<false\/>/);
    expect(infoPlist).toMatch(/<key>NSAllowsLocalNetworking<\/key>\s*<false\/>/);
    expect(infoPlist).toMatch(/<key>ITSAppUsesNonExemptEncryption<\/key>\s*<false\/>/);

    const appDelegate = readText('ios/App/App/AppDelegate.swift');
    expect(appDelegate).toContain('disableTransitiveTelemetry()');
    expect(appDelegate).toContain('GDTCORRegistrar');
    expect(appDelegate).toContain('ewa_install_sentinel_v1');
    expect(appDelegate).toContain('isProtectedDataAvailable');
    expect(appDelegate).toContain('applicationProtectedDataDidBecomeAvailable');
    expect(appDelegate).toContain('SecItemDelete');
    expect(appDelegate).toContain('kSecAttrSynchronizableAny');
    expect(appDelegate).toContain('isExcludedFromBackup = true');
    expect(appDelegate).toContain('UIVisualEffectView');
    expect(appDelegate).toContain('applicationWillResignActive');
    expect(appDelegate).toContain('applicationDidEnterBackground');
    expect(appDelegate).toContain('applicationDidBecomeActive');
    expect(appDelegate).not.toContain('ApplicationDelegateProxy.shared.application');

    const sensitiveClipboard = readText('ios/App/App/SensitiveClipboardPlugin.swift');
    expect(sensitiveClipboard).toContain('.localOnly: true');
    expect(sensitiveClipboard).toContain('.expirationDate');

    const viewController = readText('ios/App/App/ViewController.swift');
    expect(viewController).toContain('SensitiveClipboardPlugin()');
    expect(viewController).toContain('allowsBackForwardNavigationGestures = false');
    expect(viewController).toContain('allowsLinkPreview = false');
    expect(viewController).toContain('isInspectable = false');

    const cordovaConfigPath = resolve(mobileDir, 'ios/App/App/config.xml');
    if (existsSync(cordovaConfigPath)) {
      const cordovaConfig = readFileSync(cordovaConfigPath, 'utf8');
      expect(cordovaConfig).not.toContain('origin="*"');
    }

    const storyboard = readText('ios/App/App/Base.lproj/Main.storyboard');
    expect(storyboard).toContain('customClass="ViewController"');

    const pbxproj = readText('ios/App/App.xcodeproj/project.pbxproj');
    expect(pbxproj).toContain('SensitiveClipboardPlugin.swift');
    expect(pbxproj).toContain('ViewController.swift');

    const iconPath = resolve(
      mobileDir,
      'ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png'
    );
    expect(existsSync(iconPath)).toBe(true);
    expect(statSync(iconPath).size).toBeGreaterThan(0);
  });

  it('includes valid Maestro E2E flows for mobile journeys', () => {
    const flows = [
      '01-add-and-view.yaml',
      '02-export-import-conflicts.yaml',
      '03-delete-and-applock.yaml',
    ];
    for (const flow of flows) {
      const fullPath = resolve(repoRoot, 'e2e/mobile', flow);
      expect(existsSync(fullPath), `Missing ${flow}`).toBe(true);
      const content = readFileSync(fullPath, 'utf8');
      expect(content).toContain('appId: com.everywhereauth.mobile');
      const parts = content.split('---');
      expect(parts.length).toBeGreaterThanOrEqual(2);
      expect(parts[1]!.trim().length).toBeGreaterThan(0);
    }
  });
});
