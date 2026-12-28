import SwiftUI

// Las piezas de Grupos (CH125 · GroupsHome.tsx de la web; docs/GRUPOS.md): «Recientes | Por empresa», las filas y la tarjeta de
// cada empresa. Qué va en cada una lo decide Core/GroupsHome.swift; aquí solo se pinta.
//
// Un mensaje nuevo rehace el snapshot entero, así que cada tarjeta y cada fila se comparan con lo que ya mostraban: solo se
// vuelve a pintar la que cambió.

// MARK: - Lo que comparten las pantallas de grupos

/// Hojas que se abren desde Grupos (botones «+», menús de pulsación larga y estado vacío).
enum GroupsSheet: Identifiable {
    case newGroup(NewGroupPreset), invite(InviteTarget), newIssue(String), issues(String), joinCode
    var id: String {
        switch self {
        case .newGroup(let p): return "new-\(p)"
        case .invite(let t): return "inv-\(t)"
        case .newIssue(let c): return "issue-\(c)"
        case .issues(let c): return "issues-\(c)"
        case .joinCode: return "join"
        }
    }
}

/// Lo que abren las filas de una pantalla: ellas solo lo guardan, no lo leen al pintarse.
@MainActor @Observable final class GroupsDesk {
    var sheet: GroupsSheet?
    /// Grupo por archivar (confirmación).
    var archiving: ConversationDTO?

    func create(_ b: GroupBox) {
        switch b.kind {
        case .own: sheet = .newGroup(.org(b.id))
        // Con una empresa a la que solo encuentro en grupos de varias todavía no hay relación: el primer grupo la abre.
        case .company: sheet = .newGroup(b.space == nil ? .withCompany(b.company?.name ?? "") : .company(b.id))
        case .shared, .community: break
        }
    }
    func invite(_ b: GroupBox) {
        if b.kind == .own { sheet = .invite(.org(b.id)) } else if let w = b.space { sheet = .invite(.workspace(w.id)) }
    }
}

extension View {
    func groupsDesk(_ desk: GroupsDesk) -> some View { modifier(GroupsDeskHost(desk: desk)) }
}

private struct GroupsDeskHost: ViewModifier {
    @Environment(AppStore.self) private var store
    @Bindable var desk: GroupsDesk
    func body(content: Content) -> some View {
        content
            .confirmationDialog(desk.archiving.flatMap { c in store.data.map { L("groups.archiveConfirm", ["name": Naming.title($0, c)]) } } ?? "",
                                isPresented: Binding(get: { desk.archiving != nil }, set: { if !$0 { desk.archiving = nil } }), titleVisibility: .visible) {
                Button(L("groups.archive"), role: .destructive) {
                    guard let c = desk.archiving else { return }
                    Task {
                        do { try await store.archiveGroup(c.id); store.show(L("groups.archived")) } catch { store.show(L10n.errorText(error)) }
                    }
                }
                Button(L("common.cancel"), role: .cancel) { desk.archiving = nil }
            }
            .sheet(item: $desk.sheet) { s in
                switch s {
                case .newGroup(let p): NewGroupSheet(preset: p)
                // Un grupo: «Agregar al grupo» con invitar (SPEC-invitar); espacio o empresa: «Invitar a…».
                case .invite(.group(let id)): AddMembersSheet(conversationId: id)
                case .invite(let t): InviteSheet(target: t)
                case .newIssue(let c): NewIssueSheet(conversationId: c, origin: nil)
                case .issues(let c): ConversationIssuesSheet(conversationId: c)
                case .joinCode: JoinWithCodeSheet()
                }
            }
    }
}

/// Qué está plegado, igual en Grupos y en el perfil de una empresa: una sola para toda la app.
@MainActor @Observable final class GroupFolds {
    private(set) var keys = HomeCollapse.load()
    func change(_ f: (inout Set<String>) -> Void) {
        withAnimation(.easeInOut(duration: 0.2)) { f(&keys) }
        HomeCollapse.save(keys)
    }
    func toggle(_ key: String) { change { if $0.remove(key) == nil { $0.insert(key) } } }
}

/// Tarjetas plegadas (`org:`), las que muestran los grupos que comparten con otras empresas (`also:`) y los grupos con sus
/// tareas a la vista (`iss:`). Se recuerda en este dispositivo.
enum HomeCollapse {
    static let key = "tc.home.collapsed"
    static func load(_ defaults: UserDefaults = .standard) -> Set<String> { Set(defaults.stringArray(forKey: key) ?? []) }
    static func save(_ s: Set<String>, _ defaults: UserDefaults = .standard) { defaults.set(Array(s).sorted(), forKey: key) }

