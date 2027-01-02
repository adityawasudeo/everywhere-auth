package com.everywhereauth.mobile;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.SocketTimeoutException;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Pattern;

@CapacitorPlugin(name = "SyncHttp")
public class SyncHttpPlugin extends Plugin {

    private static final int MAX_REQUEST_BYTES = 2 * 1024 * 1024; // 2 MiB
    private static final int MAX_RESPONSE_BYTES = 4 * 1024 * 1024; // 4 MiB
    private static final int DEFAULT_TIMEOUT_MS = 15_000;
    private static final int MAX_TIMEOUT_MS = 15_000;

    private static final Set<String> ALLOWED_METHODS = new HashSet<>(
        Arrays.asList("GET", "POST", "DELETE")
    );

    private static final Set<String> ALLOWED_HEADERS = new HashSet<>(
        Arrays.asList(
            "content-type",
            "accept",
            "x-ewa-auth-key",
            "x-ewa-timestamp",
            "x-ewa-nonce",
            "x-ewa-signature",
            "x-ewa-pair-token"
        )
    );

    private static final Set<String> DEBUG_LOOPBACK_HOSTS = new HashSet<>(
        Arrays.asList("127.0.0.1", "localhost", "::1", "[::1]", "10.0.2.2")
    );

    private static final Pattern ALLOWED_PATH_PATTERN = Pattern.compile(
        "^/(health|v1/(vaults|pair)(/[A-Za-z0-9._~-]+)*)$"
    );

    private final ExecutorService executor = Executors.newFixedThreadPool(4);
    private final AtomicReference<String> authorizedOrigin = new AtomicReference<>(null);

    @Override
    protected void handleOnDestroy() {
        authorizedOrigin.set(null);
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    private static String extractCanonicalOrigin(URI uri) throws InvalidOriginException {
        if (uri.getRawUserInfo() != null) {
            throw new InvalidOriginException("Sync request URL must not contain embedded credentials.");
        }

        String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase(Locale.ROOT) : "";
        String host = uri.getHost() != null ? uri.getHost().toLowerCase(Locale.ROOT) : "";
        if (host.isEmpty()) {
            throw new InvalidOriginException("Sync request URL is invalid.");
        }

        boolean isHttps = "https".equals(scheme);
        boolean isDebugLoopback = BuildConfig.DEBUG &&
            "http".equals(scheme) &&
            DEBUG_LOOPBACK_HOSTS.contains(host);

        if (!isHttps && !isDebugLoopback) {
            throw new InvalidOriginException("Sync server must use HTTPS.");
        }

        int port = uri.getPort();
        boolean isDefaultPort =
            port == -1 || ("https".equals(scheme) && port == 443) || ("http".equals(scheme) && port == 80);
        return isDefaultPort ? scheme + "://" + host : scheme + "://" + host + ":" + port;
    }

    @PluginMethod
    public void authorizeOrigin(PluginCall call) {
        String urlString = call.getString("url");
        if (urlString == null || urlString.isEmpty() || urlString.length() > 2048) {
            call.reject("Sync request URL is invalid.");
            return;
        }
        URI uri;
        try {
            uri = new URI(urlString);
            String origin = extractCanonicalOrigin(uri);
            authorizedOrigin.set(origin);
            call.resolve();
        } catch (URISyntaxException e) {
            call.reject("Sync request URL is invalid.");
        } catch (InvalidOriginException e) {
            call.reject(e.getMessage());
        }
    }

    @PluginMethod
    public void revokeOrigin(PluginCall call) {
        authorizedOrigin.set(null);
        call.resolve();
    }

    @PluginMethod
    public void request(PluginCall call) {
        String rawMethod = call.getString("method");
        String method = rawMethod != null ? rawMethod.toUpperCase(Locale.ROOT) : null;
        if (method == null || !ALLOWED_METHODS.contains(method)) {
            call.reject("Sync request method is not allowed.");
            return;
        }

        String urlString = call.getString("url");
        if (urlString == null || urlString.isEmpty() || urlString.length() > 2048) {
            call.reject("Sync request URL is invalid.");
            return;
        }

        URI uri;
        try {
            uri = new URI(urlString);
        } catch (URISyntaxException e) {
            call.reject("Sync request URL is invalid.");
            return;
        }

        if (uri.getRawQuery() != null || uri.getRawFragment() != null) {
            call.reject("Sync request URL must not contain query parameters or fragments.");
            return;
        }

        String requestOrigin;
        try {
            requestOrigin = extractCanonicalOrigin(uri);
        } catch (InvalidOriginException e) {
            call.reject(e.getMessage());
            return;
        }

        String pinnedOrigin = authorizedOrigin.get();
        if (pinnedOrigin == null) {
            call.reject("Sync request origin is not pinned.");
            return;
        }
        if (!requestOrigin.equals(pinnedOrigin)) {
            call.reject("Sync request origin does not match the pinned sync server.");
            return;
        }

        String rawPath = uri.getRawPath() != null ? uri.getRawPath() : "";
        String lowerPath = rawPath.toLowerCase(Locale.ROOT);
        if (
            hasDotPathSegment(rawPath) ||
            rawPath.contains("..") ||
            rawPath.contains("\\") ||
            lowerPath.contains("%2e") ||
            lowerPath.contains("%2f") ||
            lowerPath.contains("%5c") ||
            !ALLOWED_PATH_PATTERN.matcher(rawPath).matches()
        ) {
            call.reject("Sync request path is not allowed.");
            return;
        }

        JSObject rawHeaders = call.getObject("headers", new JSObject());
        Map<String, String> sanitizedHeaders = new HashMap<>();
        Iterator<String> keys = rawHeaders.keys();
        int headerCount = 0;
        while (keys.hasNext()) {
            headerCount += 1;
            if (headerCount > 16) {
                call.reject("Sync request contains too many headers.");
                return;
            }
            String rawKey = keys.next();
            if (!rawKey.equals(rawKey.trim()) || containsControlChars(rawKey)) {
                call.reject("Sync request header name is invalid.");
                return;
            }
            String key = rawKey.toLowerCase(Locale.ROOT);
            if (!ALLOWED_HEADERS.contains(key)) {
                call.reject("Disallowed sync request header: " + key);
                return;
            }
            if (sanitizedHeaders.containsKey(key)) {
                call.reject("Sync request contains duplicate headers.");
                return;
            }
            String value = rawHeaders.getString(rawKey);
            if (
                value == null ||
                value.length() > 1024 ||
                containsControlChars(value)
            ) {
                call.reject("Sync request header value is invalid.");
                return;
            }
            sanitizedHeaders.put(key, value);
        }

        String bodyString = call.getString("body");
        byte[] bodyBytes = null;
        if (bodyString != null) {
            if ("GET".equals(method) || "DELETE".equals(method)) {
                call.reject("Sync request body is not allowed for GET or DELETE.");
                return;
            }
            bodyBytes = bodyString.getBytes(StandardCharsets.UTF_8);
            if (bodyBytes.length > MAX_REQUEST_BYTES) {
                call.reject("Sync request body exceeds maximum allowed size.");
                return;
            }
        }

        Integer rawTimeout = call.getInt("timeoutMs");
        int timeoutMs = rawTimeout != null
            ? Math.min(MAX_TIMEOUT_MS, Math.max(1, rawTimeout))
            : DEFAULT_TIMEOUT_MS;

        final byte[] requestBody = bodyBytes;
        try {
            executor.execute(() -> executeRequest(call, uri, method, sanitizedHeaders, requestBody, timeoutMs));
        } catch (RejectedExecutionException e) {
            call.reject("Sync transport is shutting down.");
        }
    }

    private void executeRequest(
        PluginCall call,
        URI uri,
        String method,
        Map<String, String> headers,
        byte[] bodyBytes,
        int timeoutMs
    ) {
        HttpURLConnection conn = null;
        long deadlineNanos = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs);
        try {
            URL url = uri.toURL();
            conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod(method);
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);

            for (Map.Entry<String, String> entry : headers.entrySet()) {
                conn.setRequestProperty(entry.getKey(), entry.getValue());
            }

            if (bodyBytes != null) {
                conn.setDoOutput(true);
                conn.setFixedLengthStreamingMode(bodyBytes.length);
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(bodyBytes);
                    out.flush();
                }
            }

