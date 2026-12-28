import Foundation

// Grupos, relaciones, DMs e invitaciones (docs/GRUPOS.md): las mismas reglas en web, iOS y Android.
//
//   Empresa (organización)
//     └── Grupo (conversación group/internal dentro de un espacio)
//           └── Asuntos abiertos

// MARK: - Dónde va cada espacio

/// Una empresa con la que trabajo y los espacios donde se crean sus grupos («Nuevo grupo» e «Invitar»).
struct Relation: Identifiable {
    /// id de la empresa, o «pending:<nombre>» si aún no entra.
    var id: String
    /// nil: aún no entra (solo se conoce el nombre que alguien escribió).
    var org: OrganizationDTO?
    var name: String
    var pending: Bool { org == nil }
    var workspaces: [WorkspaceDTO]
}

extension Naming {
    /// De quién es un espacio desde mi punto de vista (regla exacta de docs/GRUPOS.md).
    enum Placement: Equatable {
        /// De mi empresa.
        case mine(orgId: String)
        /// De la relación con otra empresa.
        case relation(orgId: String)
        /// De una relación cuya empresa aún no entra: `counterpartName`.
        case pending(name: String)
        /// De una comunidad: junta gente de varias empresas y no es una relación con ninguna.
        case community(id: String, name: String)
        /// De la empresa anfitriona, donde soy invitado.
        case guest(orgId: String)

        /// La clave de su tarjeta en Grupos.
        var companyKey: String {
            switch self {
            case .mine(let id), .relation(let id), .guest(let id): return id
            case .pending(let name): return "pending:" + name.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
            case .community(let id, _): return "community:" + id
            }
        }
    }

    static func myOrgIds(_ d: BootstrapDTO) -> Set<String> { Set(d.organizations.filter { $0.myRole != nil }.map(\.id)) }

    static func placement(_ d: BootstrapDTO, _ w: WorkspaceDTO, myOrgs: Set<String>? = nil) -> Placement {
        if w.isCommunity { return .community(id: w.id, name: w.name) }
        if w.myRole == "guest" { return .guest(orgId: w.owningOrgId) }
        let mine = myOrgs ?? myOrgIds(d)
        if let other = w.organizationIds.first(where: { !mine.contains($0) }) { return .relation(orgId: other) }
        if let name = w.counterpartName?.trimmingCharacters(in: .whitespaces), !name.isEmpty { return .pending(name: name) }
        return .mine(orgId: w.owningOrgId)
    }

    /// Empresa con la que se nombra un espacio (la misma de su tarjeta): anfitriona si soy tercero, la otra empresa de
    /// la relación, `counterpartName` si aún no entra, o la mía.
    static func companyName(_ d: BootstrapDTO, _ w: WorkspaceDTO) -> String? {
        switch placement(d, w) {
        case .mine(let id): return org(d, id)?.name
        case .relation(let id), .guest(let id): return d.organization(id: id)?.name
        case .pending(let name), .community(_, let name): return name
        }
    }

    /// Título de los avisos (notificaciones locales, sugerencias de compartir): «Empresa - Grupo» para las
    /// conversaciones de un espacio, igual que el push del servidor; el título normal en directos y chats grupales.
    /// Manda quién está adentro, como en la lista: con dos empresas o más, «Los Andes + Rosario - Comité».
    static func notificationTitle(_ d: BootstrapDTO, _ c: ConversationDTO) -> String {
        let name = title(d, c)
        guard let wid = c.workspaceId, !c.kind.isChat, let w = d.workspaces.first(where: { $0.id == wid }) else { return name }
        let inside = w.community == nil ? Companies.of(d, c, in: w, mine: myOrgIds(d)).map(\.name) : []
        let company = (inside.isEmpty ? companyName(d, w) : Companies.names(inside))?.trimmingCharacters(in: .whitespaces) ?? ""
        return company.isEmpty ? name : "\(company) - \(name)"
    }

    /// Mi espacio casa de una empresa (si ya existe).
    static func orgHome(_ d: BootstrapDTO, orgId: String) -> WorkspaceDTO? {
        d.workspaces.first { $0.isOrgHome && $0.owningOrgId == orgId && $0.myRole != "guest" }
    }

    /// ¿Soy tercero (guest) en el espacio de esta conversación? Los terceros no crean asuntos ni grupos.
    static func isGuest(_ d: BootstrapDTO, _ c: ConversationDTO) -> Bool {
        guard let wid = c.workspaceId else { return false }
        return d.workspaces.first { $0.id == wid }?.myRole == "guest"
    }