    static func cardKey(_ box: String) -> String { "org:\(box)" }
    static func alsoKey(_ box: String) -> String { "also:\(box)" }
    static func issuesKey(_ conversationId: String) -> String { "iss:\(conversationId)" }
    /// ¿Los asuntos del grupo están desplegados?
    static func issuesOpen(_ s: Set<String>, _ conversationId: String) -> Bool { s.contains(issuesKey(conversationId)) }

    static func fold(_ s: inout Set<String>, _ boxes: [String]) { s.formUnion(boxes.map(cardKey)) }
    /// También cierra lo que se abrió de más en cada tarjeta: quedan como al empezar.
    static func unfold(_ s: inout Set<String>) { s = s.filter { !$0.hasPrefix("org:") && !$0.hasPrefix("also:") } }
}

/// El snapshot con que se escriben los nombres. Son iguales mientras no cambie nadie, ninguna empresa ni el día.
struct GroupNames: Equatable {
    let d: BootstrapDTO
    let version: Int
    /// Al pasar de día «10:32» se vuelve «ayer».
    let day: Date
    static func == (a: GroupNames, b: GroupNames) -> Bool { a.version == b.version && a.day == b.day }
}

/// Lo que se calcula del snapshot, guardado por aquello de lo que sale: si la vista se evalúa por otra cosa (conexión, avisos,
/// volver de un chat sin novedades), no se arma otra vez.
@MainActor final class GroupsDerived {
    private struct Found: Equatable { var d: BootstrapDTO; var query: String }
    private struct Everyone: Equatable { var people: [PersonDTO]; var members: [[String]] }
    private struct Home: Equatable { var rows: [GroupRow]; var people: [String: [PersonDTO]]; var spaces: [WorkspaceDTO]; var orgs: [OrganizationDTO] }
    private struct Names: Equatable { var me: String; var people: [PersonDTO]; var spaces: [WorkspaceDTO]; var orgs: [OrganizationDTO] }
    private let rowsMemo = Memo<BootstrapDTO, [GroupRow]>(), foundMemo = Memo<Found, [GroupRow]>(), peopleMemo = Memo<Everyone, [String: [PersonDTO]]>()
    private let homeMemo = Memo<Home, GroupsHome>(), openMemo = Memo<[String: IssueDTO], [String: [IssueDTO]]>(), namesMemo = Memo<Names, Int>()
    private var version = 0

    /// Todos mis grupos, en el orden de la bandeja.
    func rows(_ d: BootstrapDTO) -> [GroupRow] { rowsMemo(d) { PerfCounters.measure("groups.rows") { Naming.groupRows(d) } } }
    /// Los que responden a lo escrito, archivados incluidos.
    func found(_ d: BootstrapDTO, _ query: String) -> [GroupRow] { foundMemo(Found(d: d, query: query)) { Naming.groupRows(d, Naming.groupRows(d, archived: true), matching: query) } }
    func home(_ d: BootstrapDTO) -> GroupsHome {
        let rows = rows(d), people = peopleMemo(Everyone(people: d.people, members: d.conversations.map(\.memberIds))) { GroupsHome.people(d) }
        return homeMemo(Home(rows: rows, people: people, spaces: d.workspaces, orgs: d.organizations)) {
            PerfCounters.measure("groups.home") { GroupsHome.build(d, rows, people: people) }
        }
    }
    /// Con lo que se arma el perfil de una empresa. nil: ya no comparto nada con ella.
    func company(_ d: BootstrapDTO, _ key: String) -> GroupBox? { home(d).company(key, d, people: GroupsHome.people(d)) }
    /// Asuntos abiertos por conversación (se muestran bajo cada grupo).
    func open(_ all: [String: IssueDTO]) -> [String: [IssueDTO]] { openMemo(all) { HomeView.openByConversation(all) } }
    func names(_ d: BootstrapDTO) -> GroupNames {
        let v = namesMemo(Names(me: d.me.id, people: d.people, spaces: d.workspaces, orgs: d.organizations)) { version += 1; return version }
        return GroupNames(d: d, version: v, day: Calendar.current.startOfDay(for: Date()))
    }
}

// MARK: - Filas

