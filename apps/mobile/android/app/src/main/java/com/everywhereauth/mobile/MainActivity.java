package com.everywhereauth.mobile;

import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.WebSettings;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        WebView.setWebContentsDebuggingEnabled(false);
        registerPlugin(SensitiveClipboardPlugin.class);
        registerPlugin(SyncHttpPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onStart() {
        super.onStart();
        if (this.bridge != null) {
            WebView webView = this.bridge.getWebView();
            if (webView != null) {
                WebSettings settings = webView.getSettings();
                settings.setAllowFileAccess(false);
                settings.setAllowContentAccess(false);
                settings.setAllowFileAccessFromFileURLs(false);
                settings.setAllowUniversalAccessFromFileURLs(false);
                settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
                settings.setJavaScriptCanOpenWindowsAutomatically(false);
                settings.setSupportMultipleWindows(false);
                settings.setDatabaseEnabled(false);
                settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
                settings.setGeolocationEnabled(false);
                if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
                    settings.setSaveFormData(false);
                } else {
                    settings.setSafeBrowsingEnabled(true);
                }
            }
        }
    }
}
