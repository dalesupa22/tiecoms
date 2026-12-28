import SwiftUI

/// Una comunidad (CH125 · Community.tsx, CommunityGroups.tsx y CommunityShow.tsx de la web; docs/GRUPOS.md): con qué se presenta,
/// quién pide entrar, lo que ofrece, sus grupos y sus fotos. A los públicos se entra de una; a los privados se les pide entrar.
struct CommunityView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    let communityId: String
    @State private var derived = GroupsDerived()
    @State private var load = InfoLoad.wait
    @State private var gone = false
    /// Lo que está en camino: el grupo al que entro o la persona a la que respondo.
    @State private var busy: Set<String> = []
    @State private var everyone = false
    @State private var card: IdBox?
    @State private var directory = false
    @State private var offer: OfferSheet.Card?
    @State private var photos: ShowViewer?

    private var onScreen: Bool { store.currentPath.last == .community(communityId) }

    var body: some View {
        let d = store.data(visible: onScreen), ws = d?.workspaces.first { $0.id == communityId && $0.isCommunity }
        Group {
            if let d, let ws, !gone { list(d, ws) }
            else if d != nil && (gone || load != .wait) { ContentUnavailableView(L("cm.notFound"), systemImage: "person.3").accessibilityIdentifier("community.gone") }
            else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .background(Theme.background.ignoresSafeArea())
        .navigationTitle(ws?.name ?? "")
        .navigationBarTitleDisplayMode(.inline)
        // Al abrirla y cada vez que vuelve la conexión: lo que cambió mientras tanto no llegó por el socket.
        .task(id: store.connection == .online) { await reload() }
        .onChange(of: store.communities[communityId]) { old, new in
            // Con la página abierta, avisa cuando me aceptan en un grupo que pedí.
            for g in new?.accepted(since: old) ?? [] {
                store.show(L("cm.accepted", ["name": g.name]), action: L("cm.openGroup")) { store.push(.conversation(g.id)) }
            }
        }
        // Entré a un grupo desde otra parte, o me sacaron: eso solo cambia mis chats, y aquí se ofrecería «Entrar» donde ya toca pedirlo.
        .onChange(of: d.map { d in Set(d.conversations.filter { $0.workspaceId == communityId }.map(\.id)) }) { old, new in
            if old != nil, new != nil { Task { await reload() } }
        }
        .sheet(item: $card) { PersonCardSheet(personId: $0.id).presentationDetents([.medium, .large]) }
        .sheet(isPresented: $directory) { CommunityDirectory(communityId: communityId) }
        .sheet(item: $offer) { o in
            if let d = store.data, let ws { OfferSheet(offer: o.offer, name: ws.name, color: color(ws), actions: interest(o.offer, d), busy: !busy.isEmpty) }
        }
        .showViewer($photos)
    }

    private func color(_ ws: WorkspaceDTO) -> Color { Color(css: Company(community: ws).communityColor ?? "") }

    private func reload() async {
        do {
            try await store.loadCommunity(communityId)
            gone = false; load = .ok
        } catch {
            guard !Task.isCancelled else { return }
            if let status = (error as? ApiRequestError)?.status, [400, 403, 404].contains(status) { gone = true }
            load = .failed
        }
    }

    /// Una acción que tarda: su botón espera y, si falla, se dice por qué.
    private func work(_ id: String, _ run: @escaping () async throws -> Void) {
        guard busy.insert(id).inserted else { return }
        Haptics.tap()
        Task {
            do { try await run() } catch { store.show(L10n.errorText(error)) }
            busy.remove(id)
        }
    }

    private func list(_ d: BootstrapDTO, _ ws: WorkspaceDTO) -> some View {
        let company = Company(community: ws), page = store.communities[communityId]
        let chats = Dictionary(derived.rows(d).filter { $0.conv.workspaceId == communityId }.map { ($0.id, $0.chat) }, uniquingKeysWith: { a, _ in a })
        return List {
            top(d, ws, company, page?.show)
            if let page {
                if !page.waiting.isEmpty { asks(d, page.waiting) }
                if let offers = page.show?.offers, !offers.isEmpty { strip(offers, color(ws)) }
                if !page.news.isEmpty { Section { lines(d, page.news, company, chats) } }
                block(L("cm.yours"), nil, d, page.yours, company, chats)
                block(L("cm.openOnes"), L("cm.openOnesHint"), d, page.open, company, chats)
                block(L("cm.closedOnes"), L("cm.closedOnesHint"), d, page.closed, company, chats)
                if !page.groups.contains(where: { !$0.isAnnouncements }) {
                    Text(L("cm.noGroups")).font(.subheadline).foregroundStyle(Theme.textSecondary).accessibilityIdentifier("community.none")
                }
                if let gallery = page.show?.gallery, !gallery.isEmpty {
                    Section { ShowGallery(photos: gallery) { photos = ShowViewer(photos: gallery, start: $0) }.bareRow() } header: { BlockHeader(title: L("sw.photos")).accessibilityIdentifier("community.photos") }
                }
            } else {
                InfoNothing(load: load == .ok ? .wait : load, text: "") { load = .wait; Task { await reload() } }
            }
        }
        .showList()
        .listSectionSpacing(.custom(18))
        .contentMargins(.top, cover(ws, page?.show) == nil ? 6 : 0, for: .scrollContent)
        .environment(\.defaultMinListRowHeight, 1)
        .animation(.spring(response: 0.45, dampingFraction: 0.9), value: page.map { $0.waiting.map(\.id) + $0.groups.map { $0.id + ($0.joined ? "+" : "-") } })
        .refreshable { await reload() }
    }

    // MARK: Arriba

    /// La portada: la que trae la página o, mientras llega, la que ya venía en la lista.
    private func cover(_ ws: WorkspaceDTO, _ show: CommunityShowDTO?) -> ShowPhotoDTO? {
        show.map(\.cover) ?? ws.community?.coverUrl.map { ShowPhotoDTO(id: $0, url: $0) }
    }

    /// Con portada, su cara va montada encima; sin ella, la tarjeta con su color.
    @ViewBuilder private func top(_ d: BootstrapDTO, _ ws: WorkspaceDTO, _ company: Company, _ show: CommunityShowDTO?) -> some View {
        let orgs = CommunityDTO.companies(d, ws.memberIds)
        if let cover = cover(ws, show) {
            Section {} header: {
                VStack(alignment: .leading, spacing: 9) {
                    ShowHead(size: 64, round: true) {
                        ShowCover(photo: cover, color: color(ws)) { photos = ShowViewer(photos: [cover]) }
                    } face: { CommunityFace(company: company, size: 64) } side: { who(orgs) }
                    hero(ws, orgs, ring: Theme.background) { name(ws) }
                        .padding(.horizontal, 20)
                    if let show { ShowSites(show: show, name: ws.name).padding(.horizontal, 20) }
                }
                .edgeToEdge()
            }
        } else {
            Section {
                VStack(alignment: .leading, spacing: 12) {
                    hero(ws, orgs, ring: company.tint) { HStack(spacing: 14) { CommunityFace(company: company, size: 64); name(ws); Spacer(minLength: 0) } }
                    if let show { ShowSites(show: show, name: ws.name) }
                    who(orgs)
                }
            }
            .listRowInsets(EdgeInsets(top: 14, leading: 16, bottom: 14, trailing: 16))
            .listRowBackground(company.tint)
        }
    }
    private func name(_ ws: WorkspaceDTO) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(ws.name).font(.title2.weight(.bold)).foregroundStyle(Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
            BoxTag(text: L("cm.kind"))
        }
    }

    /// Quiénes son: las empresas con lo que ofrecen y las personas. Con una sola empresa, solo las personas.
    private func who(_ orgs: [Company]) -> some View {
        Button { directory = true } label: { ShowSideButton(text: L(orgs.count > 1 ? "sw.directory" : "cm.people"), icon: orgs.count > 1 ? "building.2" : "person.2") }
            .buttonStyle(QuietButtonStyle()).accessibilityIdentifier("community.directory")
    }

    private func hero(_ ws: WorkspaceDTO, _ orgs: [Company], ring: Color, @ViewBuilder _ name: () -> some View) -> some View {
        let about = ws.community?.description ?? ""
        let people = L10n.count(ws.memberIds.count, "cm.person", "cm.persons"), firms = orgs.count > 1 ? L10n.count(orgs.count, "co.count", "co.counts") : ""
        let few = HStack(spacing: -4) { ForEach(orgs.prefix(5)) { CompanyMark(company: $0, size: 20).background(RoundedRectangle(cornerRadius: 7).fill(ring).padding(-1.5)) } }
        return VStack(alignment: .leading, spacing: 9) {
            name()
            if !about.isEmpty { Text(about).font(.subheadline).foregroundStyle(Theme.textPrimary).fixedSize(horizontal: false, vertical: true) }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 7) { Text(people); if !firms.isEmpty { Text(verbatim: "·"); few; Text(firms) } }
                VStack(alignment: .leading, spacing: 6) { Text(people); if !firms.isEmpty { HStack(spacing: 7) { few; Text(firms) } } }
            }
            .font(.subheadline).foregroundStyle(Theme.textSecondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([ws.name, L("cm.kind"), about, people, orgs.count > 1 ? orgs.map(\.name).formatted(.list(type: .and).locale(L10n.locale)) : ""].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("community.hero")
    }

    // MARK: Lo que ofrece

    /// En una tira de un renglón, de borde a borde: se ve al entrar y no empuja los grupos.
    private func strip(_ offers: [OrgOfferDTO], _ color: Color) -> some View {
        Section {} header: {
            VStack(alignment: .leading, spacing: 8) {
                BlockHeader(title: L("sw.offers")).padding(.horizontal, 36).accessibilityIdentifier("community.offers")
                OfferStrip(list: offers, color: color) { offer = .init(offer: $0) }
            }
            .edgeToEdge()
        }
    }

    /// «Me interesa» le escribe a quien la administra. El mensaje queda escrito, sin enviar.
    private func interest(_ o: OrgOfferDTO, _ d: BootstrapDTO) -> [InfoAction] {
        let admins = store.communities[communityId]?.adminIds ?? []
        guard let who = admins.lazy.compactMap({ d.person(id: $0) }).first(where: { PersonCardSheet.canMessage($0, me: d.me.id, blocked: store.blockedUserIds) }) else { return [] }
        return [InfoAction(id: "offer.ask", icon: "bubble.left.fill", label: L("sw.interested")) {
            work("offer") { store.openChat(try await store.directId(with: who.id), writing: L("sw.askText", ["who": WelcomeCards.firstName(who.name), "offer": o.name])) }
        }]
    }

    // MARK: Quién pide entrar

    private func asks(_ d: BootstrapDTO, _ all: [CommunityDTO.Waiting]) -> some View {
        Section {
            Text(L10n.count(all.count, "cm.wantOne", "cm.wantMany")).font(.subheadline.weight(.bold)).foregroundStyle(Theme.accentText)
                .listRowInsets(EdgeInsets(top: 12, leading: 16, bottom: 4, trailing: 16)).listRowSeparator(.hidden)
                .accessibilityAddTraits(.isHeader).accessibilityIdentifier("community.asks")
            ForEach(everyone ? all : Array(all.prefix(3))) { ask(d, $0) }
            if !everyone && all.count > 3 {
                InfoMore(text: L("cm.seeMore", ["n": all.count - 3]), id: "community.asks.more") { withAnimation { everyone = true } }.frame(minHeight: 44)
                    .listRowInsets(EdgeInsets(top: 0, leading: 16, bottom: 4, trailing: 16)).listRowSeparator(.hidden)
            }
        }
        .listRowBackground(ZStack { Theme.row; Theme.accentText.opacity(0.07) })
    }

    private func ask(_ d: BootstrapDTO, _ x: CommunityDTO.Waiting) -> some View {
        let p = d.person(id: x.ask.userId), org = p.flatMap { Naming.org(d, $0.orgId) }, name = p?.name ?? L("chat.formerParticipant"), wait = busy.contains(x.id)
        let buttons = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        return VStack(alignment: .leading, spacing: 9) {
            Button { card = IdBox(id: x.ask.userId) } label: {
                HStack(spacing: 11) {
                    Avatar(person: p, org: org, size: 38)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(name).font(.callout.weight(.semibold)).foregroundStyle(Theme.textPrimary).lineLimit(1)
                        HStack(spacing: 4) {
                            Image(systemName: "lock.fill").font(.caption2)
                            Text([x.group.name, org.map { Companies.short($0.name) } ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")).lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                        }
                        .font(.footnote).foregroundStyle(Theme.textSecondary)
                    }
                    Spacer(minLength: 0)
                }
                .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).disabled(p == nil)
            .accessibilityLabel([name, x.group.name, org?.name ?? ""].filter { !$0.isEmpty }.joined(separator: ", "))
            .accessibilityHint(L("info.person"))
            buttons {
                Button { answer(x, name, yes: false) } label: { choice(L("cm.notNow")) }
                    .buttonStyle(QuietButtonStyle())
                    .accessibilityLabel("\(L("cm.notNow")): \(name)").accessibilityIdentifier("community.no.\(x.ask.userId)")
                Button { answer(x, name, yes: true) } label: { choice(L("cm.accept")) }
                    .primaryProminent()
                    .accessibilityLabel("\(L("cm.accept")): \(name)").accessibilityIdentifier("community.yes.\(x.ask.userId)")
            }
            .buttonBorderShape(.capsule).disabled(wait).opacity(wait ? 0.55 : 1)
            .padding(.leading, typeSize.isAccessibilitySize ? 0 : 49)
        }
        .listRowInsets(EdgeInsets(top: 5, leading: 16, bottom: 9, trailing: 16))
        .listRowSeparator(.hidden)
    }
    private func choice(_ text: String) -> some View { Text(text).font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 28) }

    private func answer(_ x: CommunityDTO.Waiting, _ name: String, yes: Bool) {
        let id = communityId, group = x.group.id, user = x.ask.userId, words = ["name": WelcomeCards.firstName(name), "group": x.group.name]
        work(x.id) {
            try await store.answerCommunityRequest(id, group, user: user, accept: yes)
            guard !yes else { store.show(L("cm.letIn", words)); return }
            // A quien no entra no se le avisa: mientras se lea el aviso, se puede devolver.
            store.show(L("cm.notIn", words)) {
                Task { do { try await store.answerCommunityRequest(id, group, user: user, accept: nil) } catch { store.show(L10n.errorText(error)) } }
            }
        }
    }

    // MARK: Los grupos

    @ViewBuilder private func block(_ title: String, _ hint: String?, _ d: BootstrapDTO, _ groups: [CommunityGroupDTO], _ company: Company, _ chats: [String: InboxChat]) -> some View {
        if !groups.isEmpty { Section { lines(d, groups, company, chats) } header: { BlockHeader(title: title, hint: hint) } }
    }

    private func lines(_ d: BootstrapDTO, _ groups: [CommunityGroupDTO], _ company: Company, _ chats: [String: InboxChat]) -> some View {
        ForEach(groups) { g in
            line(d, g, company, chats[g.id])
                .listRowInsets(EdgeInsets(top: 9, leading: 16, bottom: 9, trailing: 14))
                .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] + 54 }
        }
    }

    /// Los míos abren su chat; en los demás, el botón dice qué hay que hacer para entrar.
    @ViewBuilder private func line(_ d: BootstrapDTO, _ g: CommunityGroupDTO, _ company: Company, _ chat: InboxChat?) -> some View {
        let conv = chat?.conv ?? store.meta(g.id), name = g.title(conv), about = g.about(d)
        let tag = !g.isOpen && (g.joined || g.access == "hidden") ? L(g.access == "hidden" ? "cm.access.hidden" : "cm.access.private") : nil
        let spoken = [name, tag ?? (g.isOpen ? nil : L("cm.access.private")), about, chat.flatMap { $0.count > 0 ? InboxCount.spokenMessages($0.count) : nil }].compactMap { $0 }.joined(separator: ", ")
        let face = HStack(spacing: 12) {
            CommunityGroupFace(g: g, company: company, size: 42)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 7) {
                    Text(name).font(.callout.weight(.semibold)).foregroundStyle(Theme.textPrimary).lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                    if let tag { BoxTag(text: tag) }
                }
                Text(about).font(.footnote).foregroundStyle(Theme.textSecondary).lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
            }
            Spacer(minLength: 4)
        }
        if g.joined {
            Button { store.push(.conversation(g.id)) } label: {
                HStack(spacing: 6) { face; if let chat { ChatCount(n: chat.count, level: chat.level) } }.frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(RowPressStyle())
            .accessibilityLabel(spoken).accessibilityIdentifier("community.group.\(g.id)")
            .contextMenu {
                Button { store.push(.conversation(g.id)) } label: { Label(L("cm.openGroup"), systemImage: "arrow.right") }
                Button { store.push(.details(g.id)) } label: { Label(L("info.group"), systemImage: "info.circle") }
            }
        } else {
            (typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10)) : AnyLayout(HStackLayout(spacing: 6))) {
                face.accessibilityElement(children: .ignore).accessibilityLabel(spoken).accessibilityIdentifier("community.group.\(g.id)")
                enter(g, name).buttonBorderShape(.capsule).disabled(busy.contains(g.id)).opacity(busy.contains(g.id) ? 0.55 : 1)
            }
            .frame(minHeight: 44)
        }
    }

    @ViewBuilder private func enter(_ g: CommunityGroupDTO, _ name: String) -> some View {
        let id = communityId
        if g.requested {
            Menu {
                Button(role: .destructive) { work(g.id) { try await store.cancelCommunityRequest(id, g.id) } } label: { Label(L("cm.askCancel"), systemImage: "arrow.uturn.backward") }
            } label: {
                HStack(spacing: 5) { Image(systemName: "checkmark").font(.caption2.weight(.bold)); Text(L("cm.askSent")) }
                    .font(.footnote.weight(.semibold)).foregroundStyle(Theme.textPrimary).fixedSize()
                    .padding(.horizontal, 12).frame(minHeight: 34).overlay(Capsule().strokeBorder(Theme.textSecondary.opacity(0.35)))
                    .frame(minHeight: 44).contentShape(Rectangle())
            }
            .accessibilityLabel("\(L("cm.askSent")): \(name)").accessibilityIdentifier("community.asked.\(g.id)")
        } else if !g.asksToEnter {
            Button { work(g.id) { try await store.joinCommunityGroup(id, g.id); store.push(.conversation(g.id)) } } label: { go(L("cm.joinGroup")) }
                .primaryProminent()
                .accessibilityLabel("\(L("cm.joinGroup")): \(name)").accessibilityIdentifier("community.join.\(g.id)")
        } else {
            Button {
                work(g.id) {
                    // Mientras miraba la lista pudieron volverlo público: entonces entra de una.
                    if try await store.requestCommunityGroup(id, g.id) { store.push(.conversation(g.id)) } else { store.show(L("cm.asked", ["name": name])) }
                }
            } label: { go(L("cm.ask")) }
                .buttonStyle(QuietButtonStyle())
                .accessibilityLabel("\(L("cm.ask")): \(name)").accessibilityIdentifier("community.ask.\(g.id)")
        }
    }
    private func go(_ text: String) -> some View { Text(text).font(.footnote.weight(.semibold)).fixedSize().frame(minHeight: 28) }
}

/// Un grupo dentro de su comunidad: su foto, el megáfono de los avisos, el candado de uno privado o su «#».
private struct CommunityGroupFace: View {
    var g: CommunityGroupDTO
    var company: Company
    var size: CGFloat
    var body: some View {
        let tint: (fill: Color, ink: Color) = g.isAnnouncements ? company.tile : g.isOpen ? GroupColor.tint(g.id) : (Theme.bubbleOther, Theme.textSecondary)
        TintedTile(tint: tint, size: size) { Image(systemName: g.isAnnouncements ? "megaphone.fill" : g.isOpen ? "number" : "lock.fill") }
            .overlay {
                if let url = MediaURL.absolute(g.avatarUrl) {
                    RemoteImage(url: url) { $0.resizable().scaledToFill().frame(width: size, height: size).clipShape(RoundedRectangle(cornerRadius: size * 0.28)).background(Theme.row) }
                }
            }
            .accessibilityHidden(true)
    }
}