/// Una fila de una lista de grupos. Las tareas de un grupo van en filas aparte: en una List, la pulsación larga es de toda la fila.
enum GroupLine: Identifiable, Equatable {
    /// `opened`: lleva sus tareas debajo.
    case group(GroupRow, IssuesToggle?, opened: Bool)
    case issue(IssueDTO, last: Bool)
    case moreIssues(String, Int)
    case wa(WaChatDTO)
    var id: String {
        switch self {
        case .group(let r, _, _): return r.id
        case .issue(let i, _): return "iss-" + i.id
        case .moreIssues(let c, _): return "more-" + c
        case .wa(let w): return "wa-" + w.inboxKey
        }
    }

    /// Cada grupo con el chip «◆ N · M!» y, si están desplegadas, sus tareas activas: hasta 3 y «+N tareas». Al buscar se
    /// despliegan solos los grupos con una tarea que coincide.
    static func list(_ rows: [GroupRow], issues: [String: [IssueDTO]], folds: Set<String>, query: String = "") -> [GroupLine] {
        var out: [GroupLine] = []
        out.reserveCapacity(rows.count)
        for r in rows {
            let all = issues[r.id] ?? [], hits = query.isEmpty ? [] : GroupIssues.matching(all, query: query)
            let expanded = !hits.isEmpty || HomeCollapse.issuesOpen(folds, r.id), sum = GroupIssues.summary(all, serverCount: r.conv.openIssues)
            let shown = expanded ? (hits.isEmpty ? all : hits) : []
            out.append(.group(r, sum.count > 0 ? IssuesToggle(count: sum.count, overdue: sum.overdue, expanded: expanded) : nil, opened: !shown.isEmpty))
            for (n, i) in shown.prefix(3).enumerated() { out.append(.issue(i, last: n == shown.count - 1)) }
            if shown.count > 3 { out.append(.moreIssues(r.id, shown.count - 3)) }
        }
        return out
    }
}

/// Un grupo, una de sus tareas o un chat de WhatsApp. Tocar un grupo abre lo que muestra: si lo nuevo está en un hilo, ese hilo.
/// SwiftUI ya la compara con su `==`, igual que a la tarjeta. Sin `.equatable()`: envueltas, la List no ve sus Section, sus
/// márgenes ni sus líneas.
struct GroupLineView: View, Equatable {
    @Environment(AppStore.self) private var store
    @Environment(CompanyDesk.self) private var companies: CompanyDesk?
    let line: GroupLine
    let names: GroupNames
    /// La empresa o la comunidad de su tarjeta o su perfil.
    var within: Company? = nil
    /// En una tarjeta de «Por empresa»: un renglón si no hay nada nuevo.
    var brief = false
    let desk: GroupsDesk

    nonisolated static func == (a: GroupLineView, b: GroupLineView) -> Bool {
        a.line == b.line && a.names == b.names && a.within == b.within && a.brief == b.brief
    }

    private var leading: CGFloat { brief ? 14 : 16 }
    /// En un perfil, más aire: la primera y la última no tocan la esquina redonda de su bloque.
    private var air: CGFloat { within != nil && !brief ? 8 : 6 }

    var body: some View {
        let _ = PerfCounters.bump("groups.line.body")
        switch line {
        case .group(let r, let chip, let opened): group(r, chip, opened)
        case .issue(let i, let last): issue(i, last)
        case .moreIssues(let c, let n): more(c, n)
        case .wa(let w): whatsApp(w)
        }
    }

    /// Un botón (no NavigationLink) para que el chip de tareas y el nombre de la empresa reciban su toque aparte y la fila no
    /// lleve chevron.
    private func group(_ r: GroupRow, _ chip: IssuesToggle?, _ opened: Bool) -> some View {
        let c = r.conv, d = names.d
        return Button { store.openRow(r.chat) } label: {
            HierarchyConvRow(d: d, chat: r.chat, showIssueChip: false, titleOverride: r.label, issuesToggle: chip,
                             onToggleIssues: { store.groupFolds.toggle(HomeCollapse.issuesKey(c.id)) }, who: r.who, within: within, brief: brief,
                             names: RowNames(open: { companies?.open($0.id, from: c.id, store) }, chat: { store.openRow(r.chat) })) { desk.sheet = .issues(c.id) }
                .contentShape(Rectangle())
        }
        .buttonStyle(RowPressStyle())
        .accessibilityIdentifier("conv.row.\(c.id)")
        .rowSwipe(r.chat, store: store)
        .contextMenu {
            OpenItselfItem(chat: r.chat)
            ConversationMenuItems(conv: c)
            // Los terceros participan en los asuntos pero no los crean, ni invitan.
            if !Naming.isGuest(d, c) {
                Divider()
                Button { desk.sheet = .newIssue(c.id) } label: { Label(L("grp.newIssue"), systemImage: "checklist") }
                Button { desk.sheet = .invite(.group(c.id)) } label: { Label(L("grp.inviteToGroup"), systemImage: "person.badge.plus") }
            }
            if c.canManage {
                Divider()
                Button(role: .destructive) { desk.archiving = c } label: { Label(L("groups.archive"), systemImage: "archivebox") }
                    .accessibilityIdentifier("grp.archive.\(c.id)")
            }
        }
        .listRowInsets(EdgeInsets(top: air, leading: leading, bottom: opened ? 3 : air, trailing: 12))
        .listRowSeparator(brief ? .hidden : .automatic, edges: .top)
        .listRowSeparator(brief || opened ? .hidden : .automatic, edges: .bottom)
    }

