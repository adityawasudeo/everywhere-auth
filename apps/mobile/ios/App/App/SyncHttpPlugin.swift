import Capacitor
import Foundation

private final class SyncRedirectBlocker: NSObject, URLSessionDataDelegate {
    private let maxResponseBytes: Int
    private let lock = NSLock()
    private var responseData = Data()
    private var httpResponse: HTTPURLResponse?
    private var exceededLimit = false
    private var redirected = false
    private var finished = false
    private var onComplete: ((Result<(HTTPURLResponse, Data), Error>) -> Void)?

    init(
        maxResponseBytes: Int,
        onComplete: @escaping (Result<(HTTPURLResponse, Data), Error>) -> Void
    ) {
        self.maxResponseBytes = maxResponseBytes
        self.onComplete = onComplete
    }

    private func finish(_ result: Result<(HTTPURLResponse, Data), Error>) {
        lock.lock()
        guard !finished else {
            lock.unlock()
            return
        }
        finished = true
        let callback = onComplete
        onComplete = nil
        lock.unlock()
        callback?(result)
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        lock.lock()
        redirected = true
        lock.unlock()
        completionHandler(nil)
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        guard let http = response as? HTTPURLResponse else {
            completionHandler(.cancel)
            finish(.failure(SyncHttpError.invalidResponse))
            return
        }

        if (300..<400).contains(http.statusCode) {
            completionHandler(.cancel)
            finish(.failure(SyncHttpError.redirectBlocked))
            return
        }

        if http.expectedContentLength > Int64(maxResponseBytes) {
            lock.lock()
            exceededLimit = true
            lock.unlock()
            completionHandler(.cancel)
            finish(.failure(SyncHttpError.responseTooLarge))
            return
        }

        lock.lock()
        httpResponse = http
        lock.unlock()
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.lock()
        if responseData.count + data.count > maxResponseBytes {
            exceededLimit = true
            lock.unlock()
            dataTask.cancel()
            finish(.failure(SyncHttpError.responseTooLarge))
            return
        }
        responseData.append(data)
        lock.unlock()
    }

    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        didCompleteWithError error: Error?
    ) {
        lock.lock()
        let wasRedirected = redirected
        let wasExceeded = exceededLimit
        let response = httpResponse
        let data = responseData
        lock.unlock()

        if wasRedirected {
            finish(.failure(SyncHttpError.redirectBlocked))
            return
        }
        if wasExceeded {
            finish(.failure(SyncHttpError.responseTooLarge))
            return
        }
        if let error = error {
            finish(.failure(error))
            return
        }
        guard let http = response else {
            finish(.failure(SyncHttpError.invalidResponse))
            return
        }
        finish(.success((http, data)))
    }
}

private enum SyncHttpError: LocalizedError {
    case redirectBlocked
    case responseTooLarge
    case invalidResponse
    case invalidOrigin(String)

    var errorDescription: String? {
        switch self {
        case .redirectBlocked:
            return "Sync request redirects are not allowed."
        case .responseTooLarge:
            return "Sync response exceeds maximum allowed size."
        case .invalidResponse:
            return "Sync server returned an invalid response."
        case .invalidOrigin(let message):
            return message
        }
    }
}

