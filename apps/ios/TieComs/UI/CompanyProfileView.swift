import QuickLook
import SwiftUI

// El perfil de una empresa (CH125 · Company.tsx de la web; docs/GRUPOS.md, «El perfil de una empresa»): con qué se presenta y todo
// lo que tengo con ella. Se abre al tocar su nombre o su logo en cualquier parte, como la ficha de una persona, y de ahí se llega a sus
// grupos, su gente, las reuniones y las tareas. La mía es la misma pantalla, con los grupos de mi equipo.

/// Qué perfil está abierto. Lo tiene cada pantalla que puede presentar hojas; quien pide abrir uno solo dice cuál.
@MainActor @Observable final class CompanyDesk {
    struct Card: Identifiable, Equatable {
        /// Clave de su tarjeta en Grupos: id de la empresa o «pending:<nombre>».
        let id: String
        /// El chat en cuya fila se tocó el nombre.
        var from: String?
        /// No es una empresa: es alguien que está a su nombre.
        var person: String?
    }
    var card: Card?
    /// La ficha que está debajo de esta, si la hay, y cómo volver a ella.
    @ObservationIgnored var below: String?
    @ObservationIgnored var back: () -> Void = {}

    /// Una empresa abre su perfil; una comunidad, su página; alguien a su nombre, su ficha. Si es la que está justo debajo, se vuelve a ella.
    func open(_ key: String, from: String? = nil, _ store: AppStore) {
        if key.hasPrefix("community:") { store.openCommunity(String(key.dropFirst("community:".count))) }
        else {
            let person = store.data?.organization(id: key)?.personId
            if below == (person.map { "person:" + $0 } ?? "company:" + key) { back() } else { card = Card(id: key, from: from, person: person) }
        }
    }
}

extension View {
    /// Aquí se presentan los perfiles que pidan las vistas de adentro.
    func companySheets() -> some View { modifier(CompanySheets()) }
}

private struct CompanySheets: ViewModifier {
    @Environment(\.infoCards) private var cards
    @Environment(\.dismiss) private var dismiss
    @State private var desk = CompanyDesk()
    func body(content: Content) -> some View {
        content
            .environment(desk)
            .onAppear { desk.below = cards.dropLast().last; desk.back = { dismiss() } }
            .sheet(item: $desk.card) { card in
                Group { if let person = card.person { PersonCardSheet(personId: person) } else { CompanySheet(card: card) } }.presentationDetents([.medium, .large])
            }
    }
}

struct CompanySheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let card: CompanyDesk.Card
    @State private var derived = GroupsDerived()
    @State private var desk = GroupsDesk()

    var body: some View {
        NavigationStack {
            Group {
                if let d = store.data, let box = derived.company(d, card.id), let company = box.company {
                    CompanyInfoList(d: d, box: box, company: company, from: card.from, derived: derived, desk: desk)
                } else {
                    ContentUnavailableView(L("co.gone"), systemImage: "building.2")
                }
            }
            .background(Theme.background.ignoresSafeArea())
            .navigationTitle(L("co.profile"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("common.close")) { dismiss() }.accessibilityIdentifier("company.close") } }
        }
        .groupsDesk(desk)
        .sheetToasts()
        .companySheets()
        .infoCard("company:" + card.id)
        .accessibilityIdentifier("company.card")
    }
}

