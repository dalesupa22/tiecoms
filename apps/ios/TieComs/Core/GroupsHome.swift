import Foundation

// Grupos por empresa (CH125 · las mismas reglas de la web: apps/web/src/groups-home.ts; docs/GRUPOS.md).
//
// Cada grupo tiene un solo lugar: la empresa con la que es, mi empresa, «Entre varias empresas» o su comunidad. Uno entre
// varias no es «de» ninguna, así que además se llega a él desde cada una (`also`). Las tarjetas y el perfil de cada empresa leen
// de aquí: el número de su tarjeta es el de lo que hay adentro.

/// Un grupo en la lista, con lo de sus hilos sumado (los hilos no se listan: viven en la barra del chat) y con quién es.
struct GroupRow: Identifiable, Equatable {
    /// Con `chat.sum` se ordena y se separa.
    var chat: InboxChat
    var who = GroupWho()
    /// «{espacio} · {grupo}» si otro grupo de la misma empresa se llama igual.
    var label: String? = nil
    var conv: ConversationDTO { chat.conv }
    var tree: TreePending { chat.tree }
    var id: String { chat.id }
    var isPending: Bool { chat.tree.isUnread }
}

/// Una empresa, una comunidad o «Entre varias empresas», con sus grupos.
struct GroupBox: Identifiable, Equatable {
    enum Kind: String { case own, company, shared, community }
    /// id de la empresa, «pending:<nombre>», «community:<id>» o «shared».
    let id: String
    let kind: Kind
    /// La mía, la otra o la comunidad. nil en «Entre varias empresas».
    var company: Company?
    /// Donde se crea un grupo nuevo con ella, o la comunidad. nil: solo coincidimos en grupos con otras empresas.
    var space: WorkspaceDTO?
    /// Allá solo soy invitado: ni creo grupos ni invito.
    var guest = false
    /// Los suyos, en el orden de la bandeja; los avisos de una comunidad, primero.
    var rows: [GroupRow] = []
    /// Los que comparte con otras empresas (o, si es de fuera, los de mi casa donde hay alguien suyo).
    var also: [GroupRow] = []
    /// Su gente, primero con quien más grupos tengo.
    var people: [PersonDTO] = []

    /// Lo que está a mi nombre: entré sin empresa y estos grupos son míos.
    var atMyName: Bool { kind == .own && company?.personId != nil }
    /// Cuántos grupos hay con ella, en total.
    var count: Int { rows.count + also.count }
    /// Los que muestra su tarjeta. Con «Sin leer» se esconden los leídos, pero la tarjeta sigue diciendo cuántos son.
    func shown(unreadOnly: Bool) -> [GroupRow] { unreadOnly ? rows.filter(\.isPending) : rows }
    /// Chats con algo por leer, y veces que me mencionaron.
    var news: GroupNews { GroupNews(rows) + GroupNews(also) }
    var pinned: Bool { rows.contains { $0.conv.pinnedAt != nil } || also.contains { $0.conv.pinnedAt != nil } }
    var canCreate: Bool { kind == .own || (kind == .company && !guest) }
    var canInvite: Bool { kind == .company && space != nil && !guest }

    /// Su perfil separa sus grupos de los que solo ve mi gente.
    var own: [GroupRow] { rows.filter { $0.who.inside == nil } }
    var inside: [GroupRow] { rows.filter { $0.who.inside != nil } }
}

struct GroupNews: Equatable {
    var chats = 0
    var mentions = 0
    init(_ rows: [GroupRow]) {
        for r in rows { if r.isPending { chats += 1 }; mentions += r.chat.sum.unreadMentions }
    }
    static func + (a: GroupNews, b: GroupNews) -> GroupNews { var x = a; x.chats += b.chats; x.mentions += b.mentions; return x }

    /// Chats por leer en Grupos, con los de WhatsApp que están aquí: los que dice la pestaña y los que marca su ✓.
    static func unread(_ rows: [GroupRow], wa: [WaChatDTO], workOnly: Bool) -> Int {
        GroupNews(rows).chats + WaInbox.rows(wa, place: WaInbox.groups, filter: .unread, workOnly: workOnly).count
    }
}

struct GroupsHome: Equatable {
    static let shared = "shared"
    var own: [GroupBox] = []
    var companies: [GroupBox] = []
    /// Cuántas son empresas de verdad: alguien que está a su nombre no lo es.
    var companyCount: Int { companies.filter { $0.company?.personId == nil }.count }
    /// «Entre varias empresas».
    var several: GroupBox?
    var communities: [GroupBox] = []

    func box(_ id: String) -> GroupBox? {
        for list in [own, companies, communities] { if let b = list.first(where: { $0.id == id }) { return b } }
        return several?.id == id ? several : nil
    }

