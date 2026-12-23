import SwiftUI

/// Pestaña Grupos (CH125 · docs/GRUPOS.md): lo reciente o una tarjeta por empresa, con los asuntos abiertos bajo cada grupo. Los
/// directos, chats y sidechats viven en la pestaña DMs.
struct HomeView: View {
    @Environment(AppStore.self) private var store
    @State private var query = ""
    @State private var derived = GroupsDerived()
    @State private var desk = GroupsDesk()
    @State private var tab = HomeFilter.savedGroups
    /// «Recientes» (por defecto) o «Por empresa»; se recuerda en el dispositivo (UserDefaults `groupsView`).
    @State private var viewMode = GroupsViewMode.load()
    /// Correo fijado en la pantalla principal que se abrió (su vista previa).
    @State private var mailOpen: MailPinDTO?
    /// ¿Se ve esta lista? (pestaña Grupos sin nada empujado encima). Si no, sigue la copia agrupada del store.
    private var onScreen: Bool { store.tab == .home && store.homePath.isEmpty }

    /// Asuntos abiertos por conversación (sin los personales), en orden de urgencia.
    static func openByConversation(_ all: [String: IssueDTO]) -> [String: [IssueDTO]] {
        let tops: [IssueDTO] = IssueTasks.tops(all.values.filter { !$0.status.closed && $0.conversationId != nil }, all)
        var out: [String: [IssueDTO]] = [:]
        for i in tops { if let c = i.conversationId { out[c, default: []].append(i) } }
        return out.mapValues { $0.sorted(by: IssueSort.order) }
    }