    // MARK: Tareas bajo el grupo: alineadas con el nombre y con una guía vertical discreta

    private var issueInsets: EdgeInsets { EdgeInsets(top: 0, leading: leading + HierarchyConvRow.textInset(brief: brief) - 12, bottom: 0, trailing: 12) }

    /// El círculo completa sin entrar; el resto de la sub-fila abre el asunto.
    private func issue(_ i: IssueDTO, _ last: Bool) -> some View {
        guide(HStack(spacing: 2) {
            IssueCheck(issue: i, compact: true)
            Button { store.push(.issue(i.id)) } label: { GroupIssueLine(issue: i).contentShape(Rectangle()) }
                .buttonStyle(RowPressStyle())
                .accessibilityIdentifier("grp.issue.\(i.id)")
        }, last: last)
        .listRowInsets(issueInsets)
        .listRowSeparator(.hidden, edges: .top)
        .listRowSeparator(last && !brief ? .automatic : .hidden, edges: .bottom)
        // Mantener presionado: completar o cambiar el estado sin entrar al asunto.
        .contextMenu { IssueStatusMenu(issue: i) { store.push(.issue(i.id)) } }
        .transition(.opacity.combined(with: .move(edge: .top)))
    }

    private func more(_ conversationId: String, _ n: Int) -> some View {
        Button { desk.sheet = .issues(conversationId) } label: {
            guide(Text(L("grp.moreIssues", ["n": n])).font(.caption.weight(.semibold)).foregroundStyle(Theme.accentText)
                .frame(maxWidth: .infinity, alignment: .leading), last: true)
        }
        .buttonStyle(RowPressStyle())
        .listRowInsets(issueInsets)
        .listRowSeparator(.hidden, edges: .top)
        .listRowSeparator(brief ? .hidden : .automatic, edges: .bottom)
        .accessibilityIdentifier("grp.moreIssues.\(conversationId)")
        .transition(.opacity)
    }

    /// Una sub-fila con su tramo de la guía vertical (los tramos se unen de una fila a la siguiente).
    private func guide(_ content: some View, last: Bool) -> some View {
        content
            .padding(.vertical, 5)
            .padding(.leading, 12)
            .overlay(alignment: .leading) {
                Rectangle().fill(Theme.orange.opacity(0.28)).frame(width: 2).padding(.bottom, last ? 6 : 0)
            }
            .padding(.bottom, last ? 4 : 0)
            .contentShape(Rectangle())
    }

    /// Un chat de WhatsApp en Grupos: abre sus mensajes; pulsación larga y deslizar para fijar, mover o sacar.
    private func whatsApp(_ w: WaChatDTO) -> some View {
        NavigationLink(value: Route.waChat(w)) { WaInboxRow(chat: w, multi: store.waInboxMultiAccount).contentShape(Rectangle()) }
            .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 12))
            .accessibilityIdentifier("wa.row.\(w.inboxKey)")
            .contextMenu { WaChatMenuItems(chat: w, full: false) }
            .pinSwipe(pinned: w.inboxPinnedAt != nil, id: w.inboxKey) { store.toggleWaPin(w) }
    }
}

// MARK: - La tarjeta de una empresa

/// Una tarjeta ya resuelta: lo que se compara para saber si hay que volver a pintarla.
struct GroupCardData: Identifiable, Equatable {
    var box: GroupBox
    var lines: [GroupLine]
    /// Los que comparte con otras empresas, si están a la vista.
    var also: [GroupLine]?
    var folded: Bool
    var unreadOnly: Bool
    var id: String { box.id }
}