private struct CompanyInfoList: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.infoCards) private var cards
    let d: BootstrapDTO
    let box: GroupBox
    let company: Company
    let from: String?
    let derived: GroupsDerived
    let desk: GroupsDesk
    @State private var sheet: InfoSheet?
    /// Lo que se abre al cerrar la tarjeta de lo que ofrece: dos hojas a la vez no caben.
    @State private var next: InfoSheet?
    @State private var offer: OfferSheet.Card?
    @State private var photos: ShowViewer?
    @State private var paper: URL?
    /// El papel que se está pidiendo.
    @State private var asking: String?
    @State private var openedPaper: String?
    @State private var busy = false
    /// Las partes que se pidieron ver completas.
    @State private var whole: Set<String> = []

    private var isOwn: Bool { box.kind == .own }
    private var isAdmin: Bool { company.org?.canAdmin == true }
    private var name: String { box.name }

    var body: some View {
        let p = company.org.flatMap { store.orgProfiles[$0.id] }, own = box.own, inside = box.inside
        let mine = Naming.org(d, inside.first?.conv.internalOrgId ?? d.me.primaryOrgId)?.name ?? L("grp.myCompany")
        let color = Color(css: p?.color ?? company.org?.colorBg ?? "", fallback: Color(hex: 0x5B6B8C))
        List {
            Section {} header: { head(p, color).edgeToEdge() }
            if company.isPending {
                Section { Text(L("co.waitingHow", ["name": name])).font(.subheadline).foregroundStyle(Theme.textSecondary).accessibilityIdentifier("company.waiting") }
            }
            todo
            if let p { progress(p); about(p); offers(p, color) }
            read
            rows(own, L("tab.groups"), id: "groups")
            if own.isEmpty && inside.isEmpty && box.also.isEmpty {
                Section { Text(isOwn ? L("gh.noneOwn") : L("gh.none", ["name": name])).font(.subheadline).foregroundStyle(Theme.textSecondary).accessibilityIdentifier("company.none") }
            }
            rows(box.also, L(GroupsHome.allShared(box.also) ? "gh.alsoWith" : "gh.alsoIn"), id: "also")
            rows(inside, L("co.onlyMine", ["org": Companies.short(mine)]), icon: "lock.fill", hint: L("gh.unseen", ["name": name]), id: "inside")
            if let p { gallery(p); contacts(p) }
            people
            MeetingsTogether(id: "company", title: L("info.meetings"), none: L("info.noMeetings"), onOpen: go, pick: { [reach = box.reach(d)] in AgendaRules.meetings($0, reach: reach) })
            TasksTogether(id: "company", title: L("nav.issues"), none: L("info.noTasks"), onOpen: go, pick: { [reach = box.reach(d, tasks: true)] in
                let t = AgendaRules.tasks($0, me: d.me.id, reach: reach)
                return [.init(label: L("info.yourTurn"), list: t.mine), .init(label: L("info.theirTurn", ["name": name]), list: t.theirs, owner: true),
                        .init(label: L(t.mine.isEmpty && t.theirs.isEmpty ? "co.open" : "co.others"), list: t.rest, owner: true)]
            })
            communities
            if let p { papers(p) }
        }
        .showList()
        .listSectionSpacing(.compact)
        .contentMargins(.top, 0, for: .scrollContent)
        .environment(\.defaultMinListRowHeight, 1)
        .disabled(busy)
        .infoSheets($sheet)
        .sheet(item: $offer, onDismiss: { sheet = next; next = nil }) { o in
            OfferSheet(offer: o.offer, name: company.name, color: color, actions: interest(o.offer, p), busy: busy)
        }
        .showViewer($photos)
        .quickLookPreview($paper)
        .onChange(of: paper) { old, new in if let old, new == nil { AppStore.closePaper(old) } }
        .issueSheets(host: "company-\(box.id)")
        .task(id: "\(company.org?.id ?? "")|\(store.scopeRevision)") { if let id = company.org?.id { await store.loadOrgProfile(id) } }
        // El papel abierto se cierra (y se borra) si dejo de poder verlo.
        .onChange(of: p?.documents.map(\.id) ?? []) { _, ids in if paper != nil, !(openedPaper.map(ids.contains) ?? false) { paper = nil } }
    }

    // MARK: Quién es

    /// El chat desde cuya fila se abrió: lo primero que se ofrece, por si lo que se quería era entrar. Si ya se está en él, sobra.
    private var opened: ConversationDTO? {
        from.flatMap { id in store.currentPath.last == .conversation(id) ? nil : d.conversation(id: id) }
    }

    private func head(_ p: OrgProfileDTO?, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            ShowHead {
                ShowCover(photo: p?.cover, color: color, logo: company.org?.logoUrl, mark: company.org?.mark ?? String(name.prefix(1)).uppercased()) { photos = ShowViewer(photos: [p?.cover].compactMap { $0 }) }
            } face: {
                CompanyMark(company: company, size: 80).accessibilityHidden(true)
            } side: { beside }
            VStack(alignment: .leading, spacing: 6) {
                hero(p)
                if let p { ShowSites(show: p, name: name) }
            }
            .padding(.horizontal, 20)
        }
    }

    /// Al lado de su logo, donde queda a la vista sin bajar: volver al chat desde el que se abrió y, si la administro, editarla.
    private var beside: some View {
        HStack(spacing: 8) {
            if isAdmin {
                Button { edit() } label: {
                    if opened == nil { ShowSideButton(text: L("sw.edit"), icon: "pencil") } else { Image(systemName: "pencil").font(.subheadline.weight(.semibold)) }
                }
                .accessibilityLabel(L("sw.edit")).accessibilityIdentifier("company.edit")
            }
            if let chat = opened {
                Button { store.openChat(chat.id) } label: { ShowSideButton(text: L("chat.openDirect"), icon: "bubble.left.fill") }
                    .accessibilityLabel(L("co.openChat", ["name": Naming.title(d, chat)])).accessibilityIdentifier("company.openChat")
            }
        }
        .buttonStyle(QuietButtonStyle())
    }

    private func hero(_ p: OrgProfileDTO?) -> some View {
        let line = [box.count > 0 ? L10n.count(box.count, "cm.group", "cm.groups") : "", box.people.isEmpty ? "" : L10n.count(box.people.count, "cm.person", "cm.persons")]
            .filter { !$0.isEmpty }.joined(separator: " · ")
        let who = CompanyHandle(org: company.org, own: isOwn), title = Text(company.name).font(.title2.weight(.bold)).foregroundStyle(Theme.textPrimary)
        return VStack(alignment: .leading, spacing: 6) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { title.lineLimit(1); who }
                VStack(alignment: .leading, spacing: 5) { title.fixedSize(horizontal: false, vertical: true); who }
            }
            if let tagline = p?.tagline { Text(tagline).font(.subheadline).foregroundStyle(Theme.textPrimary).fixedSize(horizontal: false, vertical: true) }
            if let facts = p?.facts, !facts.isEmpty { Text(facts).font(.footnote).foregroundStyle(Theme.textSecondary).fixedSize(horizontal: false, vertical: true) }
            if box.tag != nil || !line.isEmpty {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 7) { counts(line) }
                    VStack(alignment: .leading, spacing: 5) { counts(line) }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([company.name, who.spoken, p?.tagline, p?.facts, box.tag, line].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("company.hero")
    }
    @ViewBuilder private func counts(_ line: String) -> some View {
        if let tag = box.tag { BoxTag(text: tag) }
        if !line.isEmpty { Text(line).font(.footnote).foregroundStyle(Theme.textSecondary) }
    }

    // MARK: Qué puedo hacer con ella

    @ViewBuilder private var todo: some View {
        let items = actions
        if !items.isEmpty {
            Section { InfoActions(items: items) }
                .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                .listRowBackground(Color.clear)
        }
    }

    private var actions: [InfoAction] {
        var out: [InfoAction] = []
        if box.canInviteHere { out.append(InfoAction(id: "company.invite", icon: "person.badge.plus", label: L("gh.invite"), primary: company.isPending) { desk.invite(box) }) }
        if box.canCreate { out.append(InfoAction(id: "company.newGroup", icon: "plus", label: L("gh.group"), primary: !company.isPending) { desk.create(box) }) }
        if canMeet {
            out.append(here("company.meeting", "calendar.badge.plus", L("info.meeting")) { id, _ in sheet = .newEvent(id) })
            out.append(here("company.task", "checklist", L("issue.drawerTitle")) { id, _ in sheet = .newTask(id, []) })
        }
        return out
    }

    /// Agendar, dejar una tarea o preguntar se hace en un grupo con ella; si son varios, se escoge, y si no hay, en el chat con alguien de allá.
    private var someone: PersonDTO? { isOwn ? nil : box.people.first { canWrite($0) } }
    private var canMeet: Bool { !box.places(d).isEmpty || someone != nil }
    /// `then`: el chat y, si es un directo, con quién.
    private func here(_ id: String, _ icon: String, _ label: String, ask: String = "co.where", _ then: @escaping (String, PersonDTO?) -> Void) -> InfoAction {
        let places = box.places(d), someone = someone
        return InfoAction(id: id, icon: icon, label: label, ask: L(ask),
                          options: places.count > 1 ? places.prefix(12).map { .init(id: $0.id, label: Naming.title(d, $0)) } : [], pick: { then($0, nil) }) {
            if let only = places.first { then(only.id, nil) } else if let someone { withDirect(someone.id) { then($0, someone) } }
        }
    }

    /// Ponerse al día con ella. Si también hay menciones, primero pregunta si las dejo.
    @ViewBuilder private var read: some View {
        let chats = box.pending
        if !chats.isEmpty {
            // Sin `Label`: dentro de una lista separa el ícono del texto como si fuera una fila.
            let face = HStack(spacing: 7) { Image(systemName: "checkmark.circle").accessibilityHidden(true); Text(L("read.all")) }
                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.accentText)
                .frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
            Section {
                Group {
                    if BoxRead.quiet(chats).isEmpty { Button { store.markRowsRead(chats) } label: { face } } else { Menu { BoxRead(chats: chats) } label: { face } }
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("company.read")
                .bareRow()
            }
        }
    }

    // MARK: Con qué se presenta

    /// Para quien la administra: qué le falta al perfil. Cada cosa lleva derecho a ponerla, en la web.
    @ViewBuilder private func progress(_ p: OrgProfileDTO) -> some View {
        let gaps = p.gaps, all = ShowGap.allCases.count, done = all - gaps.count
        if isAdmin, !gaps.isEmpty {
            Section {
                VStack(alignment: .leading, spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(L("sw.progress", ["n": done, "all": all])).font(.subheadline.weight(.bold)).foregroundStyle(Theme.textPrimary)
                        Text(L("sw.progressHow")).font(.footnote).foregroundStyle(Theme.textSecondary)
                    }
                    .accessibilityElement(children: .combine).accessibilityIdentifier("company.progress")
                    ProgressView(value: Double(done), total: Double(all)).tint(Theme.accentText).accessibilityHidden(true)
                    FlowLayout(spacing: 8) {
                        ForEach(gaps, id: \.self) { g in
                            Button { edit(g) } label: {
                                HStack(spacing: 5) { Image(systemName: "plus").accessibilityHidden(true); Text(L("sw.gap.\(g.rawValue)")) }.font(.footnote.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                                    .padding(.horizontal, 11).frame(minHeight: 32).background(Capsule().fill(Theme.textPrimary.opacity(0.07))).frame(minHeight: 40).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain).accessibilityIdentifier("company.gap.\(g.rawValue)")
                        }
                    }
                }
                .padding(.vertical, 4)
            }
        }
    }
    /// El perfil se edita en la web: `campo` deja la pantalla en lo que falta.
    private func edit(_ gap: ShowGap? = nil) {
        guard let id = company.org?.id, let url = MediaURL.absolute("/empresa/\(id)?tab=profile" + (gap.map { "&campo=\($0.rawValue)" } ?? "")) else { return }
        openURL(url)
    }

    @ViewBuilder private func about(_ p: OrgProfileDTO) -> some View {
        if let text = p.description {
            Section { ShowText(text: text) } header: { BlockHeader(title: L("co.aboutIt", ["name": name])).accessibilityIdentifier("company.about") }
        }
    }

    @ViewBuilder private func offers(_ p: OrgProfileDTO, _ color: Color) -> some View {
        if !p.offers.isEmpty {
            Section { OfferCards(list: p.offers, color: color) { offer = .init(offer: $0) }.bareRow() } header: {
                BlockHeader(title: L(isOwn ? "sw.gap.offers" : "sw.offers"), count: p.offers.count > 4 ? p.offers.count : 0).accessibilityIdentifier("company.offers")
            }
        }
    }

    /// «Me interesa» y «Agendar». La pregunta le llega a quien la empresa puso para eso; si no hay nadie, va a un grupo que ya
    /// compartimos o a alguien de allá. Queda escrita: enviarla es de cada quien.
    private func interest(_ o: OrgOfferDTO, _ p: OrgProfileDTO?) -> [InfoAction] {
        guard !isOwn else { return [] }
        let icon = "bubble.left.fill", label = L("sw.interested")
        func hello(_ name: String) -> String { L("sw.askText", ["who": WelcomeCards.firstName(name), "offer": o.name]) }
        var out: [InfoAction] = []
        if let who = p?.contacts.seller, who.userId != d.me.id, !store.blockedUserIds.contains(who.userId) {
            out.append(InfoAction(id: "offer.ask", icon: icon, label: label) { withDirect(who.userId) { store.openChat($0, writing: hello(who.name)) } })
        } else if canMeet {
            out.append(here("offer.ask", icon, label, ask: "sw.askWhere") { id, who in store.openChat(id, writing: who.map { hello($0.name) } ?? L("sw.askGroup", ["offer": o.name])) })
        } else {
            out.append(InfoAction(id: "offer.ask", icon: icon, label: label) { store.show(L("sw.askNobody")) })
        }
        if canMeet { out.append(here("offer.schedule", "calendar.badge.plus", L("sw.schedule")) { id, _ in next = .newEvent(id); offer = nil }) }
        return out
    }

    @ViewBuilder private func gallery(_ p: OrgProfileDTO) -> some View {
        if !p.gallery.isEmpty {
            Section { ShowGallery(photos: p.gallery) { photos = ShowViewer(photos: p.gallery, start: $0) }.bareRow() } header: { BlockHeader(title: L("sw.photos")).accessibilityIdentifier("company.photos") }
        }
    }

    /// Quién atiende cada tema. Tocarlo abre el chat, aunque todavía no compartamos un grupo; si es de mi gente, su ficha.
    @ViewBuilder private func contacts(_ p: OrgProfileDTO) -> some View {
        if !p.contacts.isEmpty {
            Section {
                ForEach(p.contacts) { c in
                    let known = d.person(id: c.userId), me = c.userId == d.me.id
                    HStack(spacing: 0) {
                        Button { if let known, isOwn || me { see(known) } else { write(c.userId) } } label: {
                            HStack(spacing: 12) {
                                Avatar(person: known ?? PersonDTO(id: c.userId, name: c.name, kind: "human", avatarUrl: c.avatarUrl), org: nil, size: 38)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(c.topic).foregroundStyle(Theme.textPrimary)
                                    Text([c.name, c.title ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).font(.subheadline).foregroundStyle(Theme.textSecondary).lineLimit(2)
                                }
                                Spacer(minLength: 0)
                            }
                            .frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).accessibilityElement(children: .combine)
                        .accessibilityHint(known != nil && (isOwn || me) ? L("info.person") : L("co.write", ["name": WelcomeCards.firstName(c.name)]))
                        .accessibilityIdentifier("company.contact.\(c.userId)")
                        if !me && !store.blockedUserIds.contains(c.userId) { bubble(c.userId, c.name, id: "company.contact.write.\(c.userId)") }
                    }
                    .listRowInsets(EdgeInsets(top: 3, leading: 16, bottom: 3, trailing: 6))
                    .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] + 50 }
                }
            } header: { BlockHeader(title: L("sw.contacts")).accessibilityIdentifier("company.contacts") }
        }
    }

    /// RUT, cámara de comercio, certificación bancaria, portafolio. El servidor manda solo los que puedo abrir.
    @ViewBuilder private func papers(_ p: OrgProfileDTO) -> some View {
        if !p.documents.isEmpty {
            let lock = !isOwn && p.documents.contains { $0.kind != .brochure }
            Section {
                ForEach(p.documents) { doc in
                    Button { open(doc, of: p.id) } label: { PaperRow(doc: doc, waiting: asking == doc.id) }
                        .buttonStyle(.plain).disabled(asking != nil).accessibilityIdentifier("company.paper.\(doc.kind.rawValue)")
                }
            } header: { BlockHeader(title: L("sw.papers"), icon: lock ? "lock.fill" : nil, hint: lock ? L("sw.papersSeen") : nil).accessibilityIdentifier("company.papers") }
        }
    }
    private func open(_ doc: OrgDocumentDTO, of org: String) {
        guard asking == nil else { return }
        asking = doc.id
        Task {
            do { paper = try await store.openPaper(doc, of: org); openedPaper = doc.id } catch { store.show(L10n.errorText(error)) }
            asking = nil
        }
    }

    // MARK: Lo que hay

    private func some<T>(_ list: [T], _ n: Int, _ id: String) -> [T] { whole.contains(id) ? list : Array(list.prefix(n)) }
    @ViewBuilder private func more(_ count: Int, _ n: Int, _ id: String) -> some View {
        if count > n {
            InfoMore(text: whole.contains(id) ? L("info.less") : L("info.seeAll", ["n": count]), id: "company.more.\(id)") {
                withAnimation { if whole.remove(id) == nil { whole.insert(id) } }
            }
            .frame(minHeight: 32)
        }
    }

    @ViewBuilder private func rows(_ list: [GroupRow], _ title: String, icon: String? = nil, hint: String? = nil, id: String) -> some View {
        if !list.isEmpty {
            let names = derived.names(d), lines = GroupLine.list(some(list, 6, id), issues: derived.open(store.issues), folds: store.groupFolds.keys)
            Section {
                ForEach(lines) { GroupLineView(line: $0, names: names, within: company, desk: desk) }
                more(list.count, 6, id)
            } header: { BlockHeader(title: title, count: list.count, icon: icon, hint: hint).accessibilityIdentifier("company.\(id)") }
        }
    }

    /// Su gente. Tocar a alguien abre su ficha, como en el resto de la app; el globo le escribe.
    @ViewBuilder private var people: some View {
        if !box.people.isEmpty {
            Section {
                ForEach(some(box.people, 5, "people")) { p in
                    HStack(spacing: 0) {
                        Button { see(p) } label: {
                            PersonPickRow(d: d, p: p, trailing: false, company: false).frame(minHeight: 44).accessibilityHint(L("info.person"))
                        }
                        .buttonStyle(.plain).accessibilityIdentifier("company.person.\(p.id)")
                        if canWrite(p) { bubble(p.id, p.name, id: "company.write.\(p.id)") }
                    }
                    .listRowInsets(EdgeInsets(top: 3, leading: 16, bottom: 3, trailing: 6))
                    // La línea entre personas empieza en su nombre, no en su foto.
                    .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] + 50 }
                }
                more(box.people.count, 5, "people")
            } header: { BlockHeader(title: L("cm.people"), count: box.people.count).accessibilityIdentifier("company.people") }
        }
    }
    private func canWrite(_ p: PersonDTO) -> Bool { PersonCardSheet.canMessage(p, me: d.me.id, blocked: store.blockedUserIds) }
    private func see(_ p: PersonDTO) { if cards.isBelow("person:" + p.id) { dismiss() } else { sheet = .person(p.id, "") } }
    private func bubble(_ user: String, _ name: String, id: String) -> some View {
        Button { write(user) } label: { Image(systemName: "bubble.left").foregroundStyle(Theme.accentText).frame(width: 44, height: 44).contentShape(Rectangle()) }
            .buttonStyle(.plain)
            .accessibilityLabel(L("co.write", ["name": WelcomeCards.firstName(name)])).accessibilityIdentifier(id)
    }

    @ViewBuilder private var communities: some View {
        let list = box.communities(d)
        if !list.isEmpty {
            Section {
                ForEach(some(list, 4, "communities")) { w in
                    Button { store.openCommunity(w.id) } label: {
                        HStack(spacing: 12) {
                            CommunityFace(company: Company(community: w), size: 34)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(w.name).foregroundStyle(Theme.textPrimary).lineLimit(1)
                                Text(box.role(in: w)).font(.subheadline).foregroundStyle(Theme.textSecondary).lineLimit(1)
                            }
                            Spacer(minLength: 4)
                            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary.opacity(0.6)).accessibilityHidden(true)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityIdentifier("company.community.\(w.id)")
                }
                more(list.count, 4, "communities")
            } header: { BlockHeader(title: L(isOwn ? "co.hosts" : "co.communities"), count: list.count) }
        }
    }

    // MARK: Ir y escribir

    private func go(_ r: Route) { store.push(r) }

    private func write(_ user: String) {
        Task { do { try await store.openDirect(with: user) } catch { store.show(L10n.errorText(error)) } }
    }

    /// En el directo con esa persona (se crea si no lo había), sin salir del perfil.
    private func withDirect(_ id: String, _ then: @escaping (String) -> Void) {
        guard !busy else { return }
        busy = true
        Task {
            do { then(try await store.directId(with: id)) } catch { store.show(L10n.errorText(error)) }
            busy = false
        }
    }
}

