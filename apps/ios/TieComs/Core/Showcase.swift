import Foundation

// La vitrina (CH125 · packages/contracts/src/showcase.ts y showcase.ts de la web): con qué se presenta una empresa o una
// comunidad. Portada, página web y redes, lo que ofrece, fotos, a quién escribirle y los papeles para contratar. Todo es
// opcional: un servidor anterior no manda nada de esto y cada pantalla sale con lo que ya se sabía.

/// Una foto ya subida. Su dirección es relativa al servidor, como la de los logos (/api/v1/avatars/<id>).
struct ShowPhotoDTO: Decodable, Identifiable, Hashable, Sendable {
    let id: String
    let url: String
    var caption: String?
    init(id: String, url: String, caption: String? = nil) { self.id = id; self.url = url; self.caption = caption }
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        url = try c.decode(String.self, forKey: AnyKey("url"))
        id = c.v("id", url)
        caption = filled(c.o("caption"))
    }
}

/// Un producto, un servicio o un beneficio.
struct OrgOfferDTO: Decodable, Hashable, Sendable {
    var icon: String
    var name: String
    var desc: String?
    var tag: String?
    /// Dónde leer más.
    var url: String?
    var photo: ShowPhotoDTO?
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        name = try c.decode(String.self, forKey: AnyKey("name"))
        icon = filled(c.o("icon")) ?? "•"
        desc = filled(c.o("desc")); tag = filled(c.o("tag")); url = filled(c.o("url"))
        photo = c.o("photo")
    }
}

/// A quién escribirle según el tema: «Soporte», «Pagos». Se le puede escribir aunque no compartamos un grupo.
struct OrgContactDTO: Decodable, Identifiable, Hashable, Sendable {
    let userId: String
    var name: String
    var avatarUrl: String?
    var title: String?
    var topic: String
    var id: String { userId + "|" + topic }
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        userId = try c.decode(String.self, forKey: AnyKey("userId"))
        name = c.v("name", ""); topic = c.v("topic", "")
        avatarUrl = c.o("avatarUrl"); title = filled(c.o("title"))
    }
}

extension [OrgContactDTO] {
    /// A quién le llega «Me interesa»: quien atiende ventas, si lo dice su tema; si no, el primero de la lista.
    var seller: OrgContactDTO? { first { $0.topic.plain.range(of: "venta|comerc|sale|negoci|client", options: .regularExpression) != nil } ?? first }
}

extension String {
    /// En minúsculas y sin tildes, para buscar.
    var plain: String { folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
}

// MARK: - Papeles

struct OrgDocumentDTO: Decodable, Identifiable, Hashable, Sendable {
    /// rut · existence: cámara de comercio · bank: certificación bancaria · brochure: portafolio.
    enum Kind: String, Sendable { case rut, existence, bank, brochure, other }
    let id: String
    var kind: Kind
    var name: String
    var type: String
    var size: Int
    /// De cuándo es, «AAAA-MM-DD».
    var issuedOn: String?
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        id = try c.decode(String.self, forKey: AnyKey("id"))
        kind = Kind(rawValue: c.v("kind", "")) ?? .other
        name = c.v("name", ""); type = c.v("type", ""); size = c.int("size")
        issuedOn = c.o("issuedOn")
    }

    /// Muchas empresas piden una cámara de comercio de menos de 30 días para contratar.
    static let freshDays = 30

    /// Cuántos días tiene, contados por fecha; nil si nadie dijo de cuándo es.
    func days(_ now: Date = .now, in zone: TimeZone = .current) -> Int? {
        var cal = Calendar(identifier: .gregorian); cal.timeZone = zone
        let p = (issuedOn ?? "").split(separator: "-").compactMap { Int($0) }
        guard p.count == 3, let from = cal.date(from: DateComponents(year: p[0], month: p[1], day: p[2])) else { return nil }
        return max(0, cal.dateComponents([.day], from: from, to: cal.startOfDay(for: now)).day ?? 0)
    }
    func isOld(_ now: Date = .now) -> Bool { kind == .existence && (days(now) ?? 0) > Self.freshDays }

    static func age(_ days: Int?) -> String? {
        guard let days else { return nil }
        return days == 0 ? L("sw.paperToday") : days == 1 ? L("sw.paperDay") : days < 60 ? L("sw.paperDays", ["n": days])
            : days < 366 ? L("sw.paperMonths", ["n": Int((Double(days) / 30.4).rounded())]) : L("sw.paperYears")
    }
    /// «Certificación bancaria · De hace 19 días». El tipo sobra si el nombre ya lo dice.
    func about(_ now: Date = .now) -> String? {
        let kind = L("sw.paper.\(kind.rawValue)")
        return filled([name.plain.contains(kind.plain) ? nil : kind, Self.age(days(now))].compactMap { $0 }.joined(separator: " · "))
    }
}