    /// Mis empresas en el orden en que se ven: la principal primero.
    static func myOrgsOrdered(_ d: BootstrapDTO) -> [OrganizationDTO] {
        let mine = d.organizations.filter { $0.myRole != nil }
        return mine.filter { $0.id == d.me.primaryOrgId } + mine.filter { $0.id != d.me.primaryOrgId }
    }

    /// Relaciones donde puedo crear grupos (las existentes y las pendientes), para «Nuevo grupo».
    static func relations(_ d: BootstrapDTO) -> [Relation] {
        let mine = myOrgIds(d)
        var map: [String: Relation] = [:]
        for w in d.workspaces {
            let p = placement(d, w, myOrgs: mine), key = p.companyKey
            switch p {
            case .relation(let id): let org = d.organization(id: id); map[key, default: Relation(id: key, org: org, name: org?.name ?? w.name, workspaces: [])].workspaces.append(w)
            // Dos veces el mismo nombre: queda como se escribió la primera.
            case .pending(let name): map[key, default: Relation(id: key, org: nil, name: name, workspaces: [])].workspaces.append(w)
            case .mine, .community, .guest: continue
            }
        }
        return map.values
            .map { var r = $0; r.workspaces.sort { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }; return r }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
    }

    /// Empresa para la línea pequeña bajo el nombre: nil si no hay o si el nombre ya empieza por ella
    /// («Xertify - Xertiflow» no repite «Xertify»). Sin tildes ni mayúsculas.
    static func companyBelow(company: String?, title: String) -> String? {
        let co = (company ?? "").trimmingCharacters(in: .whitespaces)
        guard !co.isEmpty else { return nil }
        let fold: (String) -> String = { $0.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
        return fold(title.trimmingCharacters(in: .whitespaces)).hasPrefix(fold(co)) ? nil : co
    }

    // MARK: DMs

    /// DMs: directos y chats grupales, incluidos los sidechats, en el orden de Inicio (compareConversations).
    /// Los hilos de un directo o chat grupal no se listan: lo suyo se suma en su fila. Lo archivado solo sale al buscar.
    static func dmChats(_ d: BootstrapDTO, query: String = "") -> [InboxChat] {
        let fold: (String) -> String = { $0.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
        let q = fold(query.trimmingCharacters(in: .whitespaces))
        let ix = ReadTree.Index(d)
        return d.conversations.filter { !isGroupRow($0) && !ix.isNested($0) && (!$0.archived || !q.isEmpty) }
            .filter { c in
                guard !q.isEmpty else { return true }
                // «Tú» (notas para ti) sale con mi nombre o «tú», «yo», «notas»… (searchChats de la web). Mi nombre
                // no cuenta en los demás chats: estoy en todos.
                if GG.isSelf(d, c) { return SelfSearch.matches(d, folded: q) }
                return ([title(d, c), subtitle(d, c)] + c.memberIds.filter { $0 != d.me.id }.compactMap { person(d, $0)?.name })
                    .contains { fold($0).contains(q) }
            }
            .map(ix.chat)
            .sorted { HomeOrder.before($0.sum, $1.sum) }
    }
    static func dms(_ d: BootstrapDTO, query: String = "") -> [ConversationDTO] { dmChats(d, query: query).map(\.conv) }

    /// Título de un sidechat en DMs, donde ya lleva su burbuja: sin el prefijo «Sidechat · » / «Consulta · ».
    static func sideRowTitle(_ d: BootstrapDTO, _ c: ConversationDTO) -> String {
        let t = title(d, c)
        guard isSide(c) else { return t }
        let stripped = t.replacingOccurrences(of: #"^(Sidechat|Consulta)\s*·\s*"#, with: "", options: [.regularExpression, .caseInsensitive])
        return stripped.isEmpty ? t : stripped
    }

    /// Origen visible de un sidechat («desde #Nombre del grupo»).
    static func sideOrigin(_ d: BootstrapDTO, _ c: ConversationDTO) -> ConversationDTO? {
        guard isSide(c), let p = c.parentId else { return nil }
        return d.conversations.first { $0.id == p }
    }

}

// MARK: - Bandeja: vista y separadores (1.6.4)

/// Cómo se ven los grupos: «Recientes» (todos en una lista, en el orden de la bandeja) o «Por empresa» (una tarjeta por
/// empresa). Se recuerda en este dispositivo, con los nombres de antes: Lista y Árbol.
enum GroupsViewMode: String, CaseIterable, Identifiable {
    case list, tree
    var id: String { rawValue }
    var labelKey: String { self == .list ? "gh.recent" : "gh.byCompany" }
    static let key = "groupsView"
    static func load(_ defaults: UserDefaults = .standard) -> GroupsViewMode { GroupsViewMode(rawValue: defaults.string(forKey: key) ?? "") ?? .list }
    static func save(_ m: GroupsViewMode, _ defaults: UserDefaults = .standard) { defaults.set(m.rawValue, forKey: key) }
}

/// Separadores discretos de las listas planas (Recientes de Grupos y DMs): Fijados · Sin leer · Recientes.
enum InboxBucket: String, CaseIterable, Identifiable {
    case pinned, unread, recent
    var id: String { rawValue }
    var labelKey: String { "inbox.\(rawValue)" }

    static func of(_ c: ConversationDTO) -> InboxBucket {
        if c.pinnedAt != nil { return .pinned }
        return c.unreadMentions > 0 || HomeOrder.pending(c) > 0 ? .unread : .recent
    }

    /// Parte una lista ya ordenada en bloques; los bloques vacíos no salen. `conv`: la fila con lo de sus hilos sumado.
    static func split<T>(_ list: [T], conv: (T) -> ConversationDTO) -> [(bucket: InboxBucket, items: [T])] {
        var map: [InboxBucket: [T]] = [:]
        for x in list { map[of(conv(x)), default: []].append(x) }
        return allCases.compactMap { b in map[b].flatMap { $0.isEmpty ? nil : (b, $0) } }
    }
}

// MARK: - Códigos de invitación

/// Código corto de invitación (K7QM-4XPA): 8 caracteres sin los que se confunden (0/O, 1/I/L), igual que el API.
enum InviteCode {
    static let alphabet = Set("ABCDEFGHJKMNPQRSTUVWXYZ23456789")

    /// Lo que la persona escribió (minúsculas, espacios, sin guion) → "K7QM4XPA", o nil si no parece un código.
    static func normalize(_ raw: String) -> String? {
        let s = raw.uppercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) }
        return s.count == 8 && s.allSatisfy(alphabet.contains) ? s : nil
    }

    /// "K7QM-4XPA" (nil si no es un código).
    static func format(_ raw: String) -> String? {
        normalize(raw).map { "\($0.prefix(4))-\($0.suffix(4))" }
    }

    /// Mientras se escribe: mayúsculas, solo letras y números y el guion tras el cuarto carácter.
    static func typing(_ raw: String) -> String {
        let s = String(raw.uppercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) }.prefix(8))
        return s.count > 4 ? "\(s.prefix(4))-\(s.dropFirst(4))" : s
    }

    /// Código escrito o enlace pegado (…/invite/<token>): lo que se manda a /invitations/{…}.
    static func lookupKey(_ raw: String) -> String? {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let r = t.range(of: "/invite/") {
            let token = t[r.upperBound...].split(whereSeparator: { "?#/ ".contains($0) }).first.map(String.init) ?? ""
            return token.isEmpty ? nil : token
        }
        return format(t)
    }
}