    var body: some View {
        let d = store.data(visible: onScreen)
        Group {
            if let d { list(d) } else { ProgressView() }
        }
        .background(Theme.background.ignoresSafeArea())
        .navigationTitle(L("tab.groups"))
        // Título pequeño y buscador siempre visible: con el título grande y el buscador que se esconde al desplazar, volver
        // de un chat a veces dejaba el List y la barra de navegación en un bucle de maquetación (UISearchBar ↔ safe area ↔
        // UICollectionView; Grupos en blanco y la app congelada, desde 1.7.0 en iOS 26). Prueba: MailUITests.test5BackToHome.
        .navigationBarTitleDisplayMode(.inline)
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: L("grp.search"))
        // El mismo de Directos, y solo cuando hay algo por leer. Aparte de ✏️ y «＋», que son para escribir y crear.
        .toolbar { ToolbarItem(placement: .topBarLeading) { MarkAllReadButton(place: .groups, count: d.map(unread) ?? 0) } }
        .quickActions()
        .groupsDesk(desk)
        .onChange(of: viewMode) { _, m in GroupsViewMode.save(m) }
        .onChange(of: tab) { _, t in HomeFilter.saved = t }
    }

    private func unread(_ d: BootstrapDTO) -> Int { GroupNews.unread(derived.rows(d), wa: store.waInbox, workOnly: store.waWorkOnly) }

    private func list(_ d: BootstrapDTO) -> some View {
        let _ = PerfCounters.bump("home.body")
        let q = query.trimmingCharacters(in: .whitespaces), searching = !q.isEmpty
        let rows = derived.rows(d), home = derived.home(d), names = derived.names(d)
        let space = store.workspaceFilter.flatMap { id in d.workspaces.first { $0.id == id } }
        // Al buscar se busca en todo: ni el filtro ni la vista esconden resultados.
        let filter = searching ? HomeFilter.all : tab, unreadOnly = filter == .unread
        let byCompany = viewMode == .tree && !searching && space == nil && filter != .mentions
        let shown = (searching ? derived.found(d, q) : rows).filter { r in (space == nil || r.conv.workspaceId == space?.id) && (!unreadOnly || r.isPending) }
        // Tareas abiertas por conversación. Las de una tarea que veo no van sueltas: se cuentan en su chapita «☑ 1/3».
        let issues = derived.open(store.issues), folds = store.groupFolds.keys
        // WhatsApp movido a Grupos: mismas reglas de orden y separadores (sin espacio elegido ni en Menciones).
        let wa = space == nil ? WaInbox.rows(store.waInbox, place: WaInbox.groups, query: query, filter: filter, workOnly: store.waWorkOnly) : []
        let cards = byCompany ? self.cards(home, unreadOnly: unreadOnly, issues: issues, folds: folds) : []
        // Correos fijados en la pantalla principal: en «Fijados», junto a los chats fijados.
        let mailPins = filter == .all && !searching && space == nil && !MailPins.main(store.mailPins).isEmpty
        let nothing = rows.isEmpty && home.companies.isEmpty && home.communities.isEmpty && wa.isEmpty
        let order = byCompany ? cards.flatMap { [$0.id] + $0.box.shown(unreadOnly: unreadOnly).map(\.id) } : shown.map(\.id) + wa.map(\.inboxKey)
        return List {
            if !searching { top(unread: unread(d), mentions: GroupNews(rows).mentions) }
            notices(d, quiet: searching || filter != .all || space != nil)
            if let space { chosen(space) }
            if filter == .mentions {
                MentionsInboxSection()
            } else if nothing && !searching && filter == .all && space == nil {
                emptyState
            } else if byCompany {
                if !unreadOnly && cards.count > 1 {
                    loose(gap: 2, inset: 16) { CardsLine(companies: home.companies.count, communities: home.communities.count, cards: cards.map(\.id)) }
                }
                if mailPins {
                    Section { MailMainPinRows(open: $mailOpen) } header: { HomeHeader(title: L(InboxBucket.pinned.labelKey), identifier: "grp.bucket.pinned") }
                }
                // No son de ninguna empresa: van en su propia tarjeta.
                if !wa.isEmpty {
                    Section {
                        WaCardHead(count: wa.count)
                        ForEach(wa) { GroupLineView(line: .wa($0), names: names, desk: desk) }
                    }
                }
                ForEach(cards) { GroupCard(card: $0, names: names, desk: desk) }
                if !unreadOnly && home.companies.isEmpty { meet }
            } else {
                // Al buscar: primero la empresa que se llama así, para ir a su perfil; después sus grupos, y al final las personas
                // (tocar = escribirle) y los chats.
                if searching { CompanyHits(d: d, query: query) }
                recent(shown, wa: wa, names: names, issues: issues, folds: folds, query: q, mailPins: mailPins)
                if searching { QuickSearchSections(d: d, query: query, showGroups: false, showCompanies: false) }
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(byCompany ? .custom(14) : .default)
        // Los controles van pegados al buscador: sin el margen que la lista deja arriba caben más chats.
        .contentMargins(.top, 6, for: .scrollContent)
        // Las sub-filas de asuntos miden lo que su texto (no 44 pt).
        .environment(\.defaultMinListRowHeight, 1)
        .scrollContentBackground(.hidden)
        .animation(.spring(response: 0.45, dampingFraction: 0.9), value: order)
        .overlay {
            if searching && shown.isEmpty && wa.isEmpty && QuickSearch.run(d, query: query).isEmpty { ContentUnavailableView.search(text: query) }
            else if unreadOnly && shown.isEmpty && wa.isEmpty {
                ContentUnavailableView(L("home.empty.unread"), systemImage: "checkmark.seal").accessibilityIdentifier("home.tab.emptyState").allowsHitTesting(false)
            }
        }
        .refreshable { await store.refreshAll() }
        .task(id: "\(store.mailEnabled)|\(store.mailRevision)|\(store.me?.id ?? "")") { await MailConnectNudge.refresh(store) }
        // Accesos con logo: lo conectado y sus no leídos (caché de 60 s; WhatsApp también al cambiar).
        .task(id: "\(store.mailEnabled)|\(store.mailRevision)|\(store.waRevision)|\(store.me?.id ?? "")|\(store.tab == .home)") {
            guard store.tab == .home else { return }
            await store.channels.refresh(store)
        }
        .mailPinSheet($mailOpen, store: store)
    }

    private func cards(_ home: GroupsHome, unreadOnly: Bool, issues: [String: [IssueDTO]], folds: Set<String>) -> [GroupCardData] {
        home.cards(unreadOnly: unreadOnly).map { b in
            let folded = !unreadOnly && folds.contains(HomeCollapse.cardKey(b.id)), also = !folded && !unreadOnly && folds.contains(HomeCollapse.alsoKey(b.id))
            return GroupCardData(box: b, lines: folded ? [] : GroupLine.list(b.shown(unreadOnly: unreadOnly), issues: issues, folds: folds),
                                 also: also ? GroupLine.list(b.also, issues: issues, folds: folds) : nil, folded: folded, unreadOnly: unreadOnly)
        }
    }

    // MARK: Lo de arriba

    /// Cómo se ve la lista; debajo, los accesos con logo y «🔔 N» si los hay.
    @ViewBuilder private func top(unread: Int, mentions: Int) -> some View {
        let due = store.reminders.filter { (ISODate.parse($0.remindAt) ?? .distantFuture) <= Date() }.count
        if store.dndActive { loose { DndBanner() } }
        loose {
            VStack(alignment: .leading, spacing: 8) {
                GroupsTools(view: $viewMode, tab: $tab, unread: unread, mentions: mentions)
                if store.channels.hasAny || due > 0 {
                    HStack(spacing: 8) {
                        if store.channels.hasAny { ChannelAccessChips() }
                        if due > 0 { DueRemindersChip(due: due) }
                    }
                }
            }
        }
    }

    private func loose<V: View>(gap: CGFloat = 4, inset: CGFloat = 0, @ViewBuilder _ content: () -> V) -> some View {
        LooseSection(gap: gap, inset: inset, content: content)
    }

    /// Avisos entre los controles y los grupos. `quiet`: solo el de la conexión.
    @ViewBuilder private func notices(_ d: BootstrapDTO, quiet: Bool) -> some View {
        // Correo en el chat: «Comenta tus correos con el equipo · Conectar» (como Hoy en la web).
        if !quiet && MailConnectNudge.visible(store) { loose { MailConnectNudge() } }
        // CH102: «Configura tu empresa», una por relación que otra empresa abrió conmigo (docs/VIRALIDAD-EMPRESAS.md).
        if !quiet { CompanySetupList(setups: CompanySetups.all(d)) }
        if store.connection != .online { ConnectionBanner(connection: store.connection).clearRow(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 16)) }
    }

    /// Se llegó por un enlace a un espacio: solo sus grupos, y cómo volver a verlos todos.
    private func chosen(_ w: WorkspaceDTO) -> some View {
        HStack {
            Label(w.name, systemImage: "square.stack.3d.up").font(.subheadline.weight(.semibold))
            Spacer()
            Button(L("home.showAll")) { store.workspaceFilter = nil }
                .font(.subheadline)
                .accessibilityIdentifier("home.clearFilter")
        }
        .listRowBackground(Color.clear)
    }

    // MARK: Recientes

    /// Una sola lista con el orden de la bandeja y separadores discretos: Fijados · Sin leer · Recientes. Los chats de WhatsApp
    /// movidos a Grupos se intercalan en el mismo orden.
    @ViewBuilder private func recent(_ rows: [GroupRow], wa: [WaChatDTO], names: GroupNames, issues: [String: [IssueDTO]], folds: Set<String>, query: String, mailPins: Bool) -> some View {
        let split = InboxBucket.split(rows, conv: \.chat.sum)
        let buckets = WaInbox.mix(split, wa: wa, activity: { HomeOrder.activity($0.chat.sum) }, urgent: { $0.chat.sum.unreadMentions > 0 })
        if mailPins && !buckets.contains(where: { $0.bucket == .pinned }) {
            Section { MailMainPinRows(open: $mailOpen) } header: { HomeHeader(title: L(InboxBucket.pinned.labelKey), identifier: "grp.bucket.pinned") }
        }
        ForEach(buckets, id: \.bucket) { b in
            let lines = b.items.flatMap { item -> [GroupLine] in
                switch item {
                case .chaggu(let r): return GroupLine.list([r], issues: issues, folds: folds, query: query)
                case .wa(let w): return [.wa(w)]
                }
            }
            Section {
                ForEach(lines) { GroupLineView(line: $0, names: names, desk: desk) }
                if b.bucket == .pinned && mailPins { MailMainPinRows(open: $mailOpen) }
            } header: { HomeHeader(title: L(b.bucket.labelKey), identifier: "grp.bucket.\(b.bucket.rawValue)") }
        }
    }

    // MARK: Sin nada todavía

    /// Sin grupos: crear el primero o entrar con un código.
    private var emptyState: some View {
        Section {
            VStack(alignment: .leading, spacing: 10) {
                Text(L("grp.emptyTitle")).font(.headline).foregroundStyle(Theme.textPrimary)
                Text(L("grp.emptyBody")).font(.footnote).foregroundStyle(Theme.textSecondary)
                HStack(spacing: 10) {
                    Button { desk.sheet = .newGroup(.none) } label: { Label(L("grp.new"), systemImage: "plus") }
                        .primaryProminent()
                        .accessibilityIdentifier("groups.empty.new")
                    Button { desk.sheet = .joinCode } label: { Label(L("join.title"), systemImage: "ticket") }
                        .buttonStyle(.bordered)
                        .accessibilityIdentifier("groups.joinCode")
                }
            }
            .padding(.vertical, 6)
        }
    }

    /// Solo hay grupos de mi equipo: para qué sirve invitar a otra empresa.
    private var meet: some View {
        Section {
            VStack(alignment: .leading, spacing: 10) {
                Text(L("gh.meet")).font(.headline).foregroundStyle(Theme.textPrimary)
                Text(L("gh.meetHow")).font(.footnote).foregroundStyle(Theme.textSecondary)
                Button { desk.sheet = .newGroup(.company(nil)) } label: { Label(L("gh.withCompany"), systemImage: "plus") }
                    .primaryProminent()
                    .accessibilityIdentifier("home.meet")
            }
            .padding(.vertical, 6)
        }
    }
}

