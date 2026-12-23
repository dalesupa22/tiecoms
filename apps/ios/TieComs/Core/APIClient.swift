import Foundation
import UIKit

struct ApiRequestError: Error, Equatable, LocalizedError {
    var status: Int
    var code: String
    var message: String
    var paths: [String] = []
    /// details.userIds del error (personas que no se pueden sumar).
    var userIds: [String] = []
    var meetingId: String? = nil
    var orgName: String? = nil
    var joinOrg: String? = nil
    var reason: String? = nil

    /// Errores que no se arreglan reintentando (permiso, validación, conflicto).
    var permanent: Bool { status >= 400 && status < 500 && status != 408 && status != 429 && status != 401 }
    var isNetwork: Bool { status == 0 }
    /// Pasajero: red o tiempo agotado (status 0), 408 o 5xx (p. ej. el 502 del proxy mientras se reemplaza el API).
    var isTransient: Bool { status == 0 || status == 408 || (500..<600).contains(status) }
    var errorDescription: String? { message }

    static func network(_ e: Error) -> ApiRequestError {
        ApiRequestError(status: 0, code: "network", message: (e as NSError).localizedDescription)
    }
}

/// Rutas de autenticación. La base queda en una constante porque el backend
/// podría terminar sirviéndola en `/api/auth` en vez de `/api/v1/auth`.
enum AuthRoutes {
    static let base = "/api/v1/auth"
    static var login: String { base + "/login" }
    static var signup: String { base + "/signup" }
    static var refresh: String { base + "/refresh" }
    static var logout: String { base + "/logout" }
    static var ssoExchange: String { base + "/sso/exchange" }
    static var signupOptions: String { base + "/signup/options" }
    static func ssoStart(_ provider: SSOProvider) -> String { base + "/\(provider.rawValue)/start" }
}

enum SSOProvider: String, CaseIterable, Identifiable {
    case google, microsoft
    var id: String { rawValue }
    var label: String { L(self == .google ? "auth.withGoogle" : "auth.withMicrosoft") }
}

enum AppConfig {
    static let defaultAPI = "https://app.chaggu.com"
    /// Web pública (landing, soporte y páginas legales).
    static let website = "https://www.chaggu.com"
    /// Hosts de producción (el actual y el del nombre anterior): comparten la sesión histórica del Keychain.
    static let productionHosts: Set<String> = ["app.chaggu.com", "app.tiecoms.com"]

    /// Orden: argumento de lanzamiento `-TCApiURL` > URL de depuración guardada > producción.
    static var apiBaseURL: URL {
        if let arg = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)["TCApiURL"] as? String,
           let u = URL(string: arg), u.scheme != nil {
            #if DEBUG
            // Depuración: la URL queda fijada para que abrir la app desde el icono siga usando el mismo servidor.
            if !isRunningUnitTests { Prefs.customAPIURL = u.absoluteString }
            #endif
            return u
        }
        if let custom = Prefs.customAPIURL, let u = URL(string: custom), u.scheme != nil { return u }
        return URL(string: defaultAPI)!
    }

    static var isRunningUnitTests: Bool { ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil }

    static func launchValue(_ name: String) -> String? {
        UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)[name] as? String
    }

    static func launchFlag(_ name: String) -> Bool {
        (UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)[name] as? String).map { $0 == "YES" || $0 == "1" || $0 == "true" } ?? false
    }

    static var appVersion: String {
        let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let b = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        return "\(v) (\(b))"
    }

    /// Modelo del dispositivo, p. ej. "iPhone16,1" (en simulador, el modelo simulado).
    static var deviceModelName: String {
        if let sim = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] { return "\(sim) (Simulator)" }
        var info = utsname()
        uname(&info)
        let id = withUnsafeBytes(of: &info.machine) { raw in
            String(decoding: raw.prefix(while: { $0 != 0 }), as: UTF8.self)
        }
        return id.isEmpty ? UIDevice.current.model : id
    }
}