/// Una empresa, una comunidad o «Entre varias empresas»: su cabecera y sus grupos.
struct GroupCard: View, Equatable {
    let card: GroupCardData
    let names: GroupNames
    let desk: GroupsDesk

    nonisolated static func == (a: GroupCard, b: GroupCard) -> Bool { a.card == b.card && a.names == b.names }

    var body: some View {
        let _ = PerfCounters.bump("groups.card.body")
        let box = card.box, extra = !card.unreadOnly
        Section {
            GroupCardHead(box: box, summary: box.summary(names.d), news: extra ? box.news : GroupNews(box.rows), folded: card.folded, foldable: extra, desk: desk)
            if !card.folded {
                if extra && box.requests > 0 { CommunityAct(box: box, asks: true) }
                ForEach(card.lines) { line($0, brief: box.kind != .shared) }
                if extra && box.more > 0 { CommunityAct(box: box, asks: false) }
                if extra && box.count == 0 && box.canCreate { first }
                if extra && !box.also.isEmpty {
                    AlsoHead(box: box, open: card.also != nil)
                    ForEach(card.also ?? []) { line($0, brief: true) }
                }
            }
        }
    }

    private func line(_ l: GroupLine, brief: Bool) -> some View {
        GroupLineView(line: l, names: names, within: brief ? card.box.company : nil, brief: brief, desk: desk)
    }

    /// Una tarjeta sin grupos invita a crear el primero.
    private var first: some View {
        Button { desk.create(card.box) } label: {
            CardLine(text: card.box.kind == .own ? L("gh.firstOwn") : L("groups.newWith", ["name": Companies.short(card.box.company?.name ?? "")]), ink: Theme.accentText) {
                RowSign(icon: "plus", size: HierarchyConvRow.glyphSize, ink: Theme.accentText)
            }
        }
        .buttonStyle(RowPressStyle()).cardRow()
        .accessibilityIdentifier("home.card.first.\(card.box.id)")
    }
}

private extension View {
    /// Los márgenes de las filas de una tarjeta que no son un grupo: el dedo tiene al menos 44 pt.
    func cardRow() -> some View { listRowInsets(EdgeInsets(top: 6, leading: 14, bottom: 6, trailing: 12)).listRowSeparator(.hidden) }
}

/// Un renglón de la tarjeta que no es un grupo: su seña donde los grupos llevan la suya, el texto y lo que vaya a la derecha.
private struct CardLine<Glyph: View, Trailing: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let text: String
    var ink = Theme.textSecondary
    @ViewBuilder var glyph: Glyph
    @ViewBuilder var trailing: Trailing
    var body: some View {
        HStack(spacing: 11) {
            glyph
            Text(text).font(.subheadline.weight(.semibold)).foregroundStyle(ink).lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
            Spacer(minLength: 6)
            trailing
        }
        .frame(minHeight: 32).contentShape(Rectangle())
    }
}
private extension CardLine where Trailing == EmptyView {
    init(text: String, ink: Color = Theme.textSecondary, @ViewBuilder glyph: () -> Glyph) { self.init(text: text, ink: ink, glyph: glyph, trailing: { EmptyView() }) }
}

/// Lo que se hace en una comunidad desde su tarjeta: responder a quien pide entrar y ver qué más grupos hay.
private struct CommunityAct: View {
    @Environment(AppStore.self) private var store
    let box: GroupBox
    let asks: Bool
    var body: some View {
        let size = HierarchyConvRow.glyphSize, n = asks ? box.requests : box.more
        Button { if let w = box.space { store.push(.community(w.id)) } } label: {
            CardLine(text: asks ? L10n.count(n, "cm.wantOne", "cm.wantMany") : n == 1 ? L("gh.exploreOne") : L("gh.explore", ["n": n]), ink: asks ? Theme.accentText : Theme.textSecondary) {
                if asks, let company = box.company {
                    RowSign(icon: "person.fill", size: size, ink: company.ink).background(Circle().fill(company.tint))
                } else {
                    RowSign(icon: "magnifyingglass", size: size)
                }
            } trailing: {
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary).accessibilityHidden(true)
            }
        }
        .buttonStyle(RowPressStyle()).cardRow()
        .accessibilityIdentifier("home.card.\(asks ? "asks" : "more").\(box.id)")
    }
}

