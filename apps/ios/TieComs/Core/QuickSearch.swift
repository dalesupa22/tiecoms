import Foundation

/// Búsqueda rápida de Grupos, DMs y «Mensaje nuevo»: empresas, personas, grupos y chats a la vez, para ir al perfil de una
/// empresa, escribirle a alguien o entrar a un grupo. Una persona sin directo también sale: al tocarla se abre (POST /chats).
enum QuickSearch {
    struct Results: Equatable {
        var companies: [Company] = []
        var people: [PersonDTO] = []
        var groups: [ConversationDTO] = []
        var chats: [ConversationDTO] = []
        var isEmpty: Bool { companies.isEmpty && people.isEmpty && groups.isEmpty && chats.isEmpty }
    }

    private static func fold(_ s: String) -> String { s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }

    /// Personas (humanas) cuyo nombre, cargo, área o empresa coincide; primero con las que ya hablo.
    /// Yo también salgo (abre «Tú», notas para ti) si lo escrito me nombra: mi nombre, cargo, área o empresa, o «tú»,
    /// «yo», «notas», «conmigo», «me», «self»… (searchPeople de apps/web/src/quick-search.ts); si no, no estorbo.
    static func people(_ d: BootstrapDTO, query: String, exclude: Set<String> = []) -> [PersonDTO] {
        let q = fold(query.trimmingCharacters(in: .whitespaces))
        guard !q.isEmpty else { return [] }
        let order = recentPeopleIds(d)
        let rank = Dictionary(uniqueKeysWithValues: order.enumerated().map { ($1, $0) })
        let me = !exclude.contains(d.me.id) && SelfSearch.matches(d, folded: q) ? [SelfSearch.mePerson(d)] : []
        let others = d.people
            .filter { $0.kind == "human" && $0.id != d.me.id && !exclude.contains($0.id) }
            .filter { p in [p.name, p.title, p.area, Naming.org(d, p.orgId)?.name].compactMap { $0 }.contains { fold($0).contains(q) } }
        return (me + others)
            .sorted { a, b in
                // Quien empieza con lo escrito va antes que quien solo lo contiene (Ana antes que Mariana).
                let pa = fold(a.name).hasPrefix(q), pb = fold(b.name).hasPrefix(q)
                if pa != pb { return pa }
                let ra = rank[a.id] ?? .max, rb = rank[b.id] ?? .max
                if ra != rb { return ra < rb }
                return a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending
            }
    }

    /// Empresas por su nombre, desde dos letras (con una saldría casi cualquiera): las de fuera antes que la mía y, entre ellas,
    /// las que empiezan así. También las que invité y todavía no entran.
    static func companies(_ d: BootstrapDTO, query: String) -> [Company] {
        let q = fold(query.trimmingCharacters(in: .whitespaces))
        guard q.count >= 2 else { return [] }
        var all = d.organizations.filter { $0.personId == nil }.map { Company($0) }, names = Set(all.map { fold($0.name) })
        for w in d.workspaces where !w.isCommunity && w.organizationIds.count < 2 {
            if case .pending(let name) = Naming.placement(d, w), names.insert(fold(name)).inserted { all.append(Company(id: Naming.placement(d, w).companyKey, name: name)) }
        }
        func rank(_ c: Company) -> Int { (c.org?.myRole != nil ? 2 : 0) + (fold(c.name).hasPrefix(q) ? 0 : 1) }
        return all.filter { fold($0.name).contains(q) }.sorted { a, b in
            rank(a) == rank(b) ? a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending : rank(a) < rank(b)
        }
    }

    /// Grupos (con espacio, sin hilos) por nombre, espacio o empresa de la otra parte.
    static func groups(_ d: BootstrapDTO, query: String) -> [ConversationDTO] {
        let q = fold(query.trimmingCharacters(in: .whitespaces))
        guard !q.isEmpty else { return [] }
        let ix = ReadTree.Index(d)
        return d.conversations.filter { Naming.isGroupRow($0) && !ix.isNested($0) }
            .filter { c in
                var hay = [Naming.title(d, c)]
                if let ws = d.workspaces.first(where: { $0.id == c.workspaceId }) {
                    hay.append(ws.name)
                    if let n = ws.counterpartName { hay.append(n) }
                    if let o = Naming.counterpartOrg(d, ws) { hay.append(o.name) }
                }
                return hay.contains { fold($0).contains(q) }
            }
            .sorted(by: HomeOrder.before)
    }

    static func run(_ d: BootstrapDTO, query: String) -> Results {
        Results(companies: companies(d, query: query), people: people(d, query: query), groups: groups(d, query: query), chats: Naming.dms(d, query: query))
    }

    /// El directo que ya tengo con esa persona (si existe); conmigo mismo es «Tú» (todos sus miembros soy yo).
    static func direct(_ d: BootstrapDTO, with personId: String) -> ConversationDTO? {
        d.conversations.first { c in
            c.kind == .direct && !Naming.isThread(c) && (personId == d.me.id ? GG.isSelf(d, c) : c.memberIds.contains(personId))
        }
    }

    /// Personas cuyo directo ya está entre estos chats (no se repiten en «Personas»): la otra persona de cada directo,
    /// y yo solo si «Tú» está (estoy en todos los directos, pero eso no me esconde).
    static func directPeople(_ d: BootstrapDTO, _ chats: [ConversationDTO]) -> Set<String> {
        Set(chats.filter { $0.kind == .direct }.flatMap { c in GG.isSelf(d, c) ? [d.me.id] : c.memberIds.filter { $0 != d.me.id } })
    }

    /// Personas de mis directos, de la conversación más reciente a la más vieja (fila «Recientes»).
    static func recentPeopleIds(_ d: BootstrapDTO) -> [String] {
        var seen = Set<String>()
        return d.conversations.filter { $0.kind == .direct && !Naming.isThread($0) }
            .sorted { HomeOrder.activity($0) > HomeOrder.activity($1) }
            .compactMap { c in c.memberIds.first { $0 != d.me.id } }
            .filter { id in Naming.person(d, id)?.kind == "human" && seen.insert(id).inserted }
    }
}