    /// Todas, en el orden en que se ven. Mi empresa va primero, salvo que aún no tenga grupos: ahí solo invita a crear uno.
    var all: [GroupBox] { own.filter { $0.count > 0 } + companies + (several.map { [$0] } ?? []) + communities + own.filter { $0.count == 0 } }

    /// Las tarjetas de «Por empresa». Una empresa con la que solo coincido en grupos de varias no gasta tarjeta: se llega
    /// tocando su nombre. `unreadOnly`: solo las que tienen algo por leer.
    func cards(unreadOnly: Bool = false) -> [GroupBox] {
        guard unreadOnly else { return all.filter { $0.kind != .company || !$0.rows.isEmpty || $0.company?.isPending == true } }
        return all.filter { $0.rows.contains(where: \.isPending) }
    }

    /// El lugar de un grupo y desde qué otras empresas también se llega a él.
    static func spot(_ who: GroupWho) -> (home: String, also: [String]) {
        if let community = who.community { return (community.id, []) }
        let others = who.others.map(\.id)
        if others.count > 1 { return (shared, who.own ? [who.place] + others : others) }
        // Un grupo de mi casa con alguien de fuera sigue siendo de mi casa.
        if who.own { return (who.place, others) }
        return (who.inside != nil ? who.place : others.first ?? who.place, [])
    }

    /// La gente de cada empresa: primero con quien más grupos comparto.
    static func people(_ d: BootstrapDTO) -> [String: [PersonDTO]] {
        var together: [String: Int] = [:]
        for c in d.conversations where c.workspaceId != nil { for m in c.memberIds { together[m, default: 0] += 1 } }
        var out: [String: [PersonDTO]] = [:]
        for p in d.people where p.kind == "human" && p.id != d.me.id { if let o = p.orgId { out[o, default: []].append(p) } }
        return out.mapValues { list in
            list.sorted { a, b in
                let x = together[a.id] ?? 0, y = together[b.id] ?? 0
                return x == y ? a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending : x > y
            }
        }
    }

    /// `rows`: todos mis grupos, ya ordenados (Naming.groupRows).
    static func build(_ d: BootstrapDTO, _ rows: [GroupRow], people: [String: [PersonDTO]]) -> GroupsHome {
        PerfCounters.bump("groups.home.calls")
        let mine = Naming.myOrgsOrdered(d), myIds = Set(mine.map(\.id)), main = mine.first
        var boxes: [String: GroupBox] = [:]
        func company(_ id: String, _ name: String) -> GroupBox {
            let org = d.organization(id: id)
            var box = GroupBox(id: id, kind: myIds.contains(id) ? .own : .company, company: org.map { Company($0) } ?? Company(id: id, name: name), people: people[id] ?? [])
            if box.atMyName { box.company?.name = L("gh.myGroups") }
            return box
        }
        // Mi empresa siempre está, aunque aún no tenga grupos; las demás mías, y lo que está a mi nombre, cuando los tengan.
        if let main, main.personId == nil { boxes[main.id] = company(main.id, main.name) }
        for r in rows {
            let (home, also) = spot(r.who), name = r.who.home?.name ?? ""
            if let community = r.who.community { boxes[home, default: GroupBox(id: home, kind: .community, company: community)].rows.append(r) }
            else if home == shared { boxes[home, default: GroupBox(id: home, kind: .shared)].rows.append(r) }
            // Un grupo cuyo espacio no me llegó no se pierde: queda en mi empresa.
            else { let id = home.isEmpty ? main?.id ?? "" : home; boxes[id, default: company(id, name)].rows.append(r) }
            for id in also { boxes[id, default: company(id, name)].also.append(r) }
        }
        // Dónde se crea un grupo con cada una, y lo que se ve aunque no tenga grupos: la relación que espera a la otra empresa y la comunidad.
        for w in d.workspaces {
            let p = Naming.placement(d, w, myOrgs: myIds), id = p.companyKey
            switch p {
            case .community: boxes[id, default: GroupBox(id: id, kind: .community, company: Company(community: w))].space = w
            case .guest: if let b = boxes[id], b.kind == .company, b.space == nil { boxes[id]!.space = w; boxes[id]!.guest = true }
            case .mine, .relation, .pending:
                if case .pending(let name) = p, boxes[id] == nil { boxes[id] = company(id, name) }
                if let b = boxes[id], b.space == nil || b.guest || w.isOrgHome { boxes[id]!.space = w; boxes[id]!.guest = false }
            }
        }

        // El orden no baila: con algo fijado, las que más grupos tienen y por nombre. Lo nuevo lo dicen los contadores.
        func sorted(_ kind: GroupBox.Kind, bySize: Bool = true, first: (GroupBox) -> Bool) -> [GroupBox] {
            boxes.values.filter { $0.kind == kind }.map { (first($0), bySize ? $0.count : 0, $0.company?.name ?? "", $0) }.sorted { a, b in
                if a.0 != b.0 { return a.0 }
                if a.1 != b.1 { return a.1 > b.1 }
                let by = a.2.localizedCaseInsensitiveCompare(b.2)
                return by == .orderedSame ? a.3.id < b.3.id : by == .orderedAscending
            }.map(\.3)
        }
        return GroupsHome(
            own: sorted(.own) { $0.id == main?.id },
            companies: sorted(.company) { $0.pinned },
            several: boxes[shared],
            communities: sorted(.community, bySize: false) { $0.pinned }.map { var b = $0
                if let i = b.rows.firstIndex(where: { $0.id == b.space?.community?.announcementsId }), i > 0 { b.rows.insert(b.rows.remove(at: i), at: 0) }
                return b
            })
    }
}

