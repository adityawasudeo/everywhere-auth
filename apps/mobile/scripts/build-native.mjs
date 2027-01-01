import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const mobileDir = resolve(fileURLToPath(new URL('..', import.meta.url)));
const repoRoot = resolve(mobileDir, '../..');

function printUsage() {
  console.log(`Usage: node scripts/build-native.mjs --platform <android|ios> [options]

Options:
  --platform <android|ios>  Target native platform (required)
  --sync                    Run "cap sync <platform>" instead of "cap copy <platform>"
  --release                 Build a release artifact (Android: .aab; iOS: .xcarchive)
  --apk                     With --platform android --release, build a release .apk instead of .aab
  --skip-web                Skip rebuilding @everywhere-auth/client before copying assets
  --open                    Open Xcode or Android Studio after syncing instead of compiling
  -h, --help                Show this help message
`);
}

function parseArgs(argv) {
  let platform;
  let sync = false;
  let release = false;
  let apk = false;
  let skipWeb = false;
  let open = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else if (arg === '--platform') {
      platform = argv[i + 1];
      i += 1;
    } else if (arg?.startsWith('--platform=')) {
      platform = arg.slice('--platform='.length);
    } else if (arg === '--sync') {
      sync = true;
    } else if (arg === '--release') {
      release = true;
    } else if (arg === '--apk') {
      apk = true;
    } else if (arg === '--skip-web') {
      skipWeb = true;
    } else if (arg === '--open') {
      open = true;
    } else {
      console.error(`Unknown option: ${arg}`);
      printUsage();
      process.exit(1);
    }
  }

  if (platform !== 'android' && platform !== 'ios') {
    console.error('Missing or invalid --platform. Expected "android" or "ios".');
    printUsage();
    process.exit(1);
  }

  if (apk && (platform !== 'android' || !release)) {
    console.error('--apk can only be used with --platform android --release.');
    process.exit(1);
  }

  return { platform, sync, release, apk, skipWeb, open };
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    ...options,
  });
  if (result.error) {
    console.error(`Failed to run ${command}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function getJavaMajorVersion(javaHome) {
  const javaBin = resolve(javaHome, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  if (!existsSync(javaBin)) {
    return null;
  }
  const result = spawnSync(javaBin, ['-version'], { encoding: 'utf8' });
  if (result.error || result.status !== 0) {
    return null;
  }
  const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  const match = output.match(/version "(\d+)(?:\.\d+)?/);
  return match ? Number(match[1]) : null;
}

function resolveJdk21Home() {
  if (process.env.JAVA_HOME && getJavaMajorVersion(process.env.JAVA_HOME) === 21) {
    return process.env.JAVA_HOME;
  }

  if (process.platform === 'darwin') {
    const javaHomeLookup = spawnSync('/usr/libexec/java_home', ['-v', '21'], {
      encoding: 'utf8',
    });
    const candidate = javaHomeLookup.stdout?.trim();
    if (javaHomeLookup.status === 0 && candidate && getJavaMajorVersion(candidate) === 21) {
      return candidate;
    }

    const jvmDir = '/Library/Java/JavaVirtualMachines';
    if (existsSync(jvmDir)) {
      for (const entry of readdirSync(jvmDir)) {
        const home = resolve(jvmDir, entry, 'Contents/Home');
        if (getJavaMajorVersion(home) === 21) {
          return home;
        }
      }
    }
  }

  return null;
}

const opts = parseArgs(process.argv.slice(2));

if (opts.platform === 'ios' && process.platform !== 'darwin') {
  console.error('iOS builds require macOS with Xcode.');
  process.exit(1);
}

// 1. Build web bundle (and workspace deps) unless --skip-web is set
if (!opts.skipWeb) {
  console.log('\n==> Building @everywhere-auth/client...');
  run('pnpm', ['--filter', '@everywhere-auth/client...', 'build'], {
    cwd: repoRoot,
    shell: process.platform === 'win32',
  });
}

// 2. Verify zero __EWA_TEST__ and copy/sync only the target platform
console.log(`\n==> ${opts.sync ? 'Syncing' : 'Copying'} assets for ${opts.platform}...`);
const syncArgs = [resolve(mobileDir, 'scripts/sync.mjs'), '--platform', opts.platform];
if (!opts.sync) {
  syncArgs.push('--copy-only');
}
run(process.execPath, syncArgs, { cwd: mobileDir });

// 3. Optionally open native IDE and exit
if (opts.open) {
  const require = createRequire(import.meta.url);
  const capCliBin = require.resolve('@capacitor/cli/bin/capacitor');
  console.log(`\n==> Opening ${opts.platform} project...`);
  run(process.execPath, [capCliBin, 'open', opts.platform], { cwd: mobileDir });
  process.exit(0);
}

// 4. Compile native app
if (opts.platform === 'android') {
  const jdk21Home = resolveJdk21Home();
  if (!jdk21Home) {
    console.error(
      'JDK 21 not found. Capacitor 7 Gradle builds require JDK 21 (Java 25 fails with class file version 69).\n' +
        'Install Temurin JDK 21 or set JAVA_HOME to a JDK 21 installation.'
    );
    process.exit(1);
  }
  const gradleTask = opts.release
    ? opts.apk
      ? 'assembleRelease'
      : 'bundleRelease'
    : 'assembleDebug';
  const gradlew = process.platform === 'win32' ? 'gradlew.bat' : './gradlew';
  console.log(`\n==> Building Android (${gradleTask}) using JAVA_HOME=${jdk21Home}...`);
  run(gradlew, [gradleTask], {
    cwd: resolve(mobileDir, 'android'),
    env: { ...process.env, JAVA_HOME: jdk21Home },
    shell: process.platform === 'win32',
  });

  const artifact = opts.release
    ? opts.apk
      ? 'apps/mobile/android/app/build/outputs/apk/release/app-release.apk'
      : 'apps/mobile/android/app/build/outputs/bundle/release/app-release.aab'
    : 'apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk';
  console.log(`\nAndroid build complete: ${artifact}`);
} else {
  const iosArgs = opts.release
    ? [
        '-workspace',
        'ios/App/App.xcworkspace',
        '-scheme',
        'App',
        '-configuration',
        'Release',
        '-destination',
        'generic/platform=iOS',
        '-archivePath',
        'ios/build/EverywhereAuth.xcarchive',
        'archive',
      ]
    : [
        '-workspace',
        'ios/App/App.xcworkspace',
        '-scheme',
        'App',
        '-configuration',
        'Debug',
        '-sdk',
        'iphonesimulator',
        '-destination',
        'generic/platform=iOS Simulator',
        'CODE_SIGNING_ALLOWED=NO',
        'build',
      ];
  console.log(`\n==> Building iOS (${opts.release ? 'Release archive' : 'Simulator debug'})...`);
  run('xcodebuild', iosArgs, { cwd: mobileDir });
  if (opts.release) {
    console.log('\niOS archive complete: apps/mobile/ios/build/EverywhereAuth.xcarchive');
  }
}