private extension View {
    /// Una fila sin fondo ni líneas: lo que va suelto entre las tarjetas.
    func clearRow(_ insets: EdgeInsets) -> some View { listRowBackground(Color.clear).listRowSeparator(.hidden).listRowInsets(insets) }
}

/// Lo que va suelto arriba de los grupos. Es una cabecera y no una fila: la lista recorta las filas en sus esquinas redondas.
struct LooseSection<Content: View>: View {
    var gap: CGFloat = 4
    var inset: CGFloat = 0
    @ViewBuilder var content: Content

    var body: some View {
        Section {} header: { content.textCase(nil).listRowInsets(EdgeInsets(top: 0, leading: inset, bottom: 0, trailing: inset)) }.listSectionSpacing(gap)
    }
}

/// La cabecera de los chats de WhatsApp en «Por empresa».
private struct WaCardHead: View {
    let count: Int
    var body: some View {
        HStack(spacing: 12) {
            WaIcon(size: 26).frame(width: 42, height: 42).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(verbatim: "WhatsApp").font(.headline).foregroundStyle(Theme.textPrimary)
                Text(L10n.count(count, "gh.chat", "gh.chats")).font(.footnote).foregroundStyle(Theme.textSecondary)
            }
            Spacer(minLength: 0)
        }
        .listRowInsets(EdgeInsets(top: 7, leading: 12, bottom: 7, trailing: 14))
        .listRowBackground(Theme.bubbleOther)
        .listRowSeparator(.hidden)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier("grp.section.whatsapp")
    }
}