extension GroupBox {
    /// «5 grupos · James, Valentina, Tomás»: cuántos y con quién se habla allá.
    func summary(_ d: BootstrapDTO) -> String {
        let alone = kind == .community || kind == .shared, n = alone ? rows.count : count
        let what: String
        switch kind {
        case .shared: what = GroupsHome.companies(in: rows).map { Companies.brief($0.name) }.joined(separator: ", ")
        case .community:
            let members = Set(space?.memberIds ?? []), companies = Set(members.compactMap { d.person(id: $0)?.orgId }).count
            let people = L10n.count(members.count, "cm.person", "cm.persons")
            what = companies > 1 ? L("gh.peopleOf", ["people": people, "companies": L10n.count(companies, "co.count", "co.counts")]) : people
        case .own, .company: what = company?.isPending == true ? L("gh.waiting") : people.prefix(4).map { WelcomeCards.firstName($0.name) }.joined(separator: ", ")
        }
        return [n > 0 ? L10n.count(n, "cm.group", "cm.groups") : "", what].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// Gente que pide entrar a un grupo que administro, y grupos de la comunidad donde no estoy.
    var requests: Int { space?.community?.requests ?? 0 }
    var more: Int { space?.community?.more ?? 0 }
}

extension GroupsHome {
    /// Las empresas que hay en unos grupos, sin repetir y en el orden en que aparecen.
    static func companies(in rows: [GroupRow], except: String? = nil) -> [Company] {
        var seen: Set<String> = except.map { [$0] } ?? []
        return rows.flatMap(\.who.others).filter { seen.insert($0.id).inserted }
    }
    /// ¿En todos hay más de una empresa además de la mía?
    static func allShared(_ rows: [GroupRow]) -> Bool { rows.allSatisfy { $0.who.others.count > 1 } }
}

extension Naming {
    /// Todos mis grupos en el orden de la bandeja: los de cualquier espacio, sin hilos ni sidechats (esos viven en DMs).
    /// `archived`: también los archivados, que solo se encuentran al buscar.
    static func groupRows(_ d: BootstrapDTO, archived: Bool = false) -> [GroupRow] {
        PerfCounters.bump("groups.rows.calls")
        let mine = myOrgIds(d), ix = ReadTree.Index(d)
        let spaces = Dictionary(d.workspaces.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var rows = d.conversations.filter { isGroupRow($0) && !ix.isNested($0) && (archived || !$0.archived) }.map { c in
            GroupRow(chat: ix.chat(c), who: Companies.who(d, c, in: c.workspaceId.flatMap { spaces[$0] }, mine: mine))
        }
        // Dos grupos de la misma empresa con el mismo nombre: «{espacio} · {grupo}» (nunca en el espacio casa).
        let names = rows.map { r in r.who.place + "|" + title(d, r.conv).lowercased() }
        let times = names.reduce(into: [String: Int]()) { $0[$1, default: 0] += 1 }
        for (i, name) in names.enumerated() where times[name]! > 1 {
            if let w = rows[i].conv.workspaceId.flatMap({ spaces[$0] }), !w.isOrgHome { rows[i].label = "\(w.name) · \(title(d, rows[i].conv))" }
        }
        return rows.sorted { HomeOrder.before($0.chat.sum, $1.chat.sum) }
    }

    /// Los que responden a lo escrito: por su nombre, su empresa, su espacio o alguien que esté adentro.
    static func groupRows(_ d: BootstrapDTO, _ rows: [GroupRow], matching query: String) -> [GroupRow] {
        let fold: (String) -> String = { $0.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
        let q = fold(query.trimmingCharacters(in: .whitespaces))
        guard !q.isEmpty else { return rows }
        let spaces = Dictionary(d.workspaces.map { w in (w.id, [w.name, w.counterpartName, counterpartOrg(d, w)?.name].compactMap { $0 }) }, uniquingKeysWith: { a, _ in a })
        return rows.filter { r in
            let c = r.conv, own = [title(d, c), subtitle(d, c)] + (c.workspaceId.flatMap { spaces[$0] } ?? [])
            return own.contains { fold($0).contains(q) } || c.memberIds.contains { person(d, $0).map { fold($0.name).contains(q) } ?? false }
        }
    }
}