/// Con qué correo se sabe que es ella: el nombre lo escribe cada empresa, el dominio no se puede inventar.
private struct CompanyHandle: View {
    let org: OrganizationDTO?
    let own: Bool
    private var checked: Bool { org.map { $0.verification != "none" } ?? false }
    private var domain: String? { org.flatMap { $0.verifiedDomain ?? $0.mailDomain } }
    private var text: String? { domain.map { "@" + $0 } ?? (checked ? L("co.verified") : org != nil && !own ? L("sw.unproven") : nil) }
    var spoken: String? {
        if checked { return [L("co.verified"), domain].compactMap { $0 }.joined(separator: " ") }
        return domain.map { L("sw.provenHow", ["domain": $0]) } ?? (org != nil && !own ? L("sw.unprovenHow") : nil)
    }
    var body: some View {
        if let text {
            HStack(spacing: 4) {
                if checked { Image(systemName: "checkmark").font(.caption2.weight(.heavy)) }
                Text(verbatim: text).font(.caption.weight(.semibold)).lineLimit(1).truncationMode(.middle)
            }
            .foregroundStyle(checked ? Color(light: 0x14653F, dark: 0x7FD6A6) : Theme.textSecondary)
            .padding(.horizontal, 9).padding(.vertical, 3)
            .background(Capsule().fill(checked ? Color(hex: 0x1A7F51, alpha: 0.16) : Theme.textPrimary.opacity(0.07)))
        }
    }
}