/// Asunto abierto bajo su grupo: título, el primer nombre del responsable si no soy yo, la fecha límite (roja si
/// venció) o el estado si está en curso o esperando. El círculo para completarlo va a la izquierda (IssueCheck).
struct GroupIssueLine: View {
    @Environment(AppStore.self) private var store
    let issue: IssueDTO
    var body: some View {
        let f = IssueSort.flags(issue)
        let me = store.data?.me.id
        let owner = store.data.flatMap { d in issue.ownerId.flatMap { Naming.person(d, $0) } }
        let progress = issue.parentIssueId == nil ? IssueTasks.progress(store.issues, of: issue.id) : nil
        HStack(spacing: 6) {
            Text((issue.isRestricted ? "🔒 " : "") + issue.title).font(.caption).foregroundStyle(Theme.textPrimary).lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 4)
            if let progress {
                Text("☑ \(progress.done)/\(progress.total)").font(.caption2.weight(.bold)).monospacedDigit()
                    .foregroundStyle(progress.done == progress.total ? Theme.doneGreen : Theme.textSecondary).fixedSize()
            }
            if let owner, owner.id != me {
                Text(String(owner.name.split(separator: " ").first ?? Substring(owner.name)))
                    .font(.caption2).foregroundStyle(Theme.textSecondary).lineLimit(1).fixedSize()
            }
            if issue.dueDate != nil {
                Text(f.overdue ? L("issue.overdue") : f.dueToday ? L("issue.today") : IssueSort.dueLabel(issue))
                    .font(.caption2.weight(f.overdue ? .semibold : .regular)).foregroundStyle(f.overdue ? .red : Theme.textSecondary)
                    .lineLimit(1).fixedSize()
            } else if issue.status == .in_progress || issue.status == .waiting {
                Text(L("issue.st.\(issue.status.rawValue)")).font(.caption2.weight(.semibold))
                    .foregroundStyle(issue.status == .waiting ? Color.purple : Theme.accentText).lineLimit(1).fixedSize()
            }
        }
        .frame(minHeight: 22)
        .accessibilityElement(children: .combine)
    }
}