/// «2 más con otras empresas»: tienen su propia tarjeta, pero desde aquí también se llega a ellos.
private struct AlsoHead: View {
    @Environment(AppStore.self) private var store
    let box: GroupBox
    let open: Bool
    var body: some View {
        let others = GroupsHome.companies(in: box.also, except: box.id), size = HierarchyConvRow.glyphSize, news = GroupNews(box.also), all = GroupsHome.allShared(box.also)
        let text = L10n.count(box.also.count, all ? "gh.sharedOne" : "gh.extraOne", all ? "gh.sharedMany" : "gh.extraMany")
        Button { store.groupFolds.toggle(HomeCollapse.alsoKey(box.id)) } label: {
            CardLine(text: text) {
                if others.count > 1 { CompanyStack(list: others, size: size) }
                else if let one = others.first { CompanyMark(company: one, size: size) }
                else { RowSign(icon: "number", size: size) }
            } trailing: {
                if !open { ChatCount(news) }
                Image(systemName: "chevron.down").font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary).rotationEffect(.degrees(open ? 0 : -90)).accessibilityHidden(true)
            }
        }
        .buttonStyle(RowPressStyle()).cardRow()
        .listRowSeparator(box.rows.isEmpty ? .hidden : .visible, edges: .top)
        .accessibilityLabel([text, others.map(\.name).formatted(.list(type: .and).locale(L10n.locale)), open || news.chats == 0 ? nil : InboxCount.spoken(news.chats)].compactMap { $0 }.joined(separator: ", "))
        .accessibilityHint(L(open ? "home.collapse" : "home.expand"))
        .accessibilityIdentifier("home.card.also.\(box.id)")
    }
}

extension ChatCount {
    /// Cuántos chats tienen algo por leer, con «@» si me mencionaron.
    init(_ news: GroupNews) { self.init(n: news.chats, level: news.mentions > 0 ? .mention : news.chats > 0 ? .unread : .quiet) }
}

extension GroupBox {
    /// «U. de los Andes»; el de una comunidad va completo.
    var name: String { company.map { kind == .community ? $0.name : Companies.short($0.name) } ?? L("co.shared") }
    /// Lo que la distingue de un cliente cualquiera.
    var tag: String? {
        switch kind {
        case .own: return atMyName ? nil : L("gh.mine")
        case .community: return L("cm.kind")
        case .shared: return nil
        case .company: return guest ? L("gh.guest") : company?.isPending == true ? L("gh.pending") : nil
        }
    }
    /// Lo mismo para VoiceOver, con el nombre completo y cuánto falta por leer.
    func spoken(_ parts: [String?] = [], news: GroupNews) -> String {
        let unread = [news.mentions > 0 ? L("mention.youMentioned") : nil, news.chats > 0 ? InboxCount.spoken(news.chats) : nil]
        return ([company?.name ?? L("co.shared"), tag] + parts + unread).compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
    }
    /// Lo que se ofrece al abrirla. «Entre varias empresas» y «Mis grupos» no se abren: su nombre pliega.
    var viewLabel: String? { kind == .shared || atMyName ? nil : kind == .community ? L("cm.open") : L("co.view", ["name": name]) }
    /// Invitar gente a mi empresa es de quien la administra.
    var canInviteHere: Bool { canInvite || (kind == .own && !atMyName && company?.org?.canAdmin == true) }
    /// Sus chats con algo por leer.
    var pending: [InboxChat] { (rows + also).filter(\.isPending).map(\.chat) }
}

/// Etiqueta junto a un nombre sobre el color de la empresa.
struct BoxTag: View {
    let text: String
    var body: some View {
        Text(text).font(.caption2.weight(.semibold)).foregroundStyle(Theme.textPrimary).lineLimit(1).fixedSize()
            .padding(.horizontal, 7).padding(.vertical, 2).background(Capsule().fill(Theme.textPrimary.opacity(0.09)))
    }
}

/// La cabecera de una tarjeta, con el color de la empresa. Tocarla abre su perfil (o la comunidad); la flecha pliega.
struct GroupCardHead: View {
    @Environment(AppStore.self) private var store
    @Environment(CompanyDesk.self) private var companies: CompanyDesk?
    @Environment(\.dynamicTypeSize) private var typeSize
    let box: GroupBox
    let summary: String
    let news: GroupNews
    let folded: Bool
    /// Con «Sin leer» se ve todo lo que falta: no se pliega.
    let foldable: Bool
    let desk: GroupsDesk

    private func fold() { store.groupFolds.toggle(HomeCollapse.cardKey(box.id)) }
    private func enter() { companies?.open(box.id, store) }