            int status = conn.getResponseCode();
            if (status >= 300 && status < 400) {
                call.reject("Sync request redirects are not allowed.");
                return;
            }

            long contentLength = conn.getContentLengthLong();
            if (contentLength > MAX_RESPONSE_BYTES) {
                call.reject("Sync response exceeds maximum allowed size.");
                return;
            }

            InputStream stream = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String responseBody = stream != null
                ? readBoundedUtf8(stream, conn, MAX_RESPONSE_BYTES, deadlineNanos)
                : "";

            JSObject responseHeaders = new JSObject();
            for (Map.Entry<String, List<String>> entry : conn.getHeaderFields().entrySet()) {
                String headerName = entry.getKey();
                if (headerName == null) {
                    continue;
                }
                String lowerName = headerName.toLowerCase(Locale.ROOT);
                if ("set-cookie".equals(lowerName) || "set-cookie2".equals(lowerName)) {
                    continue;
                }
                List<String> values = entry.getValue();
                if (values != null && !values.isEmpty()) {
                    responseHeaders.put(lowerName, String.join(", ", values));
                }
            }

            JSObject result = new JSObject();
            result.put("status", status);
            result.put("headers", responseHeaders);
            result.put("body", responseBody);
            call.resolve(result);
        } catch (ResponseTooLargeException e) {
            call.reject("Sync response exceeds maximum allowed size.");
        } catch (SocketTimeoutException e) {
            call.reject("Sync request timed out.");
        } catch (IOException e) {
            call.reject("Sync network request failed.");
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private static boolean hasDotPathSegment(String rawPath) {
        String[] segments = rawPath.split("/");
        for (String segment : segments) {
            if (".".equals(segment) || "..".equals(segment)) {
                return true;
            }
        }
        return false;
    }

    private static boolean containsControlChars(String value) {
        for (int i = 0; i < value.length(); i += 1) {
            char c = value.charAt(i);
            if (c <= 0x1F || c == 0x7F) {
                return true;
            }
        }
        return false;
    }

    private static String readBoundedUtf8(
        InputStream input,
        HttpURLConnection conn,
        int maxBytes,
        long deadlineNanos
    ) throws IOException, ResponseTooLargeException {
        try (InputStream in = input; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int total = 0;
            int read;
            while (true) {
                long remainingMs = TimeUnit.NANOSECONDS.toMillis(deadlineNanos - System.nanoTime());
                if (remainingMs <= 0) {
                    throw new SocketTimeoutException("Sync request timed out.");
                }
                conn.setReadTimeout((int) Math.min(Integer.MAX_VALUE, remainingMs));
                read = in.read(buffer);
                if (read == -1) {
                    break;
                }
                total += read;
                if (total > maxBytes) {
                    throw new ResponseTooLargeException();
                }
                out.write(buffer, 0, read);
            }
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        }
    }

    private static final class ResponseTooLargeException extends Exception {}

    private static final class InvalidOriginException extends Exception {
        InvalidOriginException(String message) {
            super(message);
        }
    }
}