/// Rutas públicas que el API entrega relativas (fotos /api/v1/avatars/…, miniaturas /api/v1/previews/…):
/// se les antepone el origen del API en uso.
enum MediaURL {
    nonisolated(unsafe) static var base: URL = AppConfig.apiBaseURL

    static func absolute(_ path: String?, base: URL = MediaURL.base) -> URL? {
        guard let path, !path.isEmpty else { return nil }
        if path.hasPrefix("http://") || path.hasPrefix("https://") { return URL(string: path) }
        let origin = base.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return URL(string: origin + (path.hasPrefix("/") ? path : "/" + path))
    }
}

/// Progreso de una subida (URLSessionTaskDelegate por tarea).
final class UploadProgress: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    let onProgress: @Sendable (Double) -> Void
    init(_ onProgress: @escaping @Sendable (Double) -> Void) { self.onProgress = onProgress }
    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        guard totalBytesExpectedToSend > 0 else { return }
        onProgress(min(0.99, Double(totalBytesSent) / Double(totalBytesExpectedToSend)))
    }
}

/// HTTP del API con renovación de sesión: un único refresh en vuelo, reintento
/// una vez ante 401 y cierre de sesión solo si el propio refresh devuelve 401/403.
@MainActor
final class APIClient {
    enum RefreshOutcome { case ok, unauthorized, network }

