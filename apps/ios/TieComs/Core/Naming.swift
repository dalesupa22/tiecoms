import Foundation

/// Selectores sobre el snapshot (mismas reglas que apps/web/src/ui.tsx).
enum Naming {
    /// La empresa de alguien. Lo que está a nombre de una persona (`personId`) no lo es: donde se dice de qué empresa es cada
    /// quien, ahí no sale nada. Quien necesite ese espacio propio usa `d.organization(id:)`.
    static func org(_ d: BootstrapDTO, _ id: String?) -> OrganizationDTO? {
        guard let id else { return nil }
        return PerfCounters.measure("naming.org") { d.organization(id: id).flatMap { $0.personId == nil ? $0 : nil } }
    }

    static func person(_ d: BootstrapDTO, _ id: String?) -> PersonDTO? {
        guard let id else { return nil }
        if let p = PerfCounters.measure("naming.person", { d.person(id: id) }) { return p }
        // gg (docs/GG-CHAT.md): si el servidor aún no lo manda en people, igual se ve como «gg».
        if id == GG.id { return PersonDTO(id: GG.id, name: "gg", kind: "agent") }
        return nil
    }

    /// La otra persona del directo; en «Tú» (solo yo), yo.
    static func otherInDirect(_ d: BootstrapDTO, _ c: ConversationDTO) -> PersonDTO? {
        if GG.isSelf(d, c) { return person(d, d.me.id) ?? PersonDTO(id: d.me.id, name: d.me.name, kind: "human", avatarUrl: d.me.avatarUrl) }
        return person(d, c.memberIds.first { $0 != d.me.id })
    }

    /// `group` usa `name`; `internal` igual (con candado en la interfaz); `direct` = la otra persona.
    static func title(_ d: BootstrapDTO, _ c: ConversationDTO) -> String {
        switch c.kind {
        case .direct:
            // El directo conmigo mismo se llama «Tú» (docs/GG-CHAT.md).
            if GG.isSelf(d, c) { return L("self.title") }
            return otherInDirect(d, c)?.name ?? L("chat.aDirect")
        case .internal:
            // Nombre por defecto del sistema: se muestra en el idioma de quien lee.
            if c.name == "Equipo interno" { return L("conv.defaultInternal") }
            return c.name ?? L("conv.defaultInternal")
        case .group: return c.name ?? L("chat.aConversation")
        case .multi:
            // Sidechats viejos «Consulta · …» se muestran con el nombre nuevo «Sidechat · …».
            if isSide(c), let n = c.name, n.hasPrefix("Consulta · ") { return L("side.defaultName", ["excerpt": String(n.dropFirst("Consulta · ".count))]) }
            if let n = c.name, !n.isEmpty { return n }
            return multiTitle(d, c)
        }
    }

    /// Chat grupal sin nombre: primeros nombres de los demás («Mateo, Ana, Laura y 2 más»).
    static func multiTitle(_ d: BootstrapDTO, _ c: ConversationDTO) -> String {
        let names = c.memberIds.filter { $0 != d.me.id }.compactMap { person(d, $0)?.name.split(separator: " ").first.map(String.init) }
        if names.isEmpty { return L("chat.groupChat") }
        if names.count > 3 { return names.prefix(3).joined(separator: ", ") + " " + L("chat.andMore", ["n": names.count - 3]) }
        return names.joined(separator: ", ")
    }

    /// Personas del chat distintas de mí (para avatares apilados).
    static func others(_ d: BootstrapDTO, _ c: ConversationDTO) -> [PersonDTO] {
        c.memberIds.filter { $0 != d.me.id }.compactMap { person(d, $0) }
    }

    /// Empresas que participan en la conversación (por sus miembros).
    static func companies(_ d: BootstrapDTO, _ c: ConversationDTO) -> [OrganizationDTO] {
        var seen = Set<String>()
        var out: [OrganizationDTO] = []
        for id in c.memberIds {
            guard let p = person(d, id), let oid = p.orgId, !seen.contains(oid), let o = org(d, oid) else { continue }
            seen.insert(oid)
            out.append(o)
        }
        if out.isEmpty, let ws = d.workspaces.first(where: { $0.id == c.workspaceId }) {
            out = ws.organizationIds.compactMap { org(d, $0) }
        }
        return out
    }