/// Un papel: cómo se llama, qué es y de cuándo. Una cámara de comercio vieja lo dice.
private struct PaperRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let doc: OrgDocumentDTO
    let waiting: Bool
    var body: some View {
        let old = doc.isOld() ? Text(L("sw.paperOld")).font(.caption2.weight(.semibold)).foregroundStyle(Theme.accentText).lineLimit(1).fixedSize()
            .padding(.horizontal, 7).padding(.vertical, 2).background(Capsule().fill(Theme.accentText.opacity(0.12))) : nil
        HStack(spacing: 12) {
            Image(systemName: doc.kind == .brochure ? "book.closed" : "doc.text").foregroundStyle(Theme.accentText).frame(width: 28).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 7) { Text(doc.name).lineLimit(1); old }
                    VStack(alignment: .leading, spacing: 4) { Text(doc.name).lineLimit(typeSize.isAccessibilitySize ? 4 : 2); old }
                }
                .foregroundStyle(Theme.textPrimary)
                if let about = doc.about() { Text(about).font(.subheadline).foregroundStyle(Theme.textSecondary) }
            }
            Spacer(minLength: 4)
            if waiting { ProgressView() } else { Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary.opacity(0.6)).accessibilityHidden(true) }
        }
        .frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityHint(doc.isOld() ? L("sw.paperOldHow", ["n": OrgDocumentDTO.freshDays]) : "")
    }
}

/// El título de una parte de un perfil o de una comunidad, con cuántos son y lo que hay que saber: «🔒 Solo Xertify 1 · U. de
/// los Andes no los ve».
struct BlockHeader: View {
    var title: String
    var count = 0
    var icon: String? = nil
    var hint: String? = nil
    var body: some View {
        // Un solo texto: con nombres largos sigue en el renglón de abajo, no en dos columnas.
        (Text(icon.map { "\(Image(systemName: $0)) " } ?? "").font(.caption2.weight(.bold)) + Text(title)
            + Text(verbatim: count > 0 ? "  \(count)" : "").monospacedDigit().foregroundStyle(Theme.textSecondary)
            + Text(hint.map { "  \($0)" } ?? "").font(.footnote).fontWeight(.regular).foregroundStyle(Theme.textSecondary))
            .textCase(nil)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel([title, count > 0 ? "\(count)" : nil, hint].compactMap { $0 }.joined(separator: ", "))
            .accessibilityAddTraits(.isHeader)
    }
}
