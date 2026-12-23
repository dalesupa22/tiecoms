import Foundation

// Viralidad entre empresas (CH102, docs/VIRALIDAD-EMPRESAS.md). Reglas puras, sin vistas, iguales a la web
// (apps/web/src/company-setup.ts) y a Android:
//  - «Configura tu empresa»: la guía para la empresa invitada (sumar a su equipo, más grupos, otra empresa).
//  - Las tarjetas de bienvenida: «member.joined» con `company` y «group.created» con `with`.
// Los avisos son compatibles hacia atrás: sin esos campos se ven como la línea de siempre.

/// La guía «Configura tu empresa» de una relación que otra empresa abrió con la mía.
struct CompanySetup: Equatable, Identifiable, Sendable {
    enum StepKey: String, Sendable, CaseIterable { case team, group, company }
    struct Step: Equatable, Sendable { var key: StepKey; var done: Bool }

    var workspaceId: String
    /// Mi empresa dentro de la relación.
    var orgId: String
    var orgName: String
    /// La empresa que me invitó (la dueña del espacio).
    var hostOrgId: String
    var hostName: String
    /// El grupo por donde entré (el más antiguo de la relación donde estoy), para invitar a mi gente ahí.
    var conversationId: String?
    /// Puedo renombrar mi empresa (owner/admin de la empresa).
    var canRename: Bool
    var steps: [Step]
    var doneCount: Int

    var id: String { workspaceId }
    /// El siguiente paso pendiente (su botón va resaltado).
    var next: StepKey? { steps.first { !$0.done }?.key }
    var progress: Double { steps.isEmpty ? 0 : Double(doneCount) / Double(steps.count) }
}

enum CompanySetups {
    /// Mis empresas (donde tengo rol).
    static func myOrgIds(_ d: BootstrapDTO) -> Set<String> { Set(d.organizations.filter { $0.myRole != nil }.map(\.id)) }

    /// Mi empresa dentro de un espacio: la mía entre las del espacio (la principal si hay dos). Tercero: ninguna.
    /// Igual que `myOrgIn` de la web (add-invite.ts).
    static func myOrgIn(_ d: BootstrapDTO, _ ws: WorkspaceDTO) -> String? {
        guard ws.myRole != "guest" else { return nil }
        let mine = myOrgIds(d)
        let here = (ws.organizationIds + [ws.owningOrgId]).filter(mine.contains)
        return here.first { $0 == d.me.primaryOrgId } ?? here.first
    }

    /// Una guía por relación que **otra** empresa abrió con la mía, mientras falte algún paso. Cada paso se marca solo
    /// con lo que ya está en el bootstrap. `only`: solo ese espacio (la tarjeta de un grupo se evalúa con cada mensaje).
    static func all(_ d: BootstrapDTO, only: String? = nil) -> [CompanySetup] {
        let mine = myOrgIds(d)
        // Empresa de cada persona (un tercero no cuenta). Yo me resuelvo por espacio: mi empresa es la de la relación.
        var peopleOrg: [String: String?] = [:]
        for p in d.people { peopleOrg[p.id] = p.guest ? nil : p.orgId }
        peopleOrg[d.me.id] = .some(nil)
        var out: [CompanySetup] = []
        for w in d.workspaces where only == nil || w.id == only {
            // Solo relaciones (ni la casa de la empresa ni donde soy tercero) que abrió otra empresa.
            guard !w.isOrgHome, !w.isCommunity, w.myRole != "guest", !mine.contains(w.owningOrgId) else { continue }
            guard let orgId = myOrgIn(d, w) else { continue }
            let org = d.organizations.first { $0.id == orgId }
            // Entré a mi nombre: no hay empresa que configurar.
            if org?.personId != nil { continue }
            let host = d.organizations.first { $0.id == w.owningOrgId }
            func orgOf(_ id: String?) -> String? {
                guard let id else { return nil }
                if id == d.me.id { return orgId }
                return peopleOrg[id] ?? nil
            }
            // 1. Mi equipo: alguien más de mi empresa ya está en la relación.
            let team = w.memberIds.contains { $0 != d.me.id && (peopleOrg[$0] ?? nil) == orgId }
            // 2. Un grupo que armó alguien de mi empresa en esta relación (yo cuento).
            let convs = d.conversations.filter { $0.workspaceId == w.id && ($0.kind == .group || $0.kind == .internal) }
            let group = convs.contains { orgOf($0.createdBy) == orgId }
            // 3. Otra empresa: mi empresa ya abrió una relación propia (con alguien más).
            let company = d.workspaces.contains { x in
                x.owningOrgId == orgId && !x.isOrgHome
                    && ((x.counterpartName?.isEmpty == false) || x.organizationIds.contains { $0 != orgId })
            }
            let steps: [CompanySetup.Step] = [.init(key: .team, done: team), .init(key: .group, done: group), .init(key: .company, done: company)]
            let doneCount = steps.filter(\.done).count
            if doneCount == steps.count { continue }
            let entry = convs.first { $0.kind == .group && $0.memberIds.contains(d.me.id) }
            out.append(CompanySetup(workspaceId: w.id, orgId: orgId, orgName: org?.name ?? "", hostOrgId: w.owningOrgId,
                                    hostName: host?.name ?? w.name, conversationId: entry?.id, canRename: org?.canAdmin == true,
                                    steps: steps, doneCount: doneCount))
        }
        return out
    }