    static func subtitle(_ d: BootstrapDTO, _ c: ConversationDTO) -> String {
        if c.kind == .direct {
            guard let other = otherInDirect(d, c) else { return "" }
            return [other.title, org(d, other.orgId)?.name ?? (other.guest ? L("common.guest") : nil)].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
        }
        if c.kind == .multi {
            let orgs = companies(d, c).prefix(3).map(\.name).joined(separator: ", ")
            return [L("chat.groupChat"), orgs].filter { !$0.isEmpty }.joined(separator: " · ")
        }
        return companies(d, c).map(\.name).joined(separator: " · ")
    }

    /// «cargo · área» de una persona (vacío si no tiene ninguno).
    static func roleLine(_ p: PersonDTO) -> String {
        [p.title, p.area].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    struct OrgGroup: Identifiable {
        /// id de la empresa, "_guests" para los terceros o "_alone" para quien está a su nombre.
        var id: String
        var org: OrganizationDTO?
        var isMine: Bool
        var people: [PersonDTO]
        var name: String { org?.name ?? L(id == "_alone" ? "common.ownName" : "common.guests") }
        fileprivate var last: Int { id == "_guests" ? 1 : id == "_alone" ? 2 : 0 }
    }

    /// Personas para un chat nuevo: solo humanas, sin mí ni `exclude`, filtradas por nombre, cargo, área o empresa,
    /// agrupadas: primero mi empresa, luego las demás por nombre y al final los terceros (como PeoplePicker de la web).
    /// `includeMe` («Mensaje nuevo», peopleByOrg de apps/web/src/quick-search.ts): yo voy primero en mi equipo («Tú»,
    /// notas para ti) sin búsqueda, o si lo escrito me nombra (mi nombre o «tú», «yo», «notas»…).
    static func peopleByOrg(_ d: BootstrapDTO, query: String, exclude: Set<String> = [], includeMe: Bool = false) -> [OrgGroup] {
        let fold: (String) -> String = { $0.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
        let q = fold(query.trimmingCharacters(in: .whitespaces))
        let me = includeMe && !exclude.contains(d.me.id) && (q.isEmpty || SelfSearch.matches(d, folded: q)) ? [SelfSearch.mePerson(d)] : []
        let people = me + d.people.filter { $0.kind == "human" && $0.id != d.me.id && !exclude.contains($0.id) }
            .filter { p in q.isEmpty || [p.name, p.title, p.area, org(d, p.orgId)?.name].compactMap { $0 }.contains { fold($0).contains(q) } }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
        var groups: [String: [PersonDTO]] = [:]
        for p in people { groups[p.orgId.flatMap { org(d, $0) == nil ? nil : $0 } ?? (p.guest || p.id == d.me.id ? "_guests" : "_alone"), default: []].append(p) }
        let mine = d.me.primaryOrgId
        return groups.map { OrgGroup(id: $0.key, org: org(d, $0.key), isMine: $0.key == mine, people: $0.value) }
            .sorted { a, b in
                if a.isMine != b.isMine { return a.isMine }
                if a.last != b.last { return a.last < b.last }
                return (a.org?.name ?? "").localizedCaseInsensitiveCompare(b.org?.name ?? "") == .orderedAscending
            }
    }

    /// Quién firma un mensaje (authorOf de la web): su alias si lo escribió en anónimo o la persona; nil si ya no está.
    static func author(_ d: BootstrapDTO, _ m: MessageDTO) -> String? { m.anon?.shown ?? person(d, m.authorId)?.name }

    /// En corto: el primer nombre de una persona y el alias completo («Zorro azul» no es «Zorro»).
    static func authorShort(_ d: BootstrapDTO, _ h: HumanPreview) -> String? {
        h.anon?.shown ?? person(d, h.authorId)?.name.split(separator: " ").first.map(String.init)
    }

    /// Su nombre y, si es una persona, su empresa: lo que va encima de la burbuja.
    static func authorLine(_ d: BootstrapDTO, _ m: MessageDTO) -> (name: String, org: String?) {
        if let a = m.anon { return (a.shown, nil) }
        guard let p = person(d, m.authorId) else { return (L("chat.formerParticipant"), nil) }
        return (p.name, org(d, p.orgId)?.name ?? (p.guest ? L("common.guest") : nil))
    }

    struct Section: Identifiable {
        var id: String
        var title: String
        var workspace: WorkspaceDTO?
        var conversations: [ConversationDTO]
    }

    /// Inicio: por espacio (grupos e internos); directos y chats grupales juntos al final.
    static func sections(_ d: BootstrapDTO, filterWorkspace: String?, query: String) -> [Section] {
        let q = query.trimmingCharacters(in: .whitespaces).folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
        func matches(_ c: ConversationDTO) -> Bool {
            guard !q.isEmpty else { return true }
            var hay = [title(d, c), subtitle(d, c)]
            if let ws = d.workspaces.first(where: { $0.id == c.workspaceId }) { hay.append(ws.name) }
            hay += c.memberIds.compactMap { person(d, $0)?.name }
            return hay.contains { $0.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).contains(q) }
        }
        let byActivity: (ConversationDTO, ConversationDTO) -> Bool = { ($0.lastMessageAt ?? "") > ($1.lastMessageAt ?? "") }
        var out: [Section] = []
        // Fijadas arriba (preferencia personal), fuera de su espacio.
        let pinned = d.conversations.filter { $0.pinnedAt != nil && (filterWorkspace == nil || $0.workspaceId == filterWorkspace) && matches($0) }
            .sorted { ($0.pinnedAt ?? "") < ($1.pinnedAt ?? "") }
        let pinnedIds = Set(pinned.map(\.id))
        if !pinned.isEmpty { out.append(Section(id: "_pinned", title: L("side.pinned"), workspace: nil, conversations: pinned)) }
        let workspaces = d.workspaces
            .filter { filterWorkspace == nil || $0.id == filterWorkspace }
            .sorted { a, b in
                if (a.pinnedAt != nil) != (b.pinnedAt != nil) { return a.pinnedAt != nil }
                let la = d.conversations.filter { $0.workspaceId == a.id }.compactMap(\.lastMessageAt).max() ?? a.createdAt
                let lb = d.conversations.filter { $0.workspaceId == b.id }.compactMap(\.lastMessageAt).max() ?? b.createdAt
                return la > lb
            }
        for ws in workspaces {
            let convs = d.conversations.filter { $0.workspaceId == ws.id && !$0.kind.isChat && !pinnedIds.contains($0.id) && matches($0) }.sorted(by: byActivity)
            if !convs.isEmpty { out.append(Section(id: ws.id, title: ws.name, workspace: ws, conversations: convs)) }
        }
        if filterWorkspace == nil {
            let wsIds = Set(d.workspaces.map(\.id))
            let orphans = d.conversations.filter { c in !c.kind.isChat && !pinnedIds.contains(c.id) && !(c.workspaceId.map(wsIds.contains) ?? false) && matches(c) }
            if !orphans.isEmpty { out.append(Section(id: "_other", title: L("home.other"), workspace: nil, conversations: orphans.sorted(by: byActivity))) }
            let directs = d.conversations.filter { $0.kind.isChat && !pinnedIds.contains($0.id) && matches($0) }.sorted(by: byActivity)
            if !directs.isEmpty { out.append(Section(id: "_directs", title: L("home.directs"), workspace: nil, conversations: directs)) }
        }
        return out
    }

    static func initials(_ name: String) -> String {
        let parts = name.split(whereSeparator: \.isWhitespace)
        let a = parts.first?.first.map(String.init) ?? ""
        let b = parts.count > 1 ? parts.last?.first.map(String.init) ?? "" : ""
        return (a + b).uppercased()
    }
}

// MARK: - Jerarquía de Inicio: Empresa → Espacio → Conversaciones (→ laterales) y Chats
// Misma agrupación que la barra lateral de la web (apps/web/src/screens/Shell.tsx):
// cada espacio va con su empresa "contraparte" (counterpartOrg) y dentro sus conversaciones.

struct HomeTree {
    struct ConvNode: Identifiable { var conv: ConversationDTO; var sides: [ConversationDTO]; var id: String { conv.id } }
    struct WsNode: Identifiable { var ws: WorkspaceDTO; var convs: [ConvNode]; var id: String { ws.id } }
    struct CompanyNode: Identifiable { var id: String; var org: OrganizationDTO?; var workspaces: [WsNode] }
    var pinned: [ConversationDTO] = []
    var companies: [CompanyNode] = []
    var chats: [ConvNode] = []