/// Correos de «Invitar de fuera»: separados por coma, punto y coma o espacios.
enum InviteEmails {
    static func parse(_ raw: String) -> (valid: [String], invalid: [String]) {
        var valid: [String] = [], invalid: [String] = []
        for part in raw.split(whereSeparator: { $0 == "," || $0 == ";" || $0.isWhitespace }) {
            let e = part.trimmingCharacters(in: CharacterSet(charactersIn: "<>\"'")).lowercased()
            guard !e.isEmpty else { continue }
            if e.range(of: #"^[^@\s]+@[^@\s]+\.[^@\s]+$"#, options: .regularExpression) != nil {
                if !valid.contains(e) { valid.append(e) }
            } else { invalid.append(e) }
        }
        return (valid, invalid)
    }
}

// MARK: - DTOs

/// Respuesta de POST /groups.
struct CreateGroupResultDTO: Decodable, Sendable {
    var workspaceId: String
    var conversationId: String
    var invited: Int
    /// Con shareLink: el enlace y el código para compartir.
    var inviteUrl: String?
    var inviteCode: String?
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        workspaceId = c.v("workspaceId", "")
        conversationId = c.v("conversationId", "")
        invited = c.int("invited")
        inviteUrl = c.o("inviteUrl")
        inviteCode = c.o("inviteCode")
    }
}

