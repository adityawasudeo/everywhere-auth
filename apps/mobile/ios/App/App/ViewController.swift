import Capacitor

class ViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(SensitiveClipboardPlugin())
        webView?.allowsBackForwardNavigationGestures = false
        webView?.allowsLinkPreview = false
        if #available(iOS 16.4, *) {
            webView?.isInspectable = false
        }
    }
}