    let baseURL: URL
    private let session: URLSession
    private let secrets: SecretStore
    private let uncachedSession: URLSession
    static func uncachedConfiguration() -> URLSessionConfiguration {
        let cfg = URLSessionConfiguration.ephemeral; cfg.urlCache = nil; cfg.requestCachePolicy = .reloadIgnoringLocalCacheData; cfg.httpShouldSetCookies = false
        return cfg
    }
    private(set) var accessToken: String?
    /// Usuario del token (claim `sub`): ámbito estable del caché de adjuntos aunque el token se renueve.
    var cacheScope: String {
        guard let t = accessToken else { return "anonymous" }
        let parts = t.split(separator: ".")
        if parts.count == 3 {
            var b = String(parts[1]).replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            while b.count % 4 != 0 { b += "=" }
            if let d = Data(base64Encoded: b), let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any], let sub = o["sub"] as? String, !sub.isEmpty {
                return "u:" + sub
            }
        }
        return t
    }
    private var requestGeneration = UUID()
    func invalidateRequests() {
        requestGeneration = UUID()
        refreshing?.cancel()
        refreshing = nil
    }
    private func requireGeneration(_ value: UUID) throws {
        guard requestGeneration == value, !Task.isCancelled else { throw CancellationError() }
    }
    private var accessExp: Date = .distantPast
    private var refreshing: Task<RefreshOutcome, Never>?
    /// Se llama cuando el servidor da la sesión por terminada.
    var onSignedOut: (() -> Void)?
    nonisolated static func waSource(_ path: String, json: [String: Any]? = nil) -> String? {
        if let source = json?["source"] as? String, source.hasPrefix("wa:") { return source }
        let url = URLComponents(string: path)
        if let source = url?.queryItems?.first(where: { $0.name == "source" })?.value, source.hasPrefix("wa:") { return source }
        let parts = (url?.percentEncodedPath ?? path).split(separator: "/").map { String($0).removingPercentEncoding ?? String($0) }
        if let i = parts.firstIndex(of: "whatsapp"), parts.count > i + 3, ["chats", "media"].contains(parts[i + 1]) {
            return "wa:\(parts[i + 2]):\(parts[i + 3])"
        }
        if parts.contains("whatsapp"), let a = json?["accountId"] as? String, let j = json?["jid"] as? String { return "wa:\(a):\(j)" }
        return nil
    }
    var waPrivacyCheck: ((String) throws -> Int)?
    var waPrivacyDenied: ((String) -> Void)?

    init(baseURL: URL, secrets: SecretStore, session: URLSession? = nil, uncachedSession: URLSession? = nil) {
        self.baseURL = baseURL
        self.secrets = secrets
        self.uncachedSession = uncachedSession ?? session ?? URLSession(configuration: Self.uncachedConfiguration())
        MediaURL.base = baseURL
        if let session { self.session = session } else {
            let cfg = URLSessionConfiguration.default
            cfg.timeoutIntervalForRequest = 20
            cfg.waitsForConnectivity = false
            cfg.httpShouldSetCookies = false
            // Las respuestas del API (mensajes, correos, llaves de sesión) no se guardan en disco, diga lo que diga el servidor.
            cfg.urlCache = nil
            self.session = URLSession(configuration: cfg)
        }
    }

    /// Con el Keychain bloqueado (antes del primer desbloqueo) la sesión puede existir: se trata como guardada y el
    /// refresh devuelve `.network` (la app reintenta al volver a primer plano) en vez de mostrar la pantalla de entrar.
    var hasStoredSession: Bool { secrets.get() != nil || secrets.temporarilyUnavailable }

    func device() -> [String: Any] {
        ["deviceId": Prefs.deviceId, "name": String(AppConfig.deviceModelName.prefix(120)), "platform": "ios", "contract": Contract.version]
    }

    /// Rutas relativas a /api/v1; las que empiezan por /api/ (p. ej. AuthRoutes) se usan tal cual.
    private func url(_ path: String) -> URL {
        let base = baseURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return URL(string: base + (path.hasPrefix("/api/") ? path : "/api/v1" + path))!
    }

    /// Cuerpo crudo (fotos, archivos) en vez de JSON.
    struct RawBody {
        var data: Data
        var contentType: String
        var headers: [String: String] = [:]
    }

    private func raw(_ path: String, method: String = "GET", json: [String: Any]? = nil, body: RawBody? = nil, auth: Bool = true, uncached: Bool = false) async throws -> (Data, HTTPURLResponse) {
        let uncached = uncached || path.contains("/whatsapp/") || path.contains("/gg/side") || path == "/bootstrap" || path.hasPrefix("/anon/") || path.hasPrefix(AuthRoutes.base + "/apple/")
        var req = URLRequest(url: url(path))
        if uncached { req.cachePolicy = .reloadIgnoringLocalCacheData; req.setValue("no-store", forHTTPHeaderField: "cache-control") }
        req.httpMethod = method
        req.setValue("ios", forHTTPHeaderField: "x-tiecoms-client")
        req.setValue(L10n.lang, forHTTPHeaderField: "accept-language")
        req.setValue(Contract.version, forHTTPHeaderField: "x-tiecoms-contract")
        req.setValue("application/json", forHTTPHeaderField: "accept")
        if let json {
            req.setValue("application/json", forHTTPHeaderField: "content-type")
            req.httpBody = try JSONSerialization.data(withJSONObject: json)
        }
        if let body {
            req.setValue(body.contentType, forHTTPHeaderField: "content-type")
            for (k, v) in body.headers { req.setValue(v, forHTTPHeaderField: k) }
            req.httpBody = body.data
            // Subidas de hasta 25 MB: más margen que el de las peticiones normales.
            req.timeoutInterval = 180
        }
        if auth, let t = accessToken { req.setValue("Bearer \(t)", forHTTPHeaderField: "authorization") }
        do {
            let (data, resp) = try await (uncached ? uncachedSession : session).data(for: req)
            guard let http = resp as? HTTPURLResponse else { throw ApiRequestError(status: 0, code: "network", message: "Sin respuesta") }
            return (data, http)
        } catch let e as ApiRequestError { throw e } catch { throw ApiRequestError.network(error) }
    }

    nonisolated static func parseError(_ data: Data, status: Int) -> ApiRequestError {
        if let body = try? JSONDecoder().decode(ApiErrorBody.self, from: data) {
            return ApiRequestError(status: status, code: body.code.isEmpty ? "http_\(status)" : body.code, message: body.message,
                                   paths: body.details.compactMap(\.path), userIds: body.userIds, meetingId: body.meetingId, orgName: body.orgName, joinOrg: body.joinOrg, reason: body.reason)
        }
        // 502/503/504 sin JSON: lo responde el proxy mientras el API se reinicia (despliegue). En vez del «bad gateway»
        // del sistema, un texto propio en el idioma de la app.
        if [502, 503, 504].contains(status) {
            return ApiRequestError(status: status, code: "server_updating", message: L("err.server_updating"))
        }
        return ApiRequestError(status: status, code: "http_\(status)", message: HTTPURLResponse.localizedString(forStatusCode: status))
    }

    /// Las respuestas grandes (`/bootstrap`, páginas de mensajes) se decodifican fuera del hilo principal (CH035): en main
    /// frenaban el scroll y la transición al abrir un chat. Las pequeñas no saltan de hilo: cuesta más el salto.
    static let offMainDecodeBytes = 8 * 1024
    private func decode<T: Decodable>(_ data: Data) async throws -> T {
        if data.count < Self.offMainDecodeBytes { return try Self.decodeNow(data) }
        return try await Self.decodeOffMain(data)
    }
    nonisolated private static func decodeOffMain<T: Decodable>(_ data: Data) async throws -> T { try decodeNow(data) }
    nonisolated static func decodeNow<T: Decodable>(_ data: Data) throws -> T {
        do { return try JSONDecoder().decode(T.self, from: data) } catch {
            throw ApiRequestError(status: 200, code: "decode", message: "Respuesta inesperada del servidor")
        }
    }

    /// Petición autenticada. Renueva el access token si está por vencer y reintenta una vez ante 401.
    func request<T: Decodable>(_ path: String, method: String = "GET", json: [String: Any]? = nil) async throws -> T {
        let data = try await requestData(path, method: method, json: json)
        return try await decode(data)
    }

    /// Petición autenticada con cuerpo crudo (foto de perfil, archivos).
    func upload<T: Decodable>(_ path: String, method: String = "POST", body: RawBody) async throws -> T {
        let data = try await requestData(path, method: method, body: body)
        return try await decode(data)
    }

    @discardableResult
    func requestData(_ path: String, method: String = "GET", json: [String: Any]? = nil, body: RawBody? = nil, uncached: Bool = false) async throws -> Data {
        let generation = requestGeneration
        let privacySource = Self.waSource(path, json: json)
        let privacyToken = try privacySource.map { try waPrivacyCheck?($0) ?? 0 }
        func requirePrivacy() throws {
            if let source = privacySource, let privacyToken {
                guard try (waPrivacyCheck?(source) ?? 0) == privacyToken else { throw CancellationError() }
            }
        }
        if accessToken == nil || Date() > accessExp.addingTimeInterval(-30) { _ = await refresh() }
        try requireGeneration(generation)
        try requirePrivacy()
        var (data, res) = try await raw(path, method: method, json: json, body: body, uncached: uncached)
        try requireGeneration(generation)
        if res.statusCode == 401 {
            let r = await refresh()
            try requireGeneration(generation)
            try requirePrivacy()
            switch r {
            case .ok: (data, res) = try await raw(path, method: method, json: json, body: body, uncached: uncached)
            // Solo se cierra la sesión si el servidor rechaza el refresh; un fallo de red o un 5xx
            // (API reiniciándose) no la borra.
            case .network: throw APIClient.parseError(data, status: 401)
            case .unauthorized:
                signedOut()
                throw APIClient.parseError(data, status: 401)
            }
        }
        try requireGeneration(generation)
        // Con el refresh aceptado, un 401 de una sola ruta (p. ej. una redirección del proxy que pierde la
        // cabecera Authorization, 8-oct) es un error de esa petición, no el fin de la sesión.
        if res.statusCode == 401 { throw APIClient.parseError(data, status: 401) }
        if let source = privacySource, let privacyToken {
            guard try (waPrivacyCheck?(source) ?? 0) == privacyToken else { throw CancellationError() }
            if [403, 404].contains(res.statusCode), APIClient.parseError(data, status: res.statusCode).code != "ai_consent_required" { waPrivacyDenied?(source) }
        }
        guard (200..<300).contains(res.statusCode) else { throw APIClient.parseError(data, status: res.statusCode) }
        return data
    }

    /// Subida con progreso (0…1): adjuntos (hasta 150 MB por las rutas de stream). Reintenta una vez tras renovar el token ante 401.
    func uploadWithProgress<T: Decodable>(_ path: String, data: Data, contentType: String, headers: [String: String] = [:],
                                          progress: @escaping @Sendable (Double) -> Void) async throws -> T {
        let generation = requestGeneration
        if accessToken == nil || Date() > accessExp.addingTimeInterval(-30) { _ = await refresh() }
        try requireGeneration(generation)
        func attempt() async throws -> (Data, HTTPURLResponse) {
            try requireGeneration(generation)
            var req = URLRequest(url: url(path))
            req.httpMethod = "POST"
            req.timeoutInterval = 300
            req.setValue("ios", forHTTPHeaderField: "x-tiecoms-client")
            req.setValue(L10n.lang, forHTTPHeaderField: "accept-language")
            req.setValue(Contract.version, forHTTPHeaderField: "x-tiecoms-contract")
            req.setValue(contentType, forHTTPHeaderField: "content-type")
            for (k, v) in headers { req.setValue(v, forHTTPHeaderField: k) }
            if let t = accessToken { req.setValue("Bearer \(t)", forHTTPHeaderField: "authorization") }
            do {
                let (body, resp) = try await session.upload(for: req, from: data, delegate: UploadProgress(progress))
                guard let http = resp as? HTTPURLResponse else { throw ApiRequestError(status: 0, code: "network", message: "Sin respuesta") }
                return (body, http)
            } catch let e as ApiRequestError { throw e } catch { throw ApiRequestError.network(error) }
        }
        var (body, res) = try await attempt()
        try requireGeneration(generation)
        if res.statusCode == 401 {
            let result = await refresh()
            try requireGeneration(generation)
            switch result {
            case .ok: (body, res) = try await attempt()
            case .network: throw APIClient.parseError(body, status: 401)
            case .unauthorized:
                signedOut()
                throw APIClient.parseError(body, status: 401)
            }
        }
        try requireGeneration(generation)
        if res.statusCode == 401 { throw APIClient.parseError(body, status: 401) }
        guard (200..<300).contains(res.statusCode) else { throw APIClient.parseError(body, status: res.statusCode) }
        progress(1)
        return try await decode(body)
    }

    /// Descarga autenticada (adjuntos): Bearer en la cabecera; sigue la redirección firmada si la hay.
    func download(_ path: String) async throws -> Data {
        try await requestData(path)
    }

    /// View-once signed media never enters URLCache or the attachment cache.
    func uncachedDownload(_ path: String) async throws -> Data {
        let generation = requestGeneration
        if let u = URL(string: path), u.scheme != nil {
            guard u.scheme == "https" || u.scheme == "http" else { throw ApiRequestError(status: 400, code: "invalid_media", message: "") }
            var req = URLRequest(url: u, cachePolicy: .reloadIgnoringLocalCacheData)
            req.setValue("no-store", forHTTPHeaderField: "cache-control")
            let (data, response) = try await uncachedSession.data(for: req)
            try requireGeneration(generation)
            guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { throw ApiRequestError(status: 403, code: "forbidden", message: "") }
            return data
        }
        return try await requestData(path, uncached: true)
    }

    /// Petición pública (sin token).
    func publicRequest<T: Decodable>(_ path: String, method: String = "GET", json: [String: Any]? = nil) async throws -> T {
        let (data, res) = try await raw(path, method: method, json: json, auth: false)
        guard (200..<300).contains(res.statusCode) else { throw APIClient.parseError(data, status: res.statusCode) }
        return try await decode(data)
    }

    // MARK: Sesión

    func login(email: String, password: String) async throws -> AuthResult {
        invalidateRequests()
        let generation = requestGeneration
        let (data, res) = try await raw(AuthRoutes.login, method: "POST", json: ["email": email, "password": password, "device": device()], auth: false)
        guard (200..<300).contains(res.statusCode) else { throw APIClient.parseError(data, status: res.statusCode) }
        try requireGeneration(generation)
        let r: AuthResult = try await decode(data)
        apply(r)
        return r
    }

    func signup(_ input: [String: Any]) async throws -> AuthResult {
        invalidateRequests()
        let generation = requestGeneration
        var body = input
        body["device"] = device()
        let (data, res) = try await raw(AuthRoutes.signup, method: "POST", json: body, auth: false)
        guard (200..<300).contains(res.statusCode) else { throw APIClient.parseError(data, status: res.statusCode) }
        try requireGeneration(generation)
        let r: AuthResult = try await decode(data)
        apply(r)
        return r
    }

    /// SSO: canjea el código de un solo uso (60 s) con el verifier PKCE.
    func ssoExchange(code: String, verifier: String) async throws -> AuthResult {
        invalidateRequests()
        let generation = requestGeneration
        let (data, res) = try await raw(AuthRoutes.ssoExchange, method: "POST",
                                        json: ["code": code, "code_verifier": verifier, "device": device()], auth: false)
        guard (200..<300).contains(res.statusCode) else { throw APIClient.parseError(data, status: res.statusCode) }
        try requireGeneration(generation)
        let r: AuthResult = try await decode(data)
        apply(r)
        return r
    }

    #if !SHARE_EXTENSION
    func appleChallenge(proof: PKCE, linking: Bool = false, orgInviteToken: String? = nil, orgName: String? = nil, next: String? = nil) async throws -> AppleChallenge {
        var body: [String: Any] = ["codeChallenge": proof.challenge, "device": device()]
        if let orgInviteToken { body["orgInviteToken"] = orgInviteToken }
        else if let orgName, !orgName.isEmpty { body["orgName"] = orgName }
        if let next { body["next"] = next }
        let path = AuthRoutes.base + (linking ? "/apple/link/challenge" : "/apple/challenge")
        if linking { return try await request(path, method: "POST", json: body) }
        return try await publicRequest(path, method: "POST", json: body)
    }

    func appleComplete(challenge: AppleChallenge, proof: PKCE, authorization: AppleAuthorization) async throws -> AuthResult {
        try authorization.validate(for: challenge)
        invalidateRequests()
        let generation = requestGeneration
        let body = authorization.completionBody(challenge: challenge, proof: proof, device: device())
        let (data, res) = try await raw(AuthRoutes.base + "/apple/complete", method: "POST", json: body, auth: false, uncached: true)
        guard (200..<300).contains(res.statusCode) else { throw APIClient.parseError(data, status: res.statusCode) }
        try requireGeneration(generation)
        let result: AuthResult = try await decode(data)
        apply(result)
        return result
    }

    func appleLinkComplete(challenge: AppleChallenge, proof: PKCE, authorization: AppleAuthorization) async throws {
        try authorization.validate(for: challenge)
        struct Linked: Decodable { let linked: Bool }
        let generation = requestGeneration
        // A proof is single use. Refresh before sending, never replay it after an Apple 401.
        guard await freshAccessToken() != nil else { throw ApiRequestError(status: 401, code: "unauthorized", message: "") }
        try requireGeneration(generation)
        let (data, response) = try await raw(AuthRoutes.base + "/apple/link/complete", method: "POST",
            json: authorization.completionBody(challenge: challenge, proof: proof, device: device()), uncached: true)
        try requireGeneration(generation)
        guard (200..<300).contains(response.statusCode) else { throw APIClient.parseError(data, status: response.statusCode) }
        let result: Linked = try await decode(data)
        guard result.linked else { throw AppleSignInError.invalidResponse }
    }
    #endif

    private func apply(_ r: AuthResult) {
        accessToken = r.accessToken
        accessExp = ISODate.parse(r.accessExpiresAt) ?? Date().addingTimeInterval(10 * 60)
        if let rt = r.refreshToken { secrets.set(rt) }
    }

    /// Reintentos de /auth/refresh ante un fallo transitorio; caben en la ventana de gracia del API (120 s).
    nonisolated static let refreshRetryDelays: [UInt64] = [1_000_000_000, 3_000_000_000]

    /// Vuelo único: llamadas concurrentes esperan el mismo refresh.
    /// Solo un 401/403 del propio refresh es `.unauthorized` (cierra la sesión). Sin red, timeout, 5xx (502 mientras el
    /// API se reinicia en un despliegue), 429 o el Keychain bloqueado son `.network`: se conserva todo. Ante esos fallos
    /// se reintenta enseguida: si el servidor rotó y la respuesta se perdió, el mismo refresh dentro de la ventana de
    /// gracia devuelve el mismo par; esperar a la próxima apertura haría que el servidor lo viera como reuso y revocara.
    func refresh() async -> RefreshOutcome {
        if let refreshing { return await refreshing.value }
        let generation = requestGeneration
        let t = Task { @MainActor () -> RefreshOutcome in
            // Si iOS suspende la app con el refresh en vuelo, el servidor rota pero la app no guarda el par nuevo:
            // se pide tiempo para terminar (funciona también en la extensión de Compartir).
            let finish = ExpiringActivity.begin("chaggu.refresh")
            defer { finish() }
            var attempt = 0
            while true {
                guard let stored = self.secrets.get() else { return self.secrets.temporarilyUnavailable ? .network : .unauthorized }
                do {
                    let (data, res) = try await self.raw(AuthRoutes.refresh, method: "POST", json: ["refreshToken": stored], auth: false)
                    try self.requireGeneration(generation)
                    if res.statusCode == 401 || res.statusCode == 403 {
                        self.accessToken = nil
                        return .unauthorized
                    }
                    if (200..<300).contains(res.statusCode), let r = try? JSONDecoder().decode(AuthResult.self, from: data) {
                        self.apply(r)
                        return .ok
                    }
                } catch is CancellationError {
                    return .network
                } catch {}
                guard attempt < Self.refreshRetryDelays.count, (try? self.requireGeneration(generation)) != nil else { return .network }
                try? await Task.sleep(nanoseconds: Self.refreshRetryDelays[attempt])
                attempt += 1
                guard (try? self.requireGeneration(generation)) != nil else { return .network }
            }
        }
        refreshing = t
        let out = await t.value
        if generation == requestGeneration { refreshing = nil }
        return out
    }

    /// Token vigente para el socket (renueva si está por vencer).
    func freshAccessToken() async -> String? {
        if accessToken == nil || Date() > accessExp.addingTimeInterval(-30) { _ = await refresh() }
        return accessToken
    }

    func logout() async {
        let generation = requestGeneration
        if accessToken != nil { _ = try? await raw(AuthRoutes.logout, method: "POST", json: [:]) }
        guard generation == requestGeneration else { return }
        clearCredentials()
    }

    func clearCredentials() {
        invalidateRequests()
        accessToken = nil
        accessExp = .distantPast
        secrets.set(nil)
    }

    private func signedOut() {
        clearCredentials()
        onSignedOut?()
    }
}

/// Tiempo extra para terminar algo corto si iOS manda la app (o la extensión) a segundo plano a mitad de camino.
/// `performExpiringActivity` sirve en la app y en extensiones (UIApplication.shared no existe en estas).
enum ExpiringActivity {
    static func begin(_ reason: String) -> () -> Void {
        let done = DispatchSemaphore(value: 0)
        ProcessInfo.processInfo.performExpiringActivity(withReason: reason) { expired in
            // expired = false: se nos da tiempo mientras este bloque no vuelva. true: el sistema lo retira; nada que hacer.
            if !expired { _ = done.wait(timeout: .now() + 25) }
        }
        return { done.signal() }
    }
}