/// Respuesta de crear una invitación: `url` para compartir y, sin correo, `code` para escribir en la app.
struct InvitationCreatedDTO: Decodable, Sendable {
    var id: String
    var token: String
    var url: String
    var code: String?
    var expiresAt: String
    var emailSent: Bool
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        id = c.v("id", "")
        token = c.v("token", "")
        url = c.v("url", "")
        code = c.o("code")
        expiresAt = c.v("expiresAt", "")
        emailSent = c.v("emailSent", false)
    }
}

/// Supervisión: un grupo donde participa gente de mi empresa.
struct OversightGroupDTO: Decodable, Identifiable, Sendable {
    var conversationId: String
    var name: String?
    var kind: String
    var workspaceId: String
    var workspaceName: String
    var owningOrgId: String
    var organizationIds: [String]
    var memberCount: Int
    var myOrgMemberIds: [String]
    var lastMessageAt: String?
    var iAmMember: Bool
    var id: String { conversationId }
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        conversationId = try c.decode(String.self, forKey: AnyKey("conversationId"))
        name = c.o("name")
        kind = c.v("kind", "group")
        workspaceId = c.v("workspaceId", "")
        workspaceName = c.v("workspaceName", "")
        owningOrgId = c.v("owningOrgId", "")
        organizationIds = c.v("organizationIds", [])
        memberCount = c.int("memberCount")
        myOrgMemberIds = c.v("myOrgMemberIds", [])
        lastMessageAt = c.o("lastMessageAt")
        iAmMember = c.v("iAmMember", false)
    }
}

struct OversightDTO: Decodable, Sendable {
    var orgId: String
    var groups: [OversightGroupDTO]
    init(from decoder: Decoder) throws {
        let c = try container(decoder)
        orgId = c.v("orgId", "")
        groups = c.lossyArray("groups")
    }
}

// MARK: - API

/// Destino del «+» de Grupos (POST /groups).
enum GroupTarget: Equatable {
    /// Grupo interno de mi empresa (espacio casa; el API lo crea si falta).
    case org(orgId: String?)
    /// Grupo dentro de una relación existente.
    case workspace(String)
    /// Relación nueva con otra empresa.
    case company(name: String, orgId: String?)

    var json: [String: Any] {
        var j: [String: Any]
        switch self {
        case .org(let id): j = ["kind": "org"]; if let id { j["orgId"] = id }
        case .workspace(let id): j = ["kind": "workspace", "workspaceId": id]
        case .company(let name, let id): j = ["kind": "company", "companyName": name.trimmingCharacters(in: .whitespaces)]; if let id { j["orgId"] = id }
        }
        return j
    }
}

