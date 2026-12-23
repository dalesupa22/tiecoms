import Foundation

/// Enlaces que abre la app: https://{app.,www.,}chaggu.com/..., los viejos de tiecoms.com y chaggu://...
/// (también se entiende tiecoms://..., aunque la app ya no registra ese esquema).
enum DeepLink: Equatable, Hashable {
    case conversation(String, seq: Int? = nil)
    case workspace(String)
    case invite(String)
    case signup(orgToken: String?)
    case issues
    case issue(String, conversationId: String?)
    case agenda
    case trazo
    case whatsapp
    case share(text: String?)
    /// /llamada/<token>: entrar a una llamada como invitado, con o sin sesión (docs/LLAMADAS.md › Invitados por enlace).
    case guestCall(String)
    /// chaggu://handoff/<id>: lo que dejó la extensión Compartir (crear tarea, firmar) en el App Group (1.7.15).
    case handoff(String)

    static let hosts: Set<String> = ["app.chaggu.com", "chaggu.com", "www.chaggu.com",
                                     // Dominio anterior de la marca: los enlaces ya compartidos siguen abriendo la app.
                                     "app.tiecoms.com", "tiecoms.com", "www.tiecoms.com"]

    /// Esquema propio (registrado en Info.plist) y el de la app anterior.
    static let customSchemes: Set<String> = ["chaggu", "tiecoms"]

    /// ?m=<seq> en /c/<id>: saltar a ese mensaje.
    static func messageSeq(_ url: URL) -> Int? {
        guard let value = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "m" })?.value,
              value.allSatisfy({ $0.isASCII && $0.isNumber }), let seq = Int(value), seq > 0 else { return nil }
        return seq
    }

    /// Solo las rutas que la app puede resolver por completo desde una burbuja.
    static func fromChat(_ url: URL) -> DeepLink? {
        guard url.scheme?.lowercased() == "https", url.user == nil, url.password == nil,
              url.port == nil || url.port == 443, let link = parse(url) else { return nil }
        let count = url.pathComponents.filter { $0 != "/" }.count
        switch link {
        case .conversation, .workspace, .guestCall: return count == 2 ? link : nil
        case .invite(let token): return count == 2 && validCallToken(token) ? link : nil
        case .issue(_, let chat): return count == (chat == nil ? 1 : 2) ? link : nil
        default: return nil
        }
    }

    /// Algunos escritorios copiaban el origen local de Tauri. Se reconstruyen únicamente los destinos compartibles.
    static func repairDesktopLink(_ url: URL) -> URL? {
        let scheme = url.scheme?.lowercased(), host = url.host?.lowercased()
        guard (scheme == "tauri" && host == "localhost") ||
              ((scheme == "http" || scheme == "https") && host == "tauri.localhost") else { return url }
        guard url.user == nil, url.password == nil, url.port == nil, url.fragment == nil,
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.percentEncodedPath.range(of: #"^/(?:[cw]/[A-Za-z0-9-]{1,64}|asuntos)$"#, options: .regularExpression) != nil else { return nil }
        let base = AppConfig.defaultAPI + parts.percentEncodedPath
        if parts.query == nil { return parts.path == "/asuntos" ? nil : URL(string: base) }
        guard parts.queryItems?.count == 1 else { return nil }
        if parts.path.hasPrefix("/c/"), let seq = messageSeq(url) { return URL(string: base + "?m=\(seq)") }
        guard !parts.path.hasPrefix("/w/"), let item = parts.queryItems?.first, item.name == "issue",
              let id = item.value, valid(id) else { return nil }
        return URL(string: base + "?issue=\(id)")
    }

    static func parse(_ url: URL) -> DeepLink? {
        guard let scheme = url.scheme?.lowercased() else { return nil }
        var parts: [String]
        if customSchemes.contains(scheme) {
            // El host `auth` está reservado para el callback de SSO.
            if url.host?.lowercased() == "auth" { return nil }
            // chaggu://c/<id> → host "c", ruta "/<id>". También se acepta chaggu:///c/<id>.
            parts = (url.host.map { [$0] } ?? []) + url.pathComponents.filter { $0 != "/" }
        } else if scheme == "https" || scheme == "http" {
            guard let host = url.host?.lowercased(), hosts.contains(host) else { return nil }
            parts = url.pathComponents.filter { $0 != "/" }
        } else { return nil }
        parts = parts.filter { !$0.isEmpty }
        guard let head = parts.first?.lowercased() else { return nil }
        let arg = parts.count > 1 ? parts[1].removingPercentEncoding ?? parts[1] : nil
        if ["c", "asuntos", "issues"].contains(head),
           let item = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "issue" }) {
            guard let id = item.value, valid(id) else { return nil }
            if head == "c" {
                guard parts.count == 2, let arg, valid(arg) else { return nil }
                return .issue(id, conversationId: arg)
            }
            return parts.count == 1 ? .issue(id, conversationId: nil) : nil
        }
        switch head {
        case "c": return arg.flatMap { valid($0) ? .conversation($0, seq: messageSeq(url)) : nil }
        case "w": return arg.flatMap { valid($0) ? .workspace($0) : nil }
        case "invite": return arg.flatMap { $0.count <= 300 ? .invite($0) : nil }
        case "asuntos", "issues": return .issues
        case "agenda": return .agenda
        case "trazo": return .trazo
        case "whatsapp": return .whatsapp
        case "llamada": return arg.flatMap { validCallToken($0) ? .guestCall($0) : nil }
        case "handoff": return customSchemes.contains(scheme) ? arg.flatMap { valid($0) ? .handoff($0) : nil } : nil
        case "share":
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            let text = ["title", "text", "url"].compactMap { k in items.first(where: { $0.name == k })?.value }.filter { !$0.isEmpty }.joined(separator: "\n")
            return .share(text: text.isEmpty ? nil : text)
        case "signup":
            let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            if let org = items.first(where: { $0.name == "org" })?.value, !org.isEmpty { return .signup(orgToken: org) }
            // «Crear cuenta» en la web de una invitación: `next` dice cuál, y sin ella el servidor no lo deja entrar.
            if let next = items.first(where: { $0.name == "next" })?.value, next.hasPrefix("/invite/") {
                let token = next.dropFirst("/invite/".count).prefix { !"/?#".contains($0) }
                if !token.isEmpty, token.count <= 300 { return .invite(token.removingPercentEncoding ?? String(token)) }
            }
            return .signup(orgToken: nil)
        default: return nil
        }
    }

    /// Token del enlace de llamada (base64url en el servidor). Uno que no exista lo rechaza el API con 404.
    static func validCallToken(_ t: String) -> Bool {
        (1...128).contains(t.count) && t.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }
    }

    private static func valid(_ id: String) -> Bool {
        !id.isEmpty && id.count <= 64 && id.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" }
    }
}