struct IdBox: Identifiable { let id: String }

/// Toque de una fila hecha con Button en una List: resalta como una celda, sin tomar el estilo de botón.
struct RowPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background(RoundedRectangle(cornerRadius: 8).fill(Theme.textSecondary.opacity(configuration.isPressed ? 0.12 : 0)).padding(-4))
    }
}

/// Chip de asuntos de un grupo en Grupos.
struct IssuesToggle: Equatable {
    var count: Int
    var overdue: Int
    var expanded: Bool
}

/// Asuntos activos bajo un grupo: conteo del chip y búsqueda.
enum GroupIssues {
    /// Activos que conozco (o el conteo del servidor si aún no los cargué) y cuántos vencieron.
    static func summary(_ list: [IssueDTO], serverCount: Int, now: Date = Date()) -> (count: Int, overdue: Int) {
        let active = list.filter { !$0.status.closed }
        let overdue = active.filter { IssueSort.flags($0, now: now).overdue }.count
        return (active.isEmpty ? max(0, serverCount) : active.count, overdue)
    }

    /// Asuntos cuyo título coincide con la búsqueda (sin tildes ni mayúsculas).
    static func matching(_ list: [IssueDTO], query: String) -> [IssueDTO] {
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return [] }
        return list.filter { $0.title.range(of: q, options: [.caseInsensitive, .diacriticInsensitive]) != nil }
    }
}

/// Encabezado de sección en mayúsculas con botón + opcional (como EMPRESAS Y ESPACIOS / CHATS de la web).
struct HomeHeader: View {
    var title: String
    var action: (label: String, run: () -> Void)? = nil
    var identifier: String? = nil
    var body: some View {
        HStack {
            Text(title).font(.caption.weight(.bold)).textCase(.uppercase).foregroundStyle(Theme.textSecondary)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier(action == nil ? (identifier ?? "") : "")
            Spacer()
            if let action {
                Button(action: action.run) { Image(systemName: "plus").font(.subheadline.weight(.bold)) }
                    .accessibilityLabel(action.label)
                    .accessibilityIdentifier(identifier ?? "")
                    .frame(minWidth: 44, minHeight: 32)
            }
        }
    }
}

/// Badge «@» junto a los no leídos cuando me mencionaron.
struct MentionBadge: View {
    var body: some View {
        Text(L("mention.badge")).font(.caption2.weight(.heavy)).foregroundStyle(.white)
            .frame(width: 20, height: 18)
            .background(Capsule().fill(Theme.badgeFallback))
            .accessibilityHidden(true)
            .accessibilityIdentifier("home.mentionBadge")
    }
}

struct UnreadPill: View {
    var count: Int
    var color: Color? = nil
    var muted = false
    var body: some View {
        Text(count > 99 ? "99+" : "\(count)")
            .font(.caption2.weight(.bold)).foregroundStyle(.white)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(Capsule().fill(muted ? Theme.badgeMuted : (color ?? Theme.badgeFallback)))
            .accessibilityHidden(true)
    }
}