    var isEmpty: Bool { pinned.isEmpty && companies.isEmpty && chats.isEmpty }
    /// Firma del orden: cuando cambia (llega un mensaje y la fila sube) la lista se anima.
    var orderSignature: [String] {
        companies.flatMap { [$0.id] + $0.workspaces.flatMap { [$0.id] + $0.convs.map(\.id) } } + chats.map(\.id)
    }
}

extension Naming {
    /// Empresa "contraparte" de un espacio desde mi punto de vista (counterpartOrg de la web).
    static func counterpartOrg(_ d: BootstrapDTO, _ ws: WorkspaceDTO) -> OrganizationDTO? {
        let mine = Set(d.organizations.filter { $0.myRole != nil }.map(\.id))
        let other = ws.organizationIds.first { !mine.contains($0) }
        return other.map { d.organization(id: $0) } ?? org(d, ws.owningOrgId)
    }

    /// Conversación lateral (consulta privada que cuelga de un mensaje).
    static func isSide(_ c: ConversationDTO) -> Bool { c.deriveKind == "side" }

    /// Filas de la pestaña Grupos: conversaciones de un espacio con kind group o internal (los sidechats van a DMs).
    static func isGroupRow(_ c: ConversationDTO) -> Bool { !c.kind.isChat && !isSide(c) }