/// GET /organizations/:id/documents/:documentId. El enlace dura cinco minutos.
struct OrgDocumentLinkDTO: Decodable, Sendable {
    var url: String
    var name: String
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        url = try c.decode(String.self, forKey: AnyKey("url")); name = c.v("name", "")
    }
}

// MARK: - Página web y redes

enum SocialNet: String, CaseIterable, Sendable {
    case linkedin, instagram, facebook, x, youtube, tiktok, whatsapp, web
    private var hosts: [String] {
        switch self {
        case .linkedin: ["linkedin.com"]
        case .instagram: ["instagram.com"]
        case .facebook: ["facebook.com", "fb.com", "fb.me"]
        case .x: ["x.com", "twitter.com"]
        case .youtube: ["youtube.com", "youtu.be"]
        case .tiktok: ["tiktok.com"]
        case .whatsapp: ["wa.me", "whatsapp.com"]
        case .web: []
        }
    }
    /// De qué red es una dirección, por su dominio.
    init(host: String) {
        let h = host.lowercased()
        self = Self.allCases.first { $0.hosts.contains { h == $0 || h.hasSuffix("." + $0) } } ?? .web
    }
    var name: String {
        switch self {
        case .linkedin: "LinkedIn"
        case .instagram: "Instagram"
        case .facebook: "Facebook"
        case .x: "X"
        case .youtube: "YouTube"
        case .tiktok: "TikTok"
        case .whatsapp: "WhatsApp"
        case .web: ""
        }
    }
}

/// Una dirección que alguien escribió, con o sin https. Lo que no es de internet no se abre.
struct WebLink: Identifiable, Hashable, Sendable {
    let url: URL
    var id: String { url.absoluteString }
    init?(_ text: String?) {
        guard let text = filled(text) else { return nil }
        let whole = text.range(of: #"^[a-z][a-z\d+.-]*:"#, options: [.regularExpression, .caseInsensitive]) != nil ? text : "https://" + text
        guard let url = URL(string: whole), ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host()?.isEmpty == false else { return nil }
        self.url = url
    }
    var net: SocialNet { SocialNet(host: url.host() ?? "") }
    /// «empresa.com/carreras»: sin https, sin www y sin la barra del final.
    var label: String {
        let host = (url.host(percentEncoded: false) ?? "").replacingOccurrences(of: #"^www\."#, with: "", options: [.regularExpression, .caseInsensitive])
        let path = url.path(percentEncoded: false)
        return host + (path.hasSuffix("/") ? String(path.dropLast()) : path)
    }
    /// Cómo se dice el botón de una red: «LinkedIn de Los Andes». Cualquier otro enlace, por su dirección.
    func spoken(of name: String) -> String { net == .web ? label : L("sw.netOf", ["net": net.name, "name": name]) }
}

// MARK: - Lo que comparten una empresa y una comunidad

protocol Showcase {
    var cover: ShowPhotoDTO? { get }
    var website: String? { get }
    var links: [String] { get }
    var offers: [OrgOfferDTO] { get }
    var gallery: [ShowPhotoDTO] { get }
}
extension Showcase {
    var site: WebLink? { WebLink(website) }
    /// Sus redes, sin repetir y sin lo que no es una dirección de internet.
    var nets: [WebLink] { links.compactMap { WebLink($0) }.reduce(into: []) { if !$0.contains($1) { $0.append($1) } } }
}

/// `show` de GET /communities/:id.
struct CommunityShowDTO: Decodable, Equatable, Sendable, Showcase {
    var cover: ShowPhotoDTO?
    var website: String?
    var links: [String]
    var offers: [OrgOfferDTO]
    var gallery: [ShowPhotoDTO]
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        cover = c.o("cover"); website = filled(c.o("website")); links = c.v("links", [])
        offers = c.lossyArray("offers"); gallery = c.lossyArray("gallery")
    }
}

/// Lo que le falta al perfil de una empresa, en el orden en que más ayuda.
enum ShowGap: String, CaseIterable, Sendable { case cover, logo, about, website, offers, contacts, papers }

extension OrgProfileDTO {
    var gaps: [ShowGap] {
        ShowGap.allCases.filter {
            switch $0 {
            case .cover: cover == nil
            case .logo: logoUrl == nil
            case .about: tagline == nil || description == nil
            case .website: website == nil
            case .offers: offers.isEmpty
            case .contacts: contacts.isEmpty
            case .papers: documents.isEmpty
            }
        }
    }
}

// MARK: - El directorio de una comunidad

/// GET /communities/:id/companies: el perfil de cada empresa, sin su descripción ni sus fotos, y cuánta gente suya está ahí.
struct CommunityCompanyDTO: Decodable, Identifiable, Equatable, Sendable {
    var profile: OrgProfileDTO
    /// Su logo o sus letras.
    var org: OrganizationDTO
    var people: Int
    var id: String { profile.id }
    init(from decoder: Decoder) throws {
        profile = try OrgProfileDTO(from: decoder)
        org = try OrganizationDTO(from: decoder)
        people = try container(decoder).int("people")
    }
}

/// Una empresa del directorio. `hits`: lo que ofrece y calza con lo buscado.
struct Firm: Identifiable, Equatable, Sendable {
    var company: CommunityCompanyDTO
    var hits: [OrgOfferDTO] = []
    var id: String { company.id }