/// Ícono de conversación: la cara del grupo (GroupFace), foto, persona, varias personas, ⑂ o consulta lateral.
struct ConvIcon: View {
    var d: BootstrapDTO
    var c: ConversationDTO
    var size: CGFloat = 30
    /// Con quién es, si quien la pinta ya lo sabe.
    var who: GroupWho? = nil
    /// La insignia de la esquina (el logo o el candado) sobre la cara de un grupo.
    var badge = true
    var body: some View {
        if Naming.isGroupRow(c) && c.parentId == nil {
            GroupFace(c: c, who: who ?? Companies.who(d, c), size: size, badge: badge)
        } else if let photo = c.avatarUrl, MediaURL.absolute(photo) != nil {
            Avatar(name: Naming.title(d, c), org: nil, size: size, photo: photo, fill: PersonColor.fill(c.id))
        } else if c.kind == .direct, let other = Naming.otherInDirect(d, c) {
            Avatar(person: other, org: Naming.org(d, other.orgId), size: size)
        } else if Naming.isSide(c) {
            glyph("bubble.left.and.text.bubble.right", fg: Theme.sideText, bg: Theme.sideFill)
        } else if c.kind == .multi {
            StackedAvatars(d: d, c: c, box: size)
        } else {
            glyph("bubble.left.and.bubble.right")
        }
    }

    private func glyph(_ name: String, fg: Color = Theme.accentText, bg: Color = Theme.orange.opacity(0.12)) -> some View {
        Image(systemName: name)
            .font(.system(size: size * 0.45, weight: .semibold))
            .foregroundStyle(fg)
            .frame(width: size, height: size)
            .background(RoundedRectangle(cornerRadius: size * 0.28).fill(bg))
            .accessibilityHidden(true)
    }
}

struct ConnectionBanner: View {
    var connection: AppStore.Connection
    var body: some View {
        HStack(spacing: 8) {
            if connection == .connecting { ProgressView().controlSize(.small) } else { Image(systemName: "wifi.slash") }
            Text(connection == .connecting ? L("conn.connecting") : L("conn.offline")).font(.footnote)
        }
        .foregroundStyle(Theme.textSecondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("conn.banner")
    }
}

/// Bandeja «Menciones» (pestaña de Inicio): mis menciones recientes con el texto resaltado; tocar abre el mensaje.
struct MentionsInboxSection: View {
    @Environment(AppStore.self) private var store
    @State private var items: [MentionItem] = []
    @State private var hasMore = false
    @State private var loading = false
    @State private var error: String?

    var body: some View {
        Section {
            if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            if items.isEmpty && !loading && error == nil {
                Text(L("mention.empty")).foregroundStyle(Theme.textSecondary).accessibilityIdentifier("mention.empty")
            }
            if let d = store.data {
                ForEach(items) { it in row(d, it) }
            }
            if loading { ProgressView().frame(maxWidth: .infinity) }
            if hasMore && !loading {
                Button(L("mention.loadMore")) { Task { await load(more: true) } }.accessibilityIdentifier("mention.loadMore")
            }
        } header: { HomeHeader(title: L("mention.inbox")) }
        .task { await load(more: false) }
    }

    private func row(_ d: BootstrapDTO, _ it: MentionItem) -> some View {
        let conv = store.meta(it.conversationId)
        let title = conv.map { Naming.title(d, $0) } ?? ""
        return Button {
            store.jumpTo[it.conversationId] = .init(seq: it.message.seq)
            store.navigate(to: .conversation(it.conversationId))
        } label: {
            HStack(alignment: .top, spacing: 10) {
                AuthorFace(d: d, message: it.message, size: 36)
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 4) {
                        Text(Naming.author(d, it.message) ?? "").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                        if !title.isEmpty { Text(L("mention.inConv", ["name": title])).font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(1) }
                        Spacer(minLength: 4)
                        Text(L10n.timeLabel(it.createdAt)).font(.caption2).foregroundStyle(Theme.textSecondary)
                    }
                    Text(MentionText.attributed(AttributedString(it.message.body), text: it.message.body, mentions: it.message.mentions, mine: false, links: false))
                        .font(.subheadline).lineLimit(3).foregroundStyle(Theme.textPrimary)
                }
                if !it.read { Circle().fill(Theme.orange).frame(width: 8, height: 8).padding(.top, 6).accessibilityLabel(L("home.tab.unread")) }
            }
            .padding(.vertical, 2)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("mention.item.\(it.message.id)")
    }

    private func load(more: Bool) async {
        loading = true
        defer { loading = false }
        do {
            let page = try await store.loadMentions(before: more ? items.last?.createdAt : nil)
            items = more ? items + page.mentions.filter { n in !items.contains { $0.id == n.id } } : page.mentions
            hasMore = page.hasMore
            error = nil
        } catch { self.error = L10n.errorText(error) }
    }
}