    /// Hilo con los del chat (derivada same/internal/directive): no va en el árbol de Grupos, vive en la barra de su chat.
    static func isThread(_ c: ConversationDTO) -> Bool { c.parentId != nil && !isSide(c) && ["same", "internal", "directive"].contains(c.deriveKind ?? "") }

    /// «Empresa · Espacio» para la cabecera del chat (nil fuera de un espacio).
    static func route(_ d: BootstrapDTO, _ c: ConversationDTO) -> String? {
        guard let ws = d.workspaces.first(where: { $0.id == c.workspaceId }) else { return nil }
        guard let org = counterpartOrg(d, ws) else { return ws.name }
        return L("home.path", ["org": org.name, "space": ws.name])
    }

    /// Lo último que se dijo, con quién lo dijo («Tú: …», «Beto: …»); en un directo solo aclara lo mío.
    static func rowPreview(_ d: BootstrapDTO, _ c: ConversationDTO) -> String? {
        guard let text = L10n.listPreview(c) else { return nil }
        guard let h = c.lastHumanPreview, h.authorId != nil else { return text }
        let who = h.authorId == d.me.id ? L("common.youShort") : c.kind == .direct ? nil : authorShort(d, h)
        return who.map { "\($0): \(text)" } ?? text
    }

    static func unreadCount(_ list: [ConversationDTO]) -> Int { list.reduce(0) { $0 + ($1.isMuted ? 0 : $1.unread) } }