    /// Por nombre, por a qué se dedica o por lo que ofrece. Quien ofrece lo buscado va primero.
    static func find(_ all: [CommunityCompanyDTO], _ q: String) -> [Firm] {
        let words = q.plain.split(whereSeparator: \.isWhitespace)
        func has(_ parts: [String?]) -> Bool { let s = parts.compactMap { $0 }.joined(separator: " ").plain; return words.allSatisfy { s.contains($0) } }
        func byName(_ a: Firm, _ b: Firm) -> Bool { a.company.profile.name.localizedCaseInsensitiveCompare(b.company.profile.name) == .orderedAscending }
        guard !words.isEmpty else { return all.map { Firm(company: $0) }.sorted(by: byName) }
        return all.compactMap { c -> Firm? in
            let p = c.profile, hits = p.offers.filter { has([$0.name, $0.desc, $0.tag]) }
            return hits.isEmpty && !has([p.name, p.tagline, p.industry, p.city] + p.offers.map(\.name)) ? nil : Firm(company: c, hits: hits)
        }
        .sorted { a, b in a.hits.isEmpty == b.hits.isEmpty ? byName(a, b) : !a.hits.isEmpty }
    }
}

// MARK: - Pedirlo

extension AppStore {
    /// Las empresas de una comunidad. De paso queda lo que cada una cuenta de sí misma: su perfil abre ya lleno.
    func loadDirectory(_ id: String) async throws {
        struct Answer: Decodable { var companies: [CommunityCompanyDTO]; init(from d: Decoder) throws { companies = try container(d).lossyArray("companies") } }
        let stamp = sessionStamp, r: Answer = try await api.request("/communities/\(id)/companies")
        try requireSession(stamp)
        if directories[id] != r.companies { directories[id] = r.companies }
        // La mía no: aquí llega incompleta y parecería que le falta lo que ya tiene.
        for c in r.companies where orgProfiles[c.id] == nil && data?.organization(id: c.id)?.myRole == nil { orgProfiles[c.id] = c.profile }
    }

    /// Un papel de una empresa, en un archivo temporal que se borra al cerrarlo. Se pide sin credenciales (el enlace ya trae
    /// su permiso) y nada queda en la caché.
    func openPaper(_ doc: OrgDocumentDTO, of org: String) async throws -> URL {
        let stamp = sessionStamp, link: OrgDocumentLinkDTO = try await api.request("/organizations/\(org)/documents/\(doc.id)")
        try requireSession(stamp)
        guard let from = MediaURL.absolute(link.url), ["http", "https"].contains(from.scheme?.lowercased() ?? "") else { throw ApiRequestError(status: 0, code: "not_found", message: L("att.loadFailed")) }
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        let (temp, response) = try await session.download(from: from)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else { throw ApiRequestError(status: 0, code: "not_found", message: L("att.loadFailed")) }
        try requireSession(stamp)
        let name = (filled(link.name) ?? doc.name).replacingOccurrences(of: "/", with: "-")
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("papeles-" + UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appendingPathComponent(["", ".", ".."].contains(name) ? "documento" : name)
        try FileManager.default.moveItem(at: temp, to: file)
        return file
    }
    static func closePaper(_ file: URL) { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
    /// Los papeles que quedaron porque la app se cerró con uno abierto.
    static func clearPapers() {
        let tmp = FileManager.default.temporaryDirectory
        for f in (try? FileManager.default.contentsOfDirectory(at: tmp, includingPropertiesForKeys: nil)) ?? [] where f.lastPathComponent.hasPrefix("papeles-") {
            try? FileManager.default.removeItem(at: f)
        }
    }

    // MARK: Dejar un mensaje escrito

    /// Deja un mensaje listo en la caja de ese chat y lo abre. No se envía solo.
    func openChat(_ id: String, writing text: String) {
        prefills[id] = text
        openChat(id)
    }
    /// Lo que estaba esperando en la caja de ese chat, después de lo que ya hubiera escrito.
    func takePrefill(_ id: String, after draft: String) -> String? {
        guard let text = prefills.removeValue(forKey: id) else { return nil }
        let before = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        return before.isEmpty ? text : before + "\n" + text
    }
}