    var body: some View {
        let big = typeSize.isAccessibilitySize, view = box.viewLabel
        HStack(spacing: 6) {
            Button { if view != nil { enter() } else if foldable { fold() } } label: {
                HStack(spacing: 12) {
                    face
                    VStack(alignment: .leading, spacing: 1) {
                        (big ? AnyLayout(VStackLayout(alignment: .leading, spacing: 3)) : AnyLayout(HStackLayout(spacing: 7))) {
                            Text(box.name).font(.headline).foregroundStyle(Theme.textPrimary).lineLimit(big ? 3 : 1)
                            if let tag = box.tag { BoxTag(text: tag) }
                        }
                        Text(summary).font(.footnote).foregroundStyle(Theme.textSecondary).lineLimit(big ? 3 : 1)
                    }
                    Spacer(minLength: 0)
                }
                .frame(minHeight: 46).contentShape(Rectangle())
            }
            .buttonStyle(RowPressStyle())
            .accessibilityLabel(box.spoken([summary], news: news))
            .accessibilityHint(view ?? L(folded ? "home.expand" : "home.collapse"))
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("home.card.\(box.id)")
            if box.company?.isPending == true && box.canInvite {
                Button { desk.invite(box) } label: {
                    Text(L("gh.invite")).font(.footnote.weight(.semibold)).foregroundStyle(Theme.textPrimary).fixedSize()
                        .padding(.horizontal, 13).frame(minHeight: 34).background(Capsule().fill(Theme.row))
                        .frame(minHeight: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L("groups.inviteCompany", ["name": box.name]))
                .accessibilityIdentifier("home.pending")
            }
            // El encabezado ya lo dice.
            ChatCount(news).accessibilityHidden(true)
            if foldable {
                Button(action: fold) {
                    Image(systemName: "chevron.down").font(.footnote.weight(.bold)).foregroundStyle(Theme.textSecondary).rotationEffect(.degrees(folded ? -90 : 0))
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L(folded ? "gh.unfold" : "gh.fold", ["name": box.name]))
                .accessibilityIdentifier("home.card.fold.\(box.id)")
            }
        }
        .listRowInsets(EdgeInsets(top: 7, leading: 12, bottom: 7, trailing: foldable ? 2 : 14))
        .listRowBackground(box.company?.tint ?? Theme.bubbleOther)
        .listRowSeparator(.hidden)
        .contextMenu { BoxMenu(box: box, desk: desk, enter: enter) }
    }

    @ViewBuilder private var face: some View {
        if let company = box.company { CompanyMark(company: company, size: 42) } else { CompanyStack(list: GroupsHome.companies(in: box.rows), size: 42) }
    }
}

/// Lo que se puede hacer con una empresa o una comunidad (mantener presionada su tarjeta).
struct BoxMenu: View {
    let box: GroupBox
    let desk: GroupsDesk
    var enter: () -> Void

    var body: some View {
        if let view = box.viewLabel {
            Button(action: enter) { Label(view, systemImage: "arrow.right") }
        }
        if box.canCreate {
            Button { desk.create(box) } label: { Label(box.kind == .own ? L("grp.new") : L("groups.newWith", ["name": box.name]), systemImage: "plus.bubble") }
        }
        if box.canInviteHere {
            Button { desk.invite(box) } label: { Label(L("groups.inviteCompany", ["name": box.name]), systemImage: "person.badge.plus") }
        }
        Divider()
        BoxRead(chats: box.pending)
    }
}

/// Ponerse al día solo con ella. Los chats donde me mencionan son los que más cuesta perder: se pueden dejar.
struct BoxRead: View {
    @Environment(AppStore.self) private var store
    let chats: [InboxChat]
    /// Todos menos los que me mencionan, si hay de los dos.
    static func quiet(_ chats: [InboxChat]) -> [InboxChat] {
        let rest = chats.filter { $0.sum.unreadMentions == 0 }
        return rest.count < chats.count ? rest : []
    }
    var body: some View {
        let rest = Self.quiet(chats)
        if !rest.isEmpty {
            Button { store.markRowsRead(rest) } label: { Label(L("read.allButMentions"), systemImage: "at") }
        }
        if !chats.isEmpty {
            Button { store.markRowsRead(chats) } label: { Label(L("read.all"), systemImage: "checkmark.circle") }
        }
    }
}

// MARK: - Recientes | Por empresa, y solo lo que falta

struct GroupsTools: View {
    @Binding var view: GroupsViewMode
    @Binding var tab: HomeFilter
    /// Chats por leer y veces que me mencionaron, en todos los grupos.
    let unread: Int
    let mentions: Int