    static func homeTree(_ d: BootstrapDTO, query: String = "", filterWorkspace: String? = nil, tab: HomeFilter = .all) -> HomeTree {
        let fold: (String) -> String = { $0.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
        let q = fold(query.trimmingCharacters(in: .whitespaces))
        func matches(_ c: ConversationDTO) -> Bool {
            guard !q.isEmpty else { return true }
            var hay = [title(d, c), subtitle(d, c)]
            if let ws = d.workspaces.first(where: { $0.id == c.workspaceId }) { hay.append(ws.name); if let o = counterpartOrg(d, ws) { hay.append(o.name) } }
            hay += c.memberIds.compactMap { person(d, $0)?.name }
            return hay.contains { fold($0).contains(q) }
        }
        let visible = Set(d.conversations.map(\.id))
        // Laterales cuyo origen veo: cuelgan de él; si no, van con los chats.
        let sides = d.conversations.filter { isSide($0) && $0.parentId.map(visible.contains) == true }
        let sideIds = Set(sides.map(\.id))
        func sidesOf(_ id: String) -> [ConversationDTO] {
            sides.filter { $0.parentId == id }.sorted { ($0.lastMessageAt ?? "") > ($1.lastMessageAt ?? "") }
        }
        let ix = ReadTree.Index(d)
        func node(_ c: ConversationDTO) -> HomeTree.ConvNode? {
            let s = sidesOf(c.id).filter { matches($0) && tab.includes($0) }
            // En «Laterales» el origen se muestra solo como contexto de sus laterales.
            let selfOK = matches(c) && tab.includes(c, tree: ix.pending(c)) && tab != .sides
            guard selfOK || !s.isEmpty else { return nil }
            return HomeTree.ConvNode(conv: c, sides: s)
        }
        var tree = HomeTree()
        if filterWorkspace == nil && tab == .all {
            tree.pinned = d.conversations.filter { $0.pinnedAt != nil && !sideIds.contains($0.id) && matches($0) }.sorted { ($0.pinnedAt ?? "") < ($1.pinnedAt ?? "") }
        }
        var order: [String] = []
        var byOrg: [String: HomeTree.CompanyNode] = [:]
        for ws in d.workspaces where filterWorkspace == nil || ws.id == filterWorkspace {
            let convs = d.conversations.filter { $0.workspaceId == ws.id && $0.kind != .direct && $0.kind != .multi && !sideIds.contains($0.id) }
                .sorted(by: HomeOrder.before)
                .compactMap(node)
            let wsMatches = !q.isEmpty && fold(ws.name).contains(q)
            if convs.isEmpty && (tab != .all || !(q.isEmpty || wsMatches)) { continue }
            let o = counterpartOrg(d, ws)
            let key = o?.id ?? "none"
            if byOrg[key] == nil { order.append(key); byOrg[key] = HomeTree.CompanyNode(id: key, org: o, workspaces: []) }
            byOrg[key]!.workspaces.append(HomeTree.WsNode(ws: ws, convs: convs))
        }
        tree.companies = order.compactMap { byOrg[$0] }.map { var c = $0
            c.workspaces.sort { a, b in
                if (a.ws.pinnedAt != nil) != (b.ws.pinnedAt != nil) { return a.ws.pinnedAt != nil }
                let ra = HomeOrder.rank(d, a.ws.id), rb = HomeOrder.rank(d, b.ws.id)
                return ra == rb ? a.ws.id < b.ws.id : HomeOrder.rankBefore(ra, rb)
            }
            return c
        }
        .sorted { a, b in
            let ra = HomeOrder.rank(d.conversations.filter { c in a.workspaces.contains { $0.ws.id == c.workspaceId } })
            let rb = HomeOrder.rank(d.conversations.filter { c in b.workspaces.contains { $0.ws.id == c.workspaceId } })
            return ra == rb ? (a.org?.id ?? "") < (b.org?.id ?? "") : HomeOrder.rankBefore(ra, rb)
        }
        if filterWorkspace == nil {
            let wsIds = Set(d.workspaces.map(\.id))
            tree.chats = d.conversations
                .filter { ($0.kind == .direct || $0.kind == .multi || !($0.workspaceId.map(wsIds.contains) ?? false)) && !sideIds.contains($0.id) }
                .sorted(by: HomeOrder.before)
                .compactMap(node)
        }
        return tree
    }
}


/// Orden único de bandejas (1.6.4, igual que la web `compareConversations`): fijadas siempre arriba; luego (y también
/// entre fijadas) las que tienen una mención sin leer aunque estén silenciadas, luego las que tienen no leídos pendientes
/// (no silenciadas) y al final el resto por actividad descendente; desempate por id.
enum HomeOrder {
    static func activity(_ c: ConversationDTO) -> String { c.lastHumanPreview?.createdAt ?? c.lastMessageAt ?? "" }
    /// Una mención sin leer cuenta aunque la conversación esté silenciada (SPEC-v4 H).
    static func pending(_ c: ConversationDTO) -> Int { c.unread > 0 && (!c.isMuted || c.unreadMentions > 0) ? c.unread : 0 }

    static func before(_ a: ConversationDTO, _ b: ConversationDTO) -> Bool {
        let pa = a.pinnedAt != nil, pb = b.pinnedAt != nil
        if pa != pb { return pa }
        let ma = a.unreadMentions > 0, mb = b.unreadMentions > 0
        if ma != mb { return ma }
        let ua = pending(a) > 0, ub = pending(b) > 0
        if ua != ub { return ua }
        let xa = activity(a), xb = activity(b)
        return xa == xb ? a.id < b.id : xa > xb
    }