@objc(SyncHttpPlugin)
public class SyncHttpPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SyncHttpPlugin"
    public let jsName = "SyncHttp"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "authorizeOrigin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "revokeOrigin", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
    ]

    private static let maxRequestBytes = 2 * 1024 * 1024 // 2 MiB
    private static let maxResponseBytes = 4 * 1024 * 1024 // 4 MiB
    private static let defaultTimeoutMs = 15_000
    private static let maxTimeoutMs = 15_000

    private static let allowedMethods: Set<String> = ["GET", "POST", "DELETE"]
    private static let allowedHeaders: Set<String> = [
        "content-type",
        "accept",
        "x-ewa-auth-key",
        "x-ewa-timestamp",
        "x-ewa-nonce",
        "x-ewa-signature",
        "x-ewa-pair-token",
    ]
    private static let loopbackHosts: Set<String> = ["127.0.0.1", "localhost", "::1", "[::1]"]
    private static let allowedPathRegex = try? NSRegularExpression(
        pattern: #"^/(health|v1/(vaults|pair)(/[A-Za-z0-9._~-]+)*)$"#
    )

    private let originLock = NSLock()
    private var authorizedOrigin: String?

    private static func containsControlChars(_ value: String) -> Bool {
        for scalar in value.unicodeScalars {
            if scalar.value <= 0x1F || scalar.value == 0x7F {
                return true
            }
        }
        return false
    }

    private static func canonicalOrigin(from components: URLComponents) -> Result<String, SyncHttpError> {
        guard let scheme = components.scheme?.lowercased(),
              let host = components.host?.lowercased(),
              !host.isEmpty
        else {
            return .failure(.invalidOrigin("Sync request URL is invalid."))
        }

        if components.user != nil || components.password != nil {
            return .failure(.invalidOrigin("Sync request URL must not contain embedded credentials."))
        }

        let isHttps = scheme == "https"
        #if DEBUG
        let isAllowedHttp = scheme == "http" && loopbackHosts.contains(host)
        #else
        let isAllowedHttp = false
        #endif

        if !isHttps && !isAllowedHttp {
            return .failure(.invalidOrigin("Sync server must use HTTPS."))
        }

        let formattedHost = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
        if let port = components.port {
            let isDefaultPort = (scheme == "https" && port == 443) || (scheme == "http" && port == 80)
            return .success(isDefaultPort ? "\(scheme)://\(formattedHost)" : "\(scheme)://\(formattedHost):\(port)")
        }
        return .success("\(scheme)://\(formattedHost)")
    }

    @objc func authorizeOrigin(_ call: CAPPluginCall) {
        guard let urlString = call.getString("url"),
              !urlString.isEmpty,
              urlString.utf8.count <= 2048,
              let components = URLComponents(string: urlString)
        else {
            call.reject("Sync request URL is invalid.")
            return
        }

        switch Self.canonicalOrigin(from: components) {
        case .success(let origin):
            originLock.lock()
            authorizedOrigin = origin
            originLock.unlock()
            call.resolve()
        case .failure(let error):
            call.reject(error.errorDescription ?? "Sync request URL is invalid.")
        }
    }

    @objc func revokeOrigin(_ call: CAPPluginCall) {
        originLock.lock()
        authorizedOrigin = nil
        originLock.unlock()
        call.resolve()
    }

    @objc func request(_ call: CAPPluginCall) {
        guard let methodRaw = call.getString("method")?.uppercased(),
              Self.allowedMethods.contains(methodRaw)
        else {
            call.reject("Sync request method is not allowed.")
            return
        }

        guard let urlString = call.getString("url"),
              !urlString.isEmpty,
              urlString.utf8.count <= 2048,
              let components = URLComponents(string: urlString),
              let url = components.url
        else {
            call.reject("Sync request URL is invalid.")
            return
        }

        if components.query != nil || components.fragment != nil {
            call.reject("Sync request URL must not contain query parameters or fragments.")
            return
        }

        let requestOrigin: String
        switch Self.canonicalOrigin(from: components) {
        case .success(let origin):
            requestOrigin = origin
        case .failure(let error):
            call.reject(error.errorDescription ?? "Sync request URL is invalid.")
            return
        }

        originLock.lock()
        let pinnedOrigin = authorizedOrigin
        originLock.unlock()

        guard let pinnedOrigin = pinnedOrigin else {
            call.reject("Sync request origin is not pinned.")
            return
        }
        guard requestOrigin == pinnedOrigin else {
            call.reject("Sync request origin does not match the pinned sync server.")
            return
        }

        let path = components.percentEncodedPath
        let lowerPath = path.lowercased()
        let pathRange = NSRange(location: 0, length: path.utf16.count)
        let hasDotSegment = path.split(separator: "/").contains { $0 == "." || $0 == ".." }
        guard !hasDotSegment,
              !path.contains(".."),
              !path.contains("\\"),
              !lowerPath.contains("%2e"),
              !lowerPath.contains("%2f"),
              !lowerPath.contains("%5c"),
              Self.allowedPathRegex?.firstMatch(in: path, range: pathRange) != nil
        else {
            call.reject("Sync request path is not allowed.")
            return
        }

        let rawHeaders = call.getObject("headers") ?? [:]
        if rawHeaders.count > 16 {
            call.reject("Sync request contains too many headers.")
            return
        }

        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = methodRaw
        urlRequest.cachePolicy = .reloadIgnoringLocalCacheData
        urlRequest.httpShouldHandleCookies = false

        var seenHeaders = Set<String>()
        for (rawKey, rawVal) in rawHeaders {
            if rawKey != rawKey.trimmingCharacters(in: .whitespaces) || Self.containsControlChars(rawKey) {
                call.reject("Sync request header name is invalid.")
                return
            }
            let key = rawKey.lowercased()
            guard Self.allowedHeaders.contains(key) else {
                call.reject("Disallowed sync request header: \(key)")
                return
            }
            if !seenHeaders.insert(key).inserted {
                call.reject("Sync request contains duplicate headers.")
                return
            }
            guard let value = rawVal as? String,
                  value.utf8.count <= 1024,
                  !Self.containsControlChars(value)
            else {
                call.reject("Sync request header value is invalid.")
                return
            }
            urlRequest.setValue(value, forHTTPHeaderField: key)
        }

        if let bodyString = call.getString("body") {
            if methodRaw == "GET" || methodRaw == "DELETE" {
                call.reject("Sync request body is not allowed for GET or DELETE.")
                return
            }
            let bodyData = Data(bodyString.utf8)
            if bodyData.count > Self.maxRequestBytes {
                call.reject("Sync request body exceeds maximum allowed size.")
                return
            }
            urlRequest.httpBody = bodyData
        }

        let requestedTimeout = call.getInt("timeoutMs") ?? Self.defaultTimeoutMs
        let clampedTimeoutMs = min(Self.maxTimeoutMs, max(1, requestedTimeout))
        let timeoutSeconds = TimeInterval(clampedTimeoutMs) / 1000.0
        urlRequest.timeoutInterval = timeoutSeconds

        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieAcceptPolicy = .never
        config.httpCookieStorage = nil
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        config.timeoutIntervalForRequest = timeoutSeconds
        config.timeoutIntervalForResource = timeoutSeconds

        let delegate = SyncRedirectBlocker(maxResponseBytes: Self.maxResponseBytes) { result in
            switch result {
            case .success(let (response, data)):
                let bodyText = String(decoding: data, as: UTF8.self)
                var responseHeaders: [String: String] = [:]
                for (k, v) in response.allHeaderFields {
                    let lowerKey = String(describing: k).lowercased()
                    if lowerKey != "set-cookie" && lowerKey != "set-cookie2" {
                        responseHeaders[lowerKey] = String(describing: v)
                    }
                }
                call.resolve([
                    "status": response.statusCode,
                    "headers": responseHeaders,
                    "body": bodyText,
                ])
            case .failure(let error):
                if let syncError = error as? SyncHttpError,
                   let message = syncError.errorDescription
                {
                    call.reject(message)
                } else {
                    call.reject("Sync network request failed.")
                }
            }
        }

        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        session.dataTask(with: urlRequest).resume()
        session.finishTasksAndInvalidate()
    }
}