extension AppStore {
    /// El «+» de Grupos. Recarga el snapshot para que el grupo ya esté en la lista al abrirlo.
    func createGroup(name: String, target: GroupTarget, memberIds: [String], inviteEmails: [String], inviteRole: String, shareLink: Bool) async throws -> CreateGroupResultDTO {
        let body: [String: Any] = ["name": String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120)), "target": target.json,
                                   "memberIds": memberIds, "inviteEmails": inviteEmails, "inviteRole": inviteRole,
                                   "shareLink": shareLink, "lang": L10n.lang]
        let r: CreateGroupResultDTO = try await api.request("/groups", method: "POST", json: body)
        try await loadBootstrap()
        return r
    }

    /// Invitación a un espacio (y sus grupos): por correo, o sin correo como enlace y código para varias personas.
    func createInvitation(workspaceId: String, conversationIds: [String], email: String?, role: String) async throws -> InvitationCreatedDTO {
        var body: [String: Any] = ["role": role, "conversationIds": conversationIds, "history": "all", "lang": L10n.lang]
        if let email { body["email"] = email } else { body["multiUse"] = true; body["expiresInDays"] = 14 }
        return try await api.request("/workspaces/\(workspaceId)/invitations", method: "POST", json: body)
    }

    /// Invitar a mi empresa por correo (owner/admin).
    func createOrgInvitation(orgId: String, email: String) async throws {
        try await api.requestData("/organizations/\(orgId)/invitations", method: "POST", json: ["email": email, "role": "member", "lang": L10n.lang])
    }

    struct ArchiveResult: Decodable {
        var archived: Bool; var workspaceArchived: Bool
        init(from d: Decoder) throws { let c = try container(d); archived = c.v("archived", false); workspaceArchived = c.v("workspaceArchived", false) }
    }

    /// Archivar grupo (canManage): sale de la lista de todos; si era el último de un espacio que no es casa, el espacio también.
    @discardableResult
    func archiveGroup(_ conversationId: String) async throws -> ArchiveResult {
        let r: ArchiveResult = try await api.request("/conversations/\(conversationId)/archive", method: "POST", json: [:])
        homePath.removeAll { $0 == .conversation(conversationId) || $0 == .details(conversationId) }
        try await loadBootstrap()
        return r
    }

    func loadOversight(orgId: String) async throws -> OversightDTO {
        try await api.request("/organizations/\(orgId)/oversight")
    }

    /// Lectura de supervisión: mensajes de un grupo donde no soy miembro (no pasa por la caché de conversaciones).
    func readOnlyMessages(_ conversationId: String, before: Int? = nil) async throws -> MessagesPage {
        try await api.request("/conversations/\(conversationId)/messages?limit=50" + (before.map { "&before=\($0)" } ?? ""))
    }

    /// Asuntos abiertos de mi alcance (bajo cada grupo del árbol). Al iniciar y cuando cambia el alcance.
    func loadOpenIssues() async {
        guard status == .ready else { return }
        _ = try? await loadIssues(open: true)
    }

    func isGuest(_ conversationId: String) -> Bool {
        guard let d = data, let c = meta(conversationId) else { return false }
        return Naming.isGuest(d, c)
    }
}

// MARK: - Admins de grupo (docs/ADMINS-INTEGRACIONES.md §1)

/// Qué se puede hacer sobre un participante desde Información del grupo › Participantes.
/// El API aplica las reglas; aquí solo se oculta lo que no se puede.
enum GroupMemberAction: String, CaseIterable, Identifiable, Sendable {
    case makeAdmin, removeAdmin, removeMember, stepDown
    var id: String { rawValue }
    var labelKey: String { "admin.action.\(rawValue)" }
    var confirmKey: String { "admin.confirm.\(rawValue)" }
    var systemImage: String {
        switch self {
        case .makeAdmin: return "star"
        case .removeAdmin: return "star.slash"
        case .removeMember: return "person.badge.minus"
        case .stepDown: return "star.slash"
        }
    }
    var isDestructive: Bool { self != .makeAdmin }
}

enum GroupAdmins {
    /// Solo estos tipos tienen admins (el API manda `adminIds` solo en ellos).
    static func hasAdmins(_ c: ConversationDTO) -> Bool { c.kind == .group || c.kind == .internal || c.kind == .multi }

    static func isBot(_ p: PersonDTO) -> Bool { p.kind == "agent" }

    static func isAdmin(_ c: ConversationDTO, _ userId: String) -> Bool { hasAdmins(c) && (c.adminIds?.contains(userId) ?? false) }

    /// Acciones del menú de un participante, en el orden en que se muestran.
    /// - Sin `adminIds` (servidor anterior) no se ofrecen nombrar/quitar admin: el endpoint no existe.
    /// - A quien creó el grupo no se le quita el admin ni se le saca; terceros y bots no son admins; a un bot no se le saca.
    static func actions(_ c: ConversationDTO, person p: PersonDTO, me: String) -> [GroupMemberAction] {
        guard hasAdmins(c) else { return [] }
        let supported = c.adminIds != nil
        let creator = c.createdBy != nil && c.createdBy == p.id
        let admin = isAdmin(c, p.id)
        if p.id == me {
            return supported && admin && !creator ? [.stepDown] : []
        }
        guard c.canManage else { return [] }
        var out: [GroupMemberAction] = []
        if supported && !admin && !p.guest && !isBot(p) { out.append(.makeAdmin) }
        if supported && admin && !creator { out.append(.removeAdmin) }
        if !creator && !isBot(p) { out.append(.removeMember) }
        return out
    }

    /// Etiqueta junto al nombre: «Bot» para agentes, «Admin» si está en `adminIds`.
    static func badgeKey(_ c: ConversationDTO, person p: PersonDTO) -> String? {
        if isBot(p) { return "admin.badge.bot" }
        if isAdmin(c, p.id) { return "admin.badge.admin" }
        return nil
    }
}