    struct Rank: Equatable { var unread: Int; var activity: String }
    static func rank(_ convs: [ConversationDTO]) -> Rank {
        Rank(unread: convs.reduce(0) { $0 + pending($1) }, activity: convs.map(activity).max() ?? "")
    }
    static func rank(_ d: BootstrapDTO, _ workspaceId: String) -> Rank { rank(d.conversations.filter { $0.workspaceId == workspaceId }) }
    /// Por no leído agregado (con no leídos primero, más no leídos antes) y luego por actividad.
    static func rankBefore(_ a: Rank, _ b: Rank) -> Bool {
        if (a.unread > 0) != (b.unread > 0) { return a.unread > 0 }
        if a.unread != b.unread { return a.unread > b.unread }
        return a.activity > b.activity
    }
}

/// Pestañas grandes de Inicio: Todo · No leídos · Asuntos · Chats · Laterales (home.tab.* de la web).
enum HomeFilter: String, CaseIterable, Identifiable {
    case all, unread, mentions, issues, chats, sides
    var id: String { rawValue }
    var labelKey: String { "home.tab.\(rawValue)" }

    /// `tree`: pendientes del árbol de la fila (grupo + derivadas, 2026-09-28). Sin él, solo lo propio.
    func includes(_ c: ConversationDTO, tree: TreePending? = nil) -> Bool {
        switch self {
        case .all: return true
        case .unread: return tree.map(\.isUnread) ?? (c.unread > 0 && (!c.isMuted || c.unreadMentions > 0))
        case .mentions: return (tree?.mentions ?? c.unreadMentions) > 0
        case .issues: return c.openIssues > 0
        case .chats: return c.kind == .direct || c.kind == .multi   // como la web: las laterales son multi
        case .sides: return Naming.isSide(c)
        }
    }

    func count(_ d: BootstrapDTO) -> Int {
        guard self != .all else { return d.conversations.count }
        let ix = ReadTree.Index(d)
        return d.conversations.filter { includes($0, tree: ix.pending($0)) }.count
    }

    /// Los de Grupos: chats y sidechats viven en la pestaña DMs, y las tareas en la suya.
    static let groupCases: [HomeFilter] = [.all, .unread, .mentions]
    static var savedGroups: HomeFilter { groupCases.contains(saved) ? saved : .all }

    private static let key = "tc.home.tab"
    static var saved: HomeFilter {
        get { HomeFilter(rawValue: UserDefaults.standard.string(forKey: key) ?? "") ?? .all }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: key) }
    }
}

/// Encontrarme a mí en las búsquedas («Tú», notas para ti), como WhatsApp o Slack. Mismas reglas que
/// apps/web/src/quick-search.ts (SELF_WORDS, matchesMe, mePerson).
enum SelfSearch {
    /// Palabras con las que también me encuentro (ya sin tildes): «tú», «yo», «notas», «conmigo»…
    static let words = ["tu", "yo", "notas", "conmigo", "you", "me", "notes", "self", "myself"]

    static func fold(_ s: String) -> String { s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }

    private static func org(_ d: BootstrapDTO) -> String? { Naming.org(d, d.me.primaryOrgId)?.id }
    /// Yo como persona (por si el directorio no me trae).
    static func mePerson(_ d: BootstrapDTO) -> PersonDTO {
        if let p = d.person(id: d.me.id) { return p }
        var p = PersonDTO(id: d.me.id, name: d.me.name, kind: "human", orgId: org(d), avatarUrl: d.me.avatarUrl)
        p.title = d.me.title
        p.area = d.me.area
        return p
    }

    /// ¿Lo escrito (ya sin tildes ni mayúsculas) me nombra? Con 2+ letras, el comienzo de «tú», «yo», «notas»…;
    /// o mi nombre, cargo, área o empresa lo contienen.
    static func matches(_ d: BootstrapDTO, folded q: String) -> Bool {
        guard !q.isEmpty else { return false }
        if q.count >= 2 && words.contains(where: { $0.hasPrefix(q) }) { return true }
        let me = mePerson(d)
        return [me.name, me.title, me.area, Naming.org(d, me.orgId)?.name].compactMap { $0 }.contains { fold($0).contains(q) }
    }

    /// Igual, con el texto tal cual se escribió.
    static func matches(_ d: BootstrapDTO, query: String) -> Bool { matches(d, folded: fold(query.trimmingCharacters(in: .whitespaces))) }
}
