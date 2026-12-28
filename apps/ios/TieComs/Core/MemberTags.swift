import Foundation

/// Rol de cada persona en un grupo, con sus propias palabras («Líder de proyecto», «Cuentas por pagar»), como la
/// etiqueta de miembro de WhatsApp (CH125). Lo ven todos los del grupo y no da permisos: para eso está quien administra.
/// Llega con la conversación (`memberTags`). Si el servidor no lo manda, la app no muestra nada de esto.
enum MemberTags {
    /// Largo máximo, contado como el servidor (por carácter Unicode).
    static let maxLength = 40

    /// Lo mismo que guarda el servidor: una línea, sin marcas invisibles y a lo sumo 40 caracteres. Vacío = sin rol.
    static func clean(_ raw: String?) -> String? {
        guard let raw else { return nil }
        var out = String.UnicodeScalarView()
        for s in raw.precomposedStringWithCanonicalMapping.unicodeScalars {
            switch s.value {
            case 0x2028, 0x2029: out.append(" ")
            case 0x200B, 0x200E, 0x200F, 0x202A...0x202E, 0x2060, 0x2066...0x2069, 0xFEFF: continue
            default: out.append(s.properties.generalCategory == .control ? " " : s)
            }
        }
        let line = String(out).split(whereSeparator: \.isWhitespace).joined(separator: " ")
        let cut = String(String.UnicodeScalarView(line.unicodeScalars.prefix(maxLength))).trimmingCharacters(in: .whitespaces)
        return cut.isEmpty ? nil : cut
    }

    /// Lo que cabe todavía (se avisa cuando quedan pocos).
    static func left(_ text: String) -> Int { maxLength - text.unicodeScalars.count }

    static func of(_ c: ConversationDTO?, _ userId: String) -> String? {
        c?.memberTags?[userId].flatMap { $0.isEmpty ? nil : $0 }
    }

    /// Lo que va junto al nombre en cada mensaje, además de la institución: el rol que escogió aquí. Si no ha puesto ninguno y
    /// en el grupo hay gente de varias empresas, su cargo: ahí hace falta saber quién es quién sin abrir la ficha. Entre
    /// colegas no, que ya se conocen (`tagsShown` de la web).
    static func shown(_ d: BootstrapDTO, _ c: ConversationDTO, _ p: PersonDTO?) -> String? {
        guard let p else { return nil }
        if let own = of(c, p.id) { return own }
        guard c.kind != .direct, !GroupAdmins.isBot(p), let job = clean(p.title), c.memberIds.contains(p.id) else { return nil }
        let several = c.memberIds.contains { id in d.person(id: id).map { !GroupAdmins.isBot($0) && $0.orgId != p.orgId } ?? false }
        return several ? job : nil
    }

    /// El propio siempre; el de los demás, quien administra el grupo. En un directo no hay roles.
    static func canEdit(_ c: ConversationDTO?, userId: String, me: String) -> Bool {
        guard let c, c.kind != .direct, c.memberTags != nil, c.memberIds.contains(userId) else { return false }
        return userId == me || c.canManage
    }

    /// Ideas de un toque: su cargo y su área del perfil y, después, las de siempre. Sin repetir ni ofrecer la que ya está.
    static func ideas(_ p: PersonDTO, common: String, current: String) -> [String] {
        var out: [String] = []
        for x in [p.title, p.area].compactMap({ $0 }) + common.split(separator: "|").map(String.init) {
            let t = x.trimmingCharacters(in: .whitespaces)
            guard !t.isEmpty, t.unicodeScalars.count <= maxLength, t != current, !out.contains(t) else { continue }
            out.append(t)
        }
        return Array(out.prefix(5))
    }
}

/// Participantes de una misma empresa.
struct MemberGroup: Identifiable, Equatable {
    var org: OrganizationDTO?
    var people: [PersonDTO]
    var id: String { org?.id ?? "" }
}

/// La lista de participantes: por empresa (la mía primero, las demás por nombre y al final quienes no tienen). En cada
/// una yo de primero, luego quienes administran y después por nombre; los bots al final.
enum GroupMembers {
    private static func fold(_ s: String) -> String { s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }

    /// `query` busca en nombre, rol, cargo, área y empresa, sin tildes.
    static func sections(_ d: BootstrapDTO, _ c: ConversationDTO, query: String = "") -> [MemberGroup] {
        let words = fold(query).split(whereSeparator: \.isWhitespace).map(String.init)
        let orgs = Dictionary(d.organizations.filter { $0.personId == nil }.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var groups: [String: MemberGroup] = [:]
        for id in c.memberIds {
            guard let p = Naming.person(d, id) else { continue }
            let org = p.orgId.flatMap { orgs[$0] }
            if !words.isEmpty {
                let text = fold([p.name, MemberTags.of(c, id), p.title, p.area, org?.name, p.company].compactMap { $0 }.joined(separator: " "))
                guard words.allSatisfy(text.contains) else { continue }
            }
            groups[org?.id ?? "", default: MemberGroup(org: org, people: [])].people.append(p)
        }
        func rank(_ p: PersonDTO) -> Int {
            p.id == d.me.id ? 0 : GroupAdmins.isBot(p) ? 3 : GroupAdmins.isAdmin(c, p.id) ? 1 : 2
        }
        func before(_ a: String, _ b: String) -> Bool { a.localizedStandardCompare(b) == .orderedAscending }
        let mine = d.me.primaryOrgId
        return groups.values.map { g in
            var g = g
            g.people.sort { rank($0) != rank($1) ? rank($0) < rank($1) : before($0.name, $1.name) }
            return g
        }.sorted { a, b in
            let am = a.org != nil && a.org?.id == mine, bm = b.org != nil && b.org?.id == mine
            if am != bm { return am }
            if (a.org == nil) != (b.org == nil) { return b.org == nil }
            return before(a.org?.name ?? "", b.org?.name ?? "")
        }
    }
}

extension AppStore {
    struct MemberTagsResult: Decodable {
        var memberTags: [String: String]
        init(from d: Decoder) throws { memberTags = (try container(d)).v("memberTags", [:]) }
    }

    /// Guarda (o quita, con texto vacío) el rol de alguien en un grupo. Los demás lo reciben por `members.changed`.
    func setMemberTag(_ conversationId: String, userId: String, tag: String?) async throws {
        let stamp = sessionStamp
        let r: MemberTagsResult = try await api.request("/conversations/\(conversationId)/members/\(userId)/tag", method: "PUT",
                                                        json: ["tag": MemberTags.clean(tag).map { $0 as Any } ?? NSNull()])
        try requireSession(stamp)
        patchMeta(conversationId) { $0.memberTags = r.memberTags }
    }
}
