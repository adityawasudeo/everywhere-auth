import UIKit
import Capacitor
import Security

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    private static let installSentinelKey = "ewa_install_sentinel_v1"

    var window: UIWindow?
    private var privacyBlurView: UIVisualEffectView?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        disableTransitiveTelemetry()
        purgeKeychainOnFreshInstall(for: application)
        excludeAppDataFromBackup()
        return true
    }

    func applicationProtectedDataDidBecomeAvailable(_ application: UIApplication) {
        purgeKeychainOnFreshInstall(for: application)
        excludeAppDataFromBackup()
    }

    private func disableTransitiveTelemetry() {
        // MLKitBarcodeScanning transitively links GoogleDataTransport (GDTCCTUploader), which
        // registers background telemetry uploaders in +load. Remove all registered uploaders
        // at launch to enforce NFR 1 (zero telemetry / zero unprompted network requests) on iOS.
        guard let registrarClass = NSClassFromString("GDTCORRegistrar") as? NSObject.Type else {
            return
        }
        let sharedSel = NSSelectorFromString("sharedInstance")
        guard registrarClass.responds(to: sharedSel),
              let registrar = registrarClass.perform(sharedSel)?.takeUnretainedValue() as? NSObject
        else {
            return
        }
        let uploadersSel = NSSelectorFromString("targetToUploader")
        guard registrar.responds(to: uploadersSel),
              let uploaders = registrar.perform(uploadersSel)?.takeUnretainedValue() as? NSMutableDictionary
        else {
            return
        }
        uploaders.removeAllObjects()
    }

    private func purgeKeychainOnFreshInstall(for application: UIApplication) {
        // Guard against iOS 15+ background prewarming while the device is locked before first
        // unlock, where UserDefaults may be unreadable and could falsely look like a fresh install.
        guard application.isProtectedDataAvailable else { return }
        let defaults = UserDefaults.standard
        guard !defaults.bool(forKey: Self.installSentinelKey) else { return }

        // Fresh install or reinstall after app deletion: purge any leftover Keychain items
        // so secrets from a previous installation can never survive uninstall (NFR 2).
        let secClasses: [CFString] = [
            kSecClassGenericPassword,
            kSecClassInternetPassword,
            kSecClassCertificate,
            kSecClassKey,
            kSecClassIdentity,
        ]
        for secClass in secClasses {
            let query: [String: Any] = [
                kSecClass as String: secClass,
                kSecAttrSynchronizable as String: kSecAttrSynchronizableAny,
            ]
            SecItemDelete(query as CFDictionary)
        }
        defaults.set(true, forKey: Self.installSentinelKey)
    }

    private func excludeAppDataFromBackup() {
        let fm = FileManager.default
        var urls: [URL] = []
        if let docs = fm.urls(for: .documentDirectory, in: .userDomainMask).first {
            urls.append(docs)
        }
        if let appSupport = fm.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
            urls.append(appSupport)
        }
        if let library = fm.urls(for: .libraryDirectory, in: .userDomainMask).first {
            let noCloud = library.appendingPathComponent("NoCloud", isDirectory: true)
            try? fm.createDirectory(at: noCloud, withIntermediateDirectories: true)
            urls.append(noCloud)

            let webKitDir = library.appendingPathComponent("WebKit", isDirectory: true)
            if fm.fileExists(atPath: webKitDir.path) {
                urls.append(webKitDir)
            }
        }
        for var url in urls {
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? url.setResourceValues(values)
        }
    }

    private func showPrivacyOverlay() {
        guard privacyBlurView == nil, let window = self.window else { return }
        // Layer an opaque systemBackground backdrop beneath UIVisualEffectView so high-contrast
        // OTP digits cannot bleed through App Switcher snapshots.
        let blurView = UIVisualEffectView(effect: UIBlurEffect(style: .systemThickMaterial))
        blurView.frame = window.bounds
        blurView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        blurView.backgroundColor = .systemBackground
        blurView.layer.zPosition = CGFloat.greatestFiniteMagnitude
        window.addSubview(blurView)
        window.bringSubviewToFront(blurView)
        privacyBlurView = blurView
    }

    func applicationWillResignActive(_ application: UIApplication) {
        showPrivacyOverlay()
    }

    func applicationDidEnterBackground(_ application: UIApplication) {
        showPrivacyOverlay()
    }

    func applicationWillEnterForeground(_ application: UIApplication) {
        // Called as part of the transition from the background to the active state.
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        privacyBlurView?.removeFromSuperview()
        privacyBlurView = nil
    }

    func applicationWillTerminate(_ application: UIApplication) {
        // Called when the application is about to terminate.
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        // Standalone mode registers no external URL schemes; reject unexpected deep links.
        return false
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        // Standalone mode registers no Universal Links; reject unexpected external activities.
        return false
    }

}
