package com.everywhereauth.mobile;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.os.Build;
import android.os.PersistableBundle;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

@CapacitorPlugin(name = "SensitiveClipboard")
public class SensitiveClipboardPlugin extends Plugin {

    @PluginMethod
    public void copySensitive(PluginCall call) {
        String text = call.getString("text");
        if (text == null) {
            call.reject("Missing text parameter");
            return;
        }

        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity unavailable");
            return;
        }

        activity.runOnUiThread(() -> {
            ClipboardManager clipboard = (ClipboardManager) activity
                .getSystemService(Context.CLIPBOARD_SERVICE);
            if (clipboard == null) {
                call.reject("Clipboard service unavailable");
                return;
            }

            ClipData clip = ClipData.newPlainText("Everywhere Auth OTP", text);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                PersistableBundle extras = new PersistableBundle();
                extras.putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true);
                clip.getDescription().setExtras(extras);
            }

            clipboard.setPrimaryClip(clip);
            call.resolve();
        });
    }

    @PluginMethod
    public void clearSensitiveIfMatching(PluginCall call) {
        String expectedHex = call.getString("expectedSha256");
        byte[] expectedBytes = decodeHexSha256(expectedHex);
        if (expectedBytes == null) {
            call.reject("Invalid expectedSha256 parameter");
            return;
        }

        Activity activity = getActivity();
        if (activity == null) {
            JSObject deferredResult = new JSObject();
            deferredResult.put("cleared", false);
            deferredResult.put("deferred", true);
            call.resolve(deferredResult);
            return;
        }

        activity.runOnUiThread(() -> {
            if (!activity.hasWindowFocus()) {
                JSObject deferredResult = new JSObject();
                deferredResult.put("cleared", false);
                deferredResult.put("deferred", true);
                call.resolve(deferredResult);
                return;
            }

            ClipboardManager clipboard = (ClipboardManager) activity
                .getSystemService(Context.CLIPBOARD_SERVICE);
            if (clipboard == null) {
                call.reject("Clipboard service unavailable");
                return;
            }

            if (!clipboard.hasPrimaryClip()) {
                JSObject emptyResult = new JSObject();
                emptyResult.put("cleared", false);
                call.resolve(emptyResult);
                return;
            }

            ClipData clip = clipboard.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) {
                JSObject emptyResult = new JSObject();
                emptyResult.put("cleared", false);
                call.resolve(emptyResult);
                return;
            }

            CharSequence rawText = clip.getItemAt(0).getText();
            if (rawText == null || rawText.length() == 0) {
                JSObject emptyResult = new JSObject();
                emptyResult.put("cleared", false);
                call.resolve(emptyResult);
                return;
            }

            try {
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                byte[] currentBytes = digest.digest(
                    rawText.toString().getBytes(StandardCharsets.UTF_8)
                );
                if (MessageDigest.isEqual(currentBytes, expectedBytes)) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                        clipboard.clearPrimaryClip();
                    } else {
                        clipboard.setPrimaryClip(ClipData.newPlainText("", ""));
                    }
                    JSObject clearedResult = new JSObject();
                    clearedResult.put("cleared", true);
                    call.resolve(clearedResult);
                } else {
                    JSObject mismatchResult = new JSObject();
                    mismatchResult.put("cleared", false);
                    call.resolve(mismatchResult);
                }
            } catch (NoSuchAlgorithmException e) {
                call.reject("SHA-256 unavailable");
            }
        });
    }

    private static byte[] decodeHexSha256(String hex) {
        if (hex == null || hex.length() != 64) {
            return null;
        }
        byte[] out = new byte[32];
        for (int i = 0; i < 32; i += 1) {
            int hi = Character.digit(hex.charAt(i * 2), 16);
            int lo = Character.digit(hex.charAt(i * 2 + 1), 16);
            if (hi == -1 || lo == -1) {
                return null;
            }
            out[i] = (byte) ((hi << 4) | lo);
        }
        return out;
    }
}