    var body: some View {
        // Si no cabe en un renglón, primero se aprieta y con letra muy grande se parte en dos.
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 6) { segments(11); Spacer(minLength: 0); flags(11) }
            HStack(spacing: 5) { segments(8); Spacer(minLength: 0); flags(8) }
            VStack(alignment: .leading, spacing: 8) { segments(12); flags(12) }
            VStack(alignment: .leading, spacing: 8) { segments(6, stacked: true); flags(12) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func segments(_ pad: CGFloat, stacked: Bool = false) -> some View {
        (stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2)) : AnyLayout(HStackLayout(spacing: 2))) {
            ForEach(GroupsViewMode.allCases) { v in
                let on = view == v && tab != .mentions
                Button {
                    Haptics.tap()
                    view = v
                    if tab == .mentions { tab = .all }
                } label: {
                    Text(L(v.labelKey)).font(.footnote.weight(.semibold)).foregroundStyle(on ? Theme.textPrimary : Theme.textSecondary).lineLimit(1).fixedSize()
                        .padding(.horizontal, pad).frame(minHeight: 38)
                        .background { if on { RoundedRectangle(cornerRadius: 9).fill(Color(light: 0xFFFFFF, dark: 0x3A3835)).shadow(color: .black.opacity(0.1), radius: 1.5, y: 1) } }
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(on ? .isSelected : [])
                .accessibilityIdentifier("grp.view.\(v.rawValue)")
            }
        }
        .padding(3)
        .background(RoundedRectangle(cornerRadius: 12).fill(Theme.bubbleOther))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L("gh.view"))
    }

    private func flags(_ pad: CGFloat) -> some View {
        HStack(spacing: 6) {
            flag(.unread, L("inbox.fUnread"), n: unread, pad, spoken: L("inbox.fUnread"))
            flag(.mentions, L("mention.badge"), n: mentions, pad, spoken: L("inbox.fMentions"))
        }
    }

    private func flag(_ t: HomeFilter, _ text: String, n: Int, _ pad: CGFloat, spoken: String) -> some View {
        let on = tab == t, at = t == .mentions
        return Button {
            Haptics.tap()
            withAnimation(.easeInOut(duration: 0.15)) { tab = on ? .all : t }
        } label: {
            HStack(spacing: 5) {
                Text(text).font(.footnote.weight(.semibold))
                if n > 0 {
                    Text(n > 99 ? "99+" : "\(n)").font(.caption2.weight(.bold)).monospacedDigit()
                        .foregroundStyle(at ? Theme.onPrimary : on ? Theme.background : Theme.textPrimary)
                        .padding(.horizontal, 6).frame(minWidth: 20, minHeight: 20)
                        .background(Capsule().fill(at ? Theme.primaryFill : on ? Theme.background.opacity(0.22) : Theme.textPrimary.opacity(0.1)))
                }
            }
            .lineLimit(1).fixedSize()
            .foregroundStyle(on ? Theme.background : Theme.textPrimary)
            .padding(.horizontal, pad).frame(minHeight: 38)
            .background(Capsule().fill(on ? Theme.textPrimary : Theme.surface))
            .overlay(Capsule().strokeBorder(Theme.textSecondary.opacity(on ? 0 : 0.2)))
            .padding(.vertical, 3).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(spoken), \(n)")
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("home.tab.\(t.rawValue)")
    }
}

/// «4 empresas · 2 comunidades» y plegar o desplegar todas las tarjetas.
struct CardsLine: View {
    @Environment(AppStore.self) private var store
    let companies: Int
    let communities: Int
    let cards: [String]
    var body: some View {
        let folds = store.groupFolds, shut = cards.allSatisfy { folds.keys.contains(HomeCollapse.cardKey($0)) }
        HStack {
            Text([companies > 0 ? L10n.count(companies, "co.count", "co.counts") : "", communities > 0 ? L10n.count(communities, "gh.community", "gh.communities") : ""].filter { !$0.isEmpty }.joined(separator: " · "))
                .foregroundStyle(Theme.textSecondary)
            Spacer(minLength: 8)
            Button { folds.change { s in if shut { HomeCollapse.unfold(&s) } else { HomeCollapse.fold(&s, cards) } } } label: {
                Text(L(shut ? "grp.expandAll" : "grp.collapseAll")).foregroundStyle(Theme.textPrimary).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("home.cards.foldAll")
        }
        .font(.footnote.weight(.semibold))
    }
}