    /// La guía de una relación concreta (para la tarjeta dentro del grupo).
    static func setup(_ d: BootstrapDTO, workspaceId: String?) -> CompanySetup? {
        guard let workspaceId else { return nil }
        return all(d, only: workspaceId).first
    }

    // MARK: «Ahora no» (se oculta en este dispositivo, por espacio)

    static let hiddenKey = "chaggu.setup.hidden"

    static func hidden(_ defaults: UserDefaults = .standard) -> Set<String> {
        Set(defaults.stringArray(forKey: hiddenKey) ?? [])
    }

    static func hide(_ workspaceId: String, defaults: UserDefaults = .standard) {
        var list = defaults.stringArray(forKey: hiddenKey) ?? []
        list.removeAll { $0 == workspaceId }
        list.append(workspaceId)
        defaults.set(Array(list.suffix(50)), forKey: hiddenKey)
    }
}

// MARK: - Tarjetas de bienvenida en el chat

enum WelcomeCards {
    /// «member.joined» con `company`: llegó la primera persona de otra empresa a la relación.
    struct Company: Equatable, Sendable {
        var name: String?
        var company: String
        var companyId: String?
        var host: String?
    }

    /// «group.created» con `with`: se abrió un grupo con una empresa nueva.
    struct Group: Equatable, Sendable {
        var name: String?
        var with: String
    }

