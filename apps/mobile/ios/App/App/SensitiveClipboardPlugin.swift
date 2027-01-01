import Capacitor
import UIKit
import UniformTypeIdentifiers

@objc(SensitiveClipboardPlugin)
public class SensitiveClipboardPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SensitiveClipboardPlugin"
    public let jsName = "SensitiveClipboard"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "copySensitive", returnType: CAPPluginReturnPromise)
    ]

    @objc func copySensitive(_ call: CAPPluginCall) {
        guard let text = call.getString("text") else {
            call.reject("Missing text parameter")
            return
        }
        let rawMs = call.getInt("autoClearMs") ?? 30_000
        let clampedMs = min(300_000, max(1_000, rawMs))
        let expirationDate = Date().addingTimeInterval(Double(clampedMs) / 1000.0)

        DispatchQueue.main.async {
            let item: [String: Any] = [UTType.utf8PlainText.identifier: text]
            UIPasteboard.general.setItems(
                [item],
                options: [
                    .localOnly: true,
                    .expirationDate: expirationDate,
                ]
            )
            call.resolve()
        }
    }
}