    private static func text(_ p: [String: Any], _ key: String) -> String? {
        guard let s = (p[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else { return nil }
        return s
    }

    static func company(_ p: [String: Any]?) -> Company? {
        guard let p, (p["k"] as? String) == "member.joined", let company = text(p, "company") else { return nil }
        return Company(name: text(p, "name"), company: company, companyId: text(p, "companyId"), host: text(p, "host"))
    }

    static func group(_ p: [String: Any]?) -> Group? {
        guard let p, (p["k"] as? String) == "group.created", let with = text(p, "with") else { return nil }
        return Group(name: text(p, "name"), with: with)
    }

    static func company(_ m: MessageDTO) -> Company? { company(m.systemPayload) }
    static func group(_ m: MessageDTO) -> Group? { group(m.systemPayload) }

    /// Primer nombre para el saludo («Saludar a Danna»).
    static func firstName(_ name: String) -> String {
        name.split(separator: " ").first.map(String.init) ?? name
    }
}

// MARK: - Renombrar mi empresa

/// Respuesta de PUT /organizations/:id/name.
struct OrgRenameDTO: Decodable, Sendable {
    var name: String
    var mark: String?
}

extension APIClient {
    /// PUT /organizations/:id/name `{ name }` (2–120). Solo owner/admin de la empresa.
    func renameOrganization(_ orgId: String, name: String) async throws -> OrgRenameDTO {
        try await request("/organizations/\(orgId)/name", method: "PUT", json: ["name": name])
    }
}

extension AppStore {
    /// Cambia el nombre de mi empresa y recarga el snapshot (marca y nombre en toda la app).
    func renameOrganization(_ orgId: String, name: String) async throws {
        let n = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
        _ = try await api.renameOrganization(orgId, name: n)
        try await loadBootstrap()
    }
}

// MARK: - Renombrar un grupo

/// Respuesta de PUT /conversations/:id/name.
struct ConversationRenameDTO: Decodable, Sendable {
    var name: String
}

extension APIClient {
    /// PUT /conversations/:id/name `{ name }` (2–120). Mismas reglas que la foto del grupo; deja el aviso «group.renamed».
    func renameConversation(_ conversationId: String, name: String) async throws -> ConversationRenameDTO {
        try await request("/conversations/\(conversationId)/name", method: "PUT", json: ["name": name])
    }
}

extension AppStore {
    /// Nombre limpio como lo guarda el servidor (espacios repetidos a uno, máx. 120), o nil si es muy corto.
    nonisolated static func cleanGroupName(_ raw: String) -> String? {
        let n = raw.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return n.count >= 2 ? String(n.prefix(120)) : nil
    }

    /// Cambia el nombre del grupo y recarga el snapshot.
    func renameConversation(_ conversationId: String, name: String) async throws {
        guard let n = Self.cleanGroupName(name) else { return }
        let r = try await api.renameConversation(conversationId, name: n)
        patchMeta(conversationId) { $0.name = r.name }
        try? await loadBootstrap()
    }
}

// MARK: - Ficha de persona

enum PersonProfile {
    /// Grupos e internos donde estamos los dos (la ficha los lista como «Grupos en común»).
    static func commonGroups(_ d: BootstrapDTO, personId: String) -> [ConversationDTO] {
        guard personId != d.me.id else { return [] }
        return d.conversations.filter { c in
            (c.kind == .group || c.kind == .internal) && c.memberIds.contains(personId) && c.memberIds.contains(d.me.id)
        }
    }

    /// Hora local de la persona (solo si comparte su zona horaria en `sleep.tz`).
    static func localTime(_ p: PersonDTO, now: Date = Date(), locale: Locale = L10n.locale) -> String? {
        guard let id = p.sleep?.tz, let tz = TimeZone(identifier: id) else { return nil }
        let f = DateFormatter()
        f.locale = locale
        f.timeZone = tz
        f.dateStyle = .none
        f.timeStyle = .short
        return f.string(from: now)
    }
}

// MARK: - Cerrar la sesión de una persona de mi empresa (admins)

/// Respuesta de POST /organizations/:orgId/members/:userId/sign-out.
struct SignOutMemberDTO: Decodable, Sendable {
    var sessions: Int
    init(from decoder: Decoder) throws { sessions = (try container(decoder)).int("sessions") }
}

extension APIClient {
    /// POST /organizations/:orgId/members/:userId/sign-out `{ reason }` (≤ 300). 403 si su rol no es menor que el mío,
    /// 404 si no está en mi empresa, 400 conmigo mismo. Cierra todas sus sesiones (celular, web y escritorio).
    func signOutMember(orgId: String, userId: String, reason: String?) async throws -> SignOutMemberDTO {
        let r = reason.map { String($0.trimmingCharacters(in: .whitespacesAndNewlines).prefix(300)) }.flatMap { $0.isEmpty ? nil : $0 }
        return try await request("/organizations/\(orgId)/members/\(userId)/sign-out", method: "POST",
                                 json: ["reason": r.map { $0 as Any } ?? NSNull()])
    }
}

extension AppStore {
    /// Cierra la sesión de la persona en todos sus dispositivos; devuelve cuántas sesiones se cerraron.
    func signOutMember(orgId: String, userId: String, reason: String?) async throws -> Int {
        try await api.signOutMember(orgId: orgId, userId: userId, reason: reason).sessions
    }
}

extension PersonProfile {
    /// «Seguridad» en la ficha: otra persona humana, no invitada, de una empresa donde soy owner o admin.
    /// El servidor hace la verificación real (rol menor que el mío). Devuelve la empresa a usar.
    static func signOutOrg(_ d: BootstrapDTO, _ p: PersonDTO) -> String? {
        guard p.id != d.me.id, p.kind == "human", !p.guest, let org = p.orgId,
              d.organizations.first(where: { $0.id == org })?.canAdmin == true else { return nil }
        return org
    }
}
