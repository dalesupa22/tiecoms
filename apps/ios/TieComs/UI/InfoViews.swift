import SwiftUI

// Fichas de un grupo y de una persona (CH125). Se abren al tocar el nombre del chat, una foto o a alguien de la lista, y
// están enlazadas: del grupo a su gente, y de cada persona a las reuniones, tareas y grupos que tienen en común.

// MARK: - Piezas

/// Azulejo de vidrio (Liquid Glass en iOS 26; antes, la superficie de siempre).
private struct GlassTile: ViewModifier {
    var primary = false
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 16, style: .continuous)
        if primary {
            content.background(shape.fill(Theme.primaryFill))
        } else if #available(iOS 26.0, *) {
            content.glassEffect(.regular.interactive(), in: shape)
        } else {
            content.background(shape.fill(Theme.surface))
        }
    }
}

struct InfoAction: Identifiable {
    /// Cuando hay varios lugares donde hacerlo, se escoge antes: «¿En cuál grupo?».
    struct Option: Identifiable { var id: String; var label: String }
    var id: String
    var icon: String
    var label: String
    var primary = false
    var ask = ""
    var options: [Option] = []
    var pick: (String) -> Void = { _ in }
    var run: () -> Void = {}
}

/// Lo que se puede hacer de un toque, en fila. Con letra muy grande, uno debajo del otro.
struct InfoActions: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let items: [InfoAction]

    var body: some View {
        let big = typeSize.isAccessibilitySize
        let row = big ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        let tile = big ? AnyLayout(HStackLayout(spacing: 10)) : AnyLayout(VStackLayout(spacing: 4))
        row {
            ForEach(items) { a in
                let face = tile {
                    Image(systemName: a.icon).font(.system(size: 18, weight: .semibold)).frame(height: 24).accessibilityHidden(true)
                    Text(a.label).font(big ? .body : .caption.weight(.medium)).lineLimit(1).minimumScaleFactor(0.7)
                }
                .padding(.horizontal, 4)
                .frame(maxWidth: .infinity, minHeight: big ? 48 : 62)
                .contentShape(Rectangle())
                Group {
                    if a.options.isEmpty {
                        Button { Haptics.tap(); a.run() } label: { face }
                    } else {
                        Menu {
                            Section(a.ask) { ForEach(a.options) { o in Button(o.label) { a.pick(o.id) }.accessibilityIdentifier("\(a.id).\(o.id)") } }
                        } label: { face }
                    }
                }
                .buttonStyle(.plain)
                .foregroundStyle(a.primary ? Theme.onPrimary : Theme.accentText)
                .modifier(GlassTile(primary: a.primary))
                .accessibilityIdentifier(a.id)
            }
        }
    }
}

/// Rol de alguien en el grupo, como etiqueta junto a su nombre.
struct RoleChip: View {
    let text: String
    var body: some View {
        Text(text).font(.caption2.weight(.semibold)).lineLimit(1).truncationMode(.tail)
            .foregroundStyle(Theme.textPrimary.opacity(0.78))
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(Capsule().fill(Theme.textPrimary.opacity(0.08)))
    }
}

/// Quién escribe, de dónde es y qué hace en el grupo: su nombre, su institución y su rol, siempre los tres (CH125). Antes
/// el rol tapaba la institución, que va en corto («U. de los Andes») como en las listas.
struct AuthorHeader: View {
    var name: String
    var org: String?
    var role: String?
    var color: Color = Theme.textPrimary
    var authorId: String?
    var companyId: String?
    /// Tocar la institución. nil: solo se lee.
    var onOrg: (() -> Void)?

    var body: some View {
        AuthorFlow {
            // El identificador va en el nombre: en todo el renglón taparía el de la institución.
            Text(name).font(.caption.weight(.semibold)).foregroundStyle(color)
                .accessibilityIdentifier("msg.author.\(authorId ?? "")")
            if let org {
                Text("·").font(.caption).foregroundStyle(Theme.textSecondary).accessibilityHidden(true).layoutValue(key: AuthorFlow.Dot.self, value: true)
                Text(Companies.short(org)).font(.caption).foregroundStyle(Theme.textSecondary)
                    .contentShape(Rectangle())
                    .onTapGesture { onOrg?() }
                    .allowsHitTesting(onOrg != nil)
                    .accessibilityAddTraits(companyId != nil ? .isButton : [])
                    .accessibilityHint(companyId != nil ? L("co.view", ["name": org]) : "")
                    .accessibilityIdentifier("msg.company.\(companyId ?? "")")
            }
            if let role { RoleChip(text: role) }
        }
        .lineLimit(1)
    }
}

/// Acomoda ese renglón midiendo cada parte una sola vez (son las filas del chat). Si no cabe todo, el nombre se queda arriba
/// y lo demás baja junto; un rol muy largo se corta. Con la letra muy grande, cada parte a su renglón.
struct AuthorFlow: Layout {
    /// El punto entre el nombre y la institución: solo cuando van en el mismo renglón.
    struct Dot: LayoutValueKey { static let defaultValue = false }
    private static let gap: CGFloat = 4, line: CGFloat = 2

    func makeCache(subviews: Subviews) -> [CGSize] { subviews.map { $0.sizeThatFits(.unspecified) } }

    /// Qué parte va en cada renglón y con qué ancho.
    private func rows(_ width: CGFloat, _ subviews: Subviews, _ ideal: [CGSize]) -> [[(part: Int, width: CGFloat)]] {
        let all = Array(subviews.indices), whole = all.reduce(0) { $0 + ideal[$1].width } + Self.gap * CGFloat(max(0, all.count - 1))
        if whole <= width { return [all.map { ($0, ideal[$0].width) }] }
        let below = all.dropFirst().filter { !subviews[$0][Dot.self] }
        guard let first = below.first, let last = below.last else { return [[(0, min(ideal[0].width, width))]] }
        let top = [(0, min(ideal[0].width, width))]
        guard first != last else {
            // Sin las dos cosas no vale otro renglón: el nombre manda y lo demás se corta, como siempre.
            let rest = max(0, width - ideal[0].width - Self.gap * CGFloat(all.count - 1) - all.dropFirst().dropLast().reduce(0) { $0 + ideal[$1].width })
            return rest >= 40 ? [all.map { ($0, $0 == last ? min(ideal[$0].width, rest) : ideal[$0].width) }] : [top, [(first, min(ideal[first].width, width))]]
        }
        // Se corta solo si aun así se leen unas 25 letras (nueve veces su alto, con el tamaño que tenga); si no, a su renglón.
        let room = width - ideal[first].width - Self.gap
        return room >= min(ideal[last].width, ideal[last].height * 9) ? [top, [(first, ideal[first].width), (last, min(ideal[last].width, room))]]
            : [top, [(first, min(ideal[first].width, width))], [(last, min(ideal[last].width, width))]]
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout [CGSize]) -> CGSize {
        let rows = rows(proposal.width ?? .infinity, subviews, cache)
        return CGSize(width: rows.map { $0.reduce(0) { $0 + $1.width } + Self.gap * CGFloat($0.count - 1) }.max() ?? 0,
                      height: rows.reduce(0) { $0 + ($1.map { cache[$0.part].height }.max() ?? 0) } + Self.line * CGFloat(rows.count - 1))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout [CGSize]) {
        var y = bounds.minY, left = Set(subviews.indices)
        for row in rows(bounds.width, subviews, cache) {
            let tall = row.map { cache[$0.part].height }.max() ?? 0
            var x = bounds.minX
            for (part, width) in row {
                subviews[part].place(at: CGPoint(x: x, y: y + tall / 2), anchor: .leading, proposal: ProposedViewSize(width: width, height: cache[part].height))
                x += width + Self.gap; left.remove(part)
            }
            y += tall + Self.line
        }
        // El punto que sobra al bajar de renglón: SwiftUI pinta todo lo que recibe, así que va fuera de la pantalla.
        for part in left { subviews[part].place(at: CGPoint(x: -10_000, y: bounds.minY), proposal: .zero) }
    }
}

/// Fila de la ficha: ícono, título y, debajo, su valor.
struct InfoRow: View {
    var icon: String
    var title: String
    var value: String? = nil
    var tint: Color = Theme.accentText
    var titleColor: Color = Theme.textPrimary
    var chevron = true

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: icon).foregroundStyle(tint).frame(width: 28).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).foregroundStyle(titleColor)
                if let value, !value.isEmpty { Text(value).font(.subheadline).foregroundStyle(Theme.textSecondary).lineLimit(2) }
            }
            Spacer(minLength: 4)
            if chevron { Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary.opacity(0.6)).accessibilityHidden(true) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}

/// Título de sección con su número y un «＋» para crear ahí mismo.
struct InfoHeader: View {
    var title: String
    var count = 0
    var addLabel: String = ""
    var addId: String = ""
    var onAdd: (() -> Void)? = nil

    var body: some View {
        HStack(spacing: 6) {
            Text(title).accessibilityAddTraits(.isHeader)
            if count > 0 { Text("\(count)").monospacedDigit().foregroundStyle(Theme.textSecondary) }
            Spacer(minLength: 8)
            if let onAdd {
                Button(action: onAdd) {
                    Image(systemName: "plus.circle.fill").font(.title3).symbolRenderingMode(.hierarchical).foregroundStyle(Theme.accentText)
                        .frame(width: 44, height: 28).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(addLabel).accessibilityIdentifier(addId)
            }
        }
        .textCase(nil)
    }
}

/// Pide los datos al abrir y distingue «no hay» de «todavía no llegan» y de «no se pudo».
enum InfoLoad: Equatable { case wait, ok, failed }

/// Lo que se dice mientras no hay filas que mostrar.
struct InfoNothing: View {
    let load: InfoLoad
    let text: String
    var retry: () -> Void
    var body: some View {
        switch load {
        case .wait:
            HStack { ProgressView(); Spacer() }.accessibilityLabel(L("common.loading"))
        case .failed:
            HStack {
                Text(L("info.failed")).foregroundStyle(Theme.textSecondary)
                Spacer(minLength: 8)
                Button(L("common.retry"), action: retry).buttonStyle(.borderless).fontWeight(.semibold)
            }
            .font(.subheadline)
        case .ok:
            Text(text).font(.subheadline).foregroundStyle(Theme.textSecondary)
        }
    }
}

/// Botón de texto al pie de una lista: «Ver los 12», «Ver menos», «Ver todas las tareas».
struct InfoMore: View {
    let text: String
    let id: String
    var run: () -> Void
    var body: some View {
        Button(action: run) { Text(text).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.accentText).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle()) }
            .buttonStyle(.plain).accessibilityIdentifier(id)
    }
}

/// Lo que se abre encima de una ficha.
enum InfoSheet: Identifiable {
    case addPeople(String), role(String, String), newEvent(String), newTask(String, [String]), tasks(String), pins(String), agenda(String), person(String, String)
    var id: String {
        switch self {
        case .addPeople(let c): return "add-\(c)"
        case .role(let c, let u): return "role-\(c)-\(u)"
        case .newEvent(let c): return "event-\(c)"
        case .newTask(let c, let who): return "task-\(c)-\(who.joined())"
        case .tasks(let c): return "tasks-\(c)"
        case .pins(let c): return "pins-\(c)"
        case .agenda(let c): return "agenda-\(c)"
        case .person(let p, let c): return "person-\(p)-\(c)"
        }
    }
}

extension View {
    func infoSheets(_ sheet: Binding<InfoSheet?>) -> some View { modifier(InfoSheets(sheet: sheet)) }
}

private struct InfoSheets: ViewModifier {
    @Binding var sheet: InfoSheet?
    func body(content: Content) -> some View {
        content.sheet(item: $sheet) { s in
            switch s {
            case .addPeople(let c): AddMembersSheet(conversationId: c)
            case .role(let c, let u): RoleSheet(conversationId: c, userId: u)
            case .newEvent(let c): EventEditorSheet(conversationId: c, origin: nil, event: nil)
            case .newTask(let c, let who): NewIssueSheet(conversationId: c, origin: nil, assignTo: who)
            case .tasks(let c): ConversationIssuesSheet(conversationId: c)
            case .pins(let c): PinsSheet(conversationId: c)
            case .agenda(let c): ChatAgendaSheet(conversationId: c)
            case .person(let p, let c): PersonCardSheet(personId: p, conversationId: c).presentationDetents([.medium, .large])
            }
        }
    }
}

// MARK: - Fichas encima de fichas

private struct InfoCardsKey: EnvironmentKey { static let defaultValue: [String] = [] }
extension EnvironmentValues {
    /// Las fichas abiertas debajo de esta y ella misma, de abajo hacia arriba: «person:<id>», «company:<clave>».
    var infoCards: [String] {
        get { self[InfoCardsKey.self] }
        set { self[InfoCardsKey.self] = newValue }
    }
}

extension View {
    /// La ficha de alguien o de una empresa, como hoja. Desde ella se llega a chats, tareas y otras pantallas: al ir a una se
    /// cierra, con todo lo que tenga encima.
    func infoCard(_ id: String) -> some View { modifier(InfoCard(id: id)) }
}

private struct InfoCard: ViewModifier {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.infoCards) private var below
    let id: String
    private struct Place: Equatable { var tab: AppTab; var path: [Route]; var left: Int }
    func body(content: Content) -> some View {
        content
            .environment(\.infoCards, below + [id])
            // Solo la de abajo: al cerrarse se lleva las que tiene encima.
            .onChange(of: Place(tab: store.tab, path: store.currentPath, left: store.cardsLeft)) { if below.isEmpty { dismiss() } }
    }
}

extension [String] {
    /// ¿La ficha de abajo es esa? De una persona a su empresa y de vuelta se regresa, en vez de apilar fichas repetidas.
    func isBelow(_ card: String) -> Bool { count > 1 && self[count - 2] == card }
}

// MARK: - Foto del grupo

/// La foto del grupo, grande y con su cámara: tocarla la pone o la cambia. Quien no puede cambiarla solo la ve.
struct GroupPhoto: View {
    @Environment(AppStore.self) private var store
    let d: BootstrapDTO
    let c: ConversationDTO
    var size: CGFloat = 104
    @State private var choosing = false
    @State private var confirmRemove = false

    var body: some View {
        let can = c.canPost && ConversationDetailsView.canChangePhoto(c)
        VStack(spacing: 6) {
            if !can {
                face
            } else if c.avatarUrl == nil {
                Button { choosing = true } label: { face.overlay(alignment: .bottomTrailing) { camera } }
                    .buttonStyle(.plain)
                    .accessibilityLabel(L("group.addPhoto")).accessibilityIdentifier("details.changePhoto")
                Button(L("group.addPhoto")) { choosing = true }
                    .buttonStyle(.plain).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.accentText)
                    .frame(minHeight: 32).contentShape(Rectangle())
                    .accessibilityHidden(true)
            } else {
                Menu {
                    Button { choosing = true } label: { Label(L("group.changePhoto"), systemImage: "camera") }
                        .accessibilityIdentifier("details.photo.change")
                    Button(role: .destructive) { confirmRemove = true } label: { Label(L("group.removePhoto"), systemImage: "trash") }
                        .accessibilityIdentifier("details.photo.remove")
                } label: { face.overlay(alignment: .bottomTrailing) { camera } }
                .buttonStyle(.plain)
                .accessibilityLabel(L("group.changePhoto")).accessibilityIdentifier("details.changePhoto")
            }
        }
        .photoChangeFlow(isPresented: $choosing, title: L("photo.cropGroupTitle"),
                         onSave: { jpeg in try await store.uploadConversationAvatar(c.id, jpeg: jpeg) },
                         onSaved: { store.show(L("group.photoSaved")) })
        .confirmationDialog(L("group.removeConfirm"), isPresented: $confirmRemove, titleVisibility: .visible) {
            Button(L("group.removePhoto"), role: .destructive) {
                Task { do { try await store.removeConversationAvatar(c.id); store.show(L("group.photoRemoved")) } catch { store.show(L10n.errorText(error)) } }
            }
            Button(L("common.cancel"), role: .cancel) {}
        }
    }

    /// Sin insignia: esa esquina es de la cámara, y las empresas están escritas debajo.
    private var face: some View { ConvIcon(d: d, c: c, size: size, badge: false) }
    private var camera: some View { CameraBadge() }
}

/// La cámara en la esquina de una foto que se puede cambiar.
struct CameraBadge: View {
    var size: CGFloat = 34
    var body: some View {
        Image(systemName: "camera.fill").font(.system(size: size * 0.42, weight: .semibold)).foregroundStyle(Theme.onPrimary)
            .frame(width: size, height: size).background(Circle().fill(Theme.primaryFill))
            .overlay(Circle().stroke(Theme.background, lineWidth: 3))
            .offset(x: 4, y: 4).accessibilityHidden(true)
    }
}

// MARK: - Detalles de un chat

/// Lo que se abre al tocar el nombre de un chat: el grupo, o la persona si es un directo.
struct ConversationDetailsView: View {
    @Environment(AppStore.self) private var store
    /// Foto del grupo: grupos/internos con canManage o cualquier miembro de un chat grupal; nunca directos.
    static func canChangePhoto(_ c: ConversationDTO) -> Bool {
        switch c.kind { case .direct: return false; case .multi: return true; default: return c.canManage }
    }
    let conversationId: String

    var body: some View {
        let direct = store.meta(conversationId)?.kind == .direct
        Group {
            if let d = store.data, let c = store.meta(conversationId) {
                if direct, let p = Naming.otherInDirect(d, c) { PersonInfoList(d: d, p: p, conv: c) } else { GroupInfoList(d: d, c: c) }
            } else {
                ContentUnavailableView(L("chat.notFound"), systemImage: "lock.slash")
            }
        }
        .background(Theme.background.ignoresSafeArea())
        .navigationTitle(L(direct ? "info.person" : "info.group"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

private struct GroupInfoList: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let d: BootstrapDTO
    let c: ConversationDTO
    @State private var sheet: InfoSheet?
    @State private var confirmLeave = false
    /// Cambiar el nombre del grupo (mismo permiso que la foto).
    @State private var renaming = false
    @State private var newName = ""

    var body: some View {
        List {
            Section {
                VStack(spacing: 10) {
                    GroupPhoto(d: d, c: c)
                    title
                    with
                    InfoActions(items: actions).padding(.top, 6)
                }
                .frame(maxWidth: .infinity)
                .accessibilityElement(children: .contain)
            }
            .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
            .listRowBackground(Color.clear)
            if MemberTags.canEdit(c, userId: d.me.id, me: d.me.id) {
                Section {
                    Button { sheet = .role(c.id, d.me.id) } label: {
                        InfoRow(icon: "tag", title: L("mtag.mine"), value: MemberTags.of(c, d.me.id) ?? L("mtag.empty"))
                    }
                    .buttonStyle(.plain).accessibilityIdentifier("details.myRole")
                }
            }
            if c.anonAllowed {
                Section { InfoRow(icon: "theatermasks", title: L("cm.canAnon"), value: L("cm.anonPhone"), chevron: false).accessibilityElement(children: .combine).accessibilityIdentifier("details.anon") }
            }
            InfoMembers(d: d, c: c, sheet: $sheet)
            if c.canPost {
                InfoMeetings(conversationId: c.id, sheet: $sheet)
                InfoTasks(conversationId: c.id, canCreate: !Naming.isGuest(d, c), sheet: $sheet)
            }
            InfoShared(c: c, sheet: $sheet)
            MuteSection(conv: c)
            ChatSoundRow(conv: c)
            Section {
                Button(role: .destructive) { confirmLeave = true } label: {
                    Label(L("chat.leave"), systemImage: "rectangle.portrait.and.arrow.right").foregroundStyle(.red)
                }
                .accessibilityIdentifier("details.leave")
                // En el botón y no en la lista: la pregunta sale junto a lo que tocaste (desde iOS 26 es un globo con punta).
                .confirmationDialog(L("chat.leaveConfirm"), isPresented: $confirmLeave, titleVisibility: .visible) {
                    Button(L("chat.leave"), role: .destructive) {
                        Task { do { try await store.leaveConversation(c.id) } catch { store.show(L10n.errorText(error)) } }
                    }
                    Button(L("common.cancel"), role: .cancel) {}
                }
            } footer: {
                VStack(alignment: .leading, spacing: 6) {
                    Text(scope)
                    // La supervisión de las empresas no llega a las comunidades.
                    if c.kind != .multi, d.workspaces.first(where: { $0.id == c.workspaceId })?.isCommunity != true {
                        Text(L("grp.adminsCanRead")).accessibilityIdentifier("details.oversightNote")
                    }
                }
            }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(.compact)
        .scrollContentBackground(.hidden)
        .contentMargins(.top, 6, for: .scrollContent)
        .environment(\.defaultMinListRowHeight, 24)
        .infoSheets($sheet)
        .issueSheets(host: "info-\(c.id)")
        .alert(L("group.rename"), isPresented: $renaming) {
            TextField(L("group.nameLabel"), text: $newName).accessibilityIdentifier("details.renameField")
            Button(L("common.save")) { saveName() }
            Button(L("common.cancel"), role: .cancel) {}
        }
    }

    private var canEdit: Bool { c.canPost && ConversationDetailsView.canChangePhoto(c) }

    @ViewBuilder private var title: some View {
        let name = Text(Naming.title(d, c)).font(.title2.weight(.bold)).foregroundStyle(Theme.textPrimary).multilineTextAlignment(.center)
        if canEdit {
            Button {
                newName = c.name ?? Naming.title(d, c)
                renaming = true
            } label: {
                HStack(spacing: 8) {
                    name
                    Image(systemName: "pencil").font(.body.weight(.semibold)).foregroundStyle(Theme.accentText).accessibilityHidden(true)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint(L("group.rename")).accessibilityIdentifier("details.rename")
        } else { name }
    }

    /// Con quién es: cada empresa abre su perfil, y la comunidad, su página.
    @ViewBuilder private var with: some View {
        let who = Companies.who(d, c), chat = c.kind.isChat || Naming.isSide(c)
        let all = chat ? Naming.companies(d, c).map { Company($0) } : who.places.isEmpty ? [Naming.org(d, who.place)].compactMap { $0.map { Company($0) } } : who.places
        if c.kind == .multi { Text(L("chat.groupChat")).font(.subheadline).foregroundStyle(Theme.textSecondary) }
        if let mine = who.inside, !chat { Label(L("co.onlyMine", ["org": mine]), systemImage: "lock.fill").font(.subheadline).foregroundStyle(Theme.textSecondary) }
        if !all.isEmpty {
            FlowLayout(spacing: 6, centered: true) {
                ForEach(all.prefix(6)) { co in CompanyChip(company: co).accessibilityIdentifier("details.company.\(co.id)") }
                if all.count > 6 { Text(L("co.andMore", ["n": all.count - 6])).font(.caption).foregroundStyle(Theme.textSecondary).padding(.vertical, 6) }
            }
            .padding(.horizontal, 12)
        }
    }

    private var scope: String {
        switch c.kind {
        case .internal: return L("chat.scopeInternal", ["org": Naming.org(d, c.internalOrgId)?.name ?? ""])
        case .multi: return L("chat.scopeMulti")
        default: return L("chat.scopeGroup")
        }
    }

    private var actions: [InfoAction] {
        var out: [InfoAction] = []
        if d.callsEnabled, c.canPost, !Naming.isSide(c) {
            out.append(InfoAction(id: "info.call", icon: "phone.fill", label: L("person.call")) { call("audio") })
            out.append(InfoAction(id: "info.video", icon: "video.fill", label: L("info.video")) { call("video") })
        }
        if c.canPost {
            out.append(InfoAction(id: "info.meeting", icon: "calendar.badge.plus", label: L("info.meeting")) { sheet = .newEvent(c.id) })
            if !Naming.isGuest(d, c) { out.append(InfoAction(id: "info.task", icon: "checklist", label: L("issue.drawerTitle")) { sheet = .newTask(c.id, []) }) }
        }
        out.append(InfoAction(id: "info.search", icon: "magnifyingglass", label: L("info.search")) { store.searchInChat = c.id; dismiss() })
        return out
    }

    private func call(_ kind: String) {
        let center = store.callCenter
        Task { do { try await center.start(c.id, kind: kind) } catch { store.show(L10n.errorText(error)) } }
    }

    /// Guarda el nombre nuevo (PUT /conversations/:id/name) si cambió y tiene al menos 2 letras.
    private func saveName() {
        guard let n = AppStore.cleanGroupName(newName), n != c.name else { return }
        Task {
            do { try await store.renameConversation(c.id, name: n); store.show(L("group.renamed")) }
            catch { store.show(L10n.errorText(error)) }
        }
    }
}

// MARK: - Participantes

/// La gente del grupo por empresa; quien administra se reconoce, y a cada quien se le ve su rol. Tocar abre su ficha.
private struct InfoMembers: View {
    @Environment(AppStore.self) private var store
    @Environment(CompanyDesk.self) private var companies: CompanyDesk?
    let d: BootstrapDTO
    let c: ConversationDTO
    @Binding var sheet: InfoSheet?
    @State private var query = ""
    @State private var all = false
    static let shown = 8

    var body: some View {
        let total = c.memberIds.count, many = total > Self.shown
        let searching = !query.trimmingCharacters(in: .whitespaces).isEmpty
        let groups = GroupMembers.sections(d, c, query: query)
        let cut = searching || all ? groups : Self.first(groups, Self.shown)
        Section(L("details.participants", ["n": total])) {
            if canAdd && !searching {
                Button { sheet = .addPeople(c.id) } label: {
                    InfoRow(icon: "person.badge.plus", title: L("info.addPeople"), titleColor: Theme.accentText, chevron: false)
                }
                .buttonStyle(.plain).accessibilityIdentifier("details.addPeople")
            }
            if many {
                HStack(spacing: 8) {
                    Image(systemName: "magnifyingglass").foregroundStyle(Theme.textSecondary).frame(width: 28).accessibilityHidden(true)
                    TextField(L("info.findPeople"), text: $query).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .accessibilityIdentifier("details.findPeople")
                    if searching {
                        Button { query = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.textSecondary) }
                            .buttonStyle(.borderless).accessibilityLabel(L("common.clear"))
                    }
                }
            }
            ForEach(cut) { g in
                if groups.count > 1 {
                    // Su empresa, encima de su gente: tocarla abre su perfil.
                    Button { if let org = g.org { companies?.open(org.id, store) } } label: {
                        HStack(spacing: 6) {
                            if let org = g.org { OrgMark(org: org, size: 18) }
                            Text(g.org?.name ?? L("info.noCompany")).font(.footnote.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                            Text("\(groups.first { $0.id == g.id }?.people.count ?? g.people.count)").font(.footnote).monospacedDigit().foregroundStyle(Theme.textSecondary)
                            Spacer(minLength: 0)
                            if g.org != nil { Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(Theme.textSecondary.opacity(0.6)).accessibilityHidden(true) }
                        }
                        .frame(minHeight: 28).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).disabled(g.org == nil)
                    .padding(.top, 4)
                    .listRowSeparator(.hidden, edges: .bottom)
                    .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
                    .accessibilityHint(g.org.map { Company($0).viewLabel } ?? "").accessibilityIdentifier("details.members.\(g.id)")
                }
                ForEach(g.people) { p in PersonRow(d: d, p: p, conv: c, showOrg: false, sheet: $sheet) }
            }
            if searching && groups.isEmpty { Text(L("info.nobody", ["q": query])).font(.subheadline).foregroundStyle(Theme.textSecondary) }
            if many && !searching {
                InfoMore(text: all ? L("info.less") : L("info.seeAll", ["n": total]), id: "details.allPeople") { withAnimation { all.toggle() } }
            }
        }
    }

    /// Sumar a alguien del espacio o invitar por correo o enlace: en un chat, cualquiera; en un grupo, quien no es tercero.
    private var canAdd: Bool {
        guard c.canPost else { return false }
        return c.kind == .multi || (c.workspaceId != nil && (c.canManage || !Naming.isGuest(d, c)))
    }

    static func first(_ groups: [MemberGroup], _ n: Int) -> [MemberGroup] {
        var room = n, out: [MemberGroup] = []
        for g in groups where room > 0 {
            let some = Array(g.people.prefix(room))
            room -= some.count
            out.append(MemberGroup(org: g.org, people: some))
        }
        return out
    }
}

/// Acción de admin pendiente de confirmar (docs/ADMINS-INTEGRACIONES.md §1).
struct PendingAdminAction { let action: GroupMemberAction; let session: AppStore.SessionStamp }

extension View {
    /// Confirma y ejecuta «Hacer admin», «Quitar admin», «Sacar del grupo»… sobre una persona de un grupo.
    func adminActionDialog(_ pending: Binding<PendingAdminAction?>, person: PersonDTO, conversationId: String?) -> some View {
        modifier(AdminActionDialog(pending: pending, person: person, conversationId: conversationId))
    }
}

private struct AdminActionDialog: ViewModifier {
    @Environment(AppStore.self) private var store
    @Binding var pending: PendingAdminAction?
    let person: PersonDTO
    let conversationId: String?

    func body(content: Content) -> some View {
        content
            .confirmationDialog(pending.map { L($0.action.confirmKey, ["name": person.name]) } ?? "",
                                isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
                                titleVisibility: .visible, presenting: pending) { p in
                Button(L(p.action.labelKey), role: p.action.isDestructive ? .destructive : nil) { run(p) }
                    .accessibilityIdentifier("person.confirm.\(p.action.rawValue)")
                Button(L("common.cancel"), role: .cancel) {}
            }
            .onChange(of: store.sessionStamp) { _, _ in pending = nil }
    }

    private func run(_ p: PendingAdminAction) {
        guard let conversationId else { return }
        Task {
            do {
                try store.requireSession(p.session)
                try await store.perform(p.action, conversationId: conversationId, userId: person.id, expectedSession: p.session)
                try store.requireSession(p.session)
                store.show(L("admin.done.\(p.action.rawValue)", ["name": person.name]))
            } catch is CancellationError {
                // El resultado es de una sesión que ya se cerró, no de quien está ahora.
            } catch {
                guard p.session == store.sessionStamp else { return }
                store.show(L10n.errorText(error))
            }
        }
    }
}

/// Una persona del grupo: foto, nombre, «Admin» y su rol (o su cargo). Tocar abre la ficha; mantener pulsado, el menú.
struct PersonRow: View {
    @Environment(AppStore.self) private var store
    @Environment(CompanyDesk.self) private var companies: CompanyDesk?
    let d: BootstrapDTO
    let p: PersonDTO
    /// Grupo del que se muestran los participantes: rol, etiquetas «Admin»/«Bot» y menú de admin.
    let conv: ConversationDTO
    var showOrg = true
    @Binding var sheet: InfoSheet?
    @State private var report = false
    @State private var confirmBlock = false
    @State private var pending: PendingAdminAction?

    private var isMe: Bool { p.id == d.me.id }
    private var canMessage: Bool { PersonCardSheet.canMessage(p, me: d.me.id, blocked: store.blockedUserIds) }

    var body: some View {
        let org = Naming.org(d, p.orgId), role = MemberTags.of(conv, p.id)
        let actions = GroupAdmins.actions(conv, person: p, me: d.me.id)
        HStack(spacing: 12) {
            Avatar(person: p, org: org, size: 40, badge: true)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    // Para VoiceOver el nombre es el botón de la fila (tocarla en cualquier parte hace lo mismo).
                    Text(p.name + (isMe ? " " + L("common.you") : "")).font(.body).lineLimit(2)
                        .accessibilityAddTraits(.isButton)
                        .accessibilityHint(L("info.person"))
                        .accessibilityAction { sheet = .person(p.id, conv.id) }
                    if let key = GroupAdmins.badgeKey(conv, person: p) {
                        Text(L(key)).font(.caption2.weight(.semibold)).foregroundStyle(Theme.accentText).fixedSize()
                            .padding(.horizontal, 6).padding(.vertical, 1)
                            .background(Capsule().fill(Theme.orange.opacity(0.14)))
                            .accessibilityIdentifier("person.badge.\(p.id)")
                    }
                }
                if let role {
                    HStack(spacing: 5) {
                        Image(systemName: "tag.fill").font(.caption2).foregroundStyle(Theme.accentText).accessibilityHidden(true)
                        // Sin el título de su empresa encima, la fila también dice de dónde es.
                        Text(showOrg ? [role, org?.name ?? (p.guest ? L("common.guest") : nil)].compactMap { $0 }.joined(separator: " · ") : role).lineLimit(1)
                    }
                    .font(.subheadline).foregroundStyle(Theme.textPrimary.opacity(0.8))
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("person.role.\(p.id)")
                } else {
                    let line = (showOrg ? [p.title, p.area, org?.name ?? (p.guest ? L("common.guest") : L("common.noCompany"))] : [p.title, p.area])
                        .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
                    if !line.isEmpty { Text(line).font(.subheadline).foregroundStyle(Theme.textSecondary).lineLimit(1) }
                }
                AvailabilityLabel(availability: p.availability)
                if p.guest {
                    Text(p.guestUntil != nil ? L("chat.guestUntil", ["date": L10n.shortDate(p.guestUntil)]) : L("common.guest"))
                        .font(.caption.weight(.semibold)).foregroundStyle(Theme.accentText)
                        .padding(.horizontal, 6).padding(.vertical, 2)
                        .background(Capsule().fill(Theme.orange.opacity(0.14)))
                }
            }
            Spacer(minLength: 4)
            if canMessage {
                Button { message() } label: { Image(systemName: "message").font(.body.weight(.semibold)).frame(width: 36, height: 36).contentShape(Rectangle()) }
                    .buttonStyle(.borderless)
                    .accessibilityLabel("\(L("people.sendMessage")), \(p.name)")
                    .accessibilityIdentifier("person.message.\(p.id)")
            }
        }
        .contentShape(Rectangle())
        .onTapGesture { sheet = .person(p.id, conv.id) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("person.row.\(p.id)")
        .contextMenu {
            Button { sheet = .person(p.id, conv.id) } label: { Label(L("info.person"), systemImage: "person.crop.circle") }
            if let org { Button { companies?.open(org.id, store) } label: { Label(Company(org).viewLabel, systemImage: "building.2") } }
            if canMessage {
                Button { message() } label: { Label(L("people.sendMessage"), systemImage: "message") }
                if conv.canPost, !Naming.isGuest(d, conv) {
                    Button { sheet = .newTask(conv.id, [p.id]) } label: { Label(L("info.giveTask"), systemImage: "checklist") }
                }
            }
            if MemberTags.canEdit(conv, userId: p.id, me: d.me.id) {
                Button { sheet = .role(conv.id, p.id) } label: {
                    Label(L(role != nil ? "mtag.change" : isMe ? "mtag.addMine" : "mtag.add"), systemImage: "tag")
                }
                .accessibilityIdentifier("person.setRole.\(p.id)")
            }
            if !actions.isEmpty {
                Section {
                    ForEach(actions) { a in
                        Button(role: a.isDestructive ? .destructive : nil) { pending = PendingAdminAction(action: a, session: store.sessionStamp) } label: {
                            Label(L(a.labelKey), systemImage: a.systemImage)
                        }
                        .accessibilityIdentifier("person.\(a.rawValue).\(p.id)")
                    }
                }
            }
            if !isMe {
                Button { report = true } label: { Label(L("safety.reportUser"), systemImage: "flag") }
                Button(role: .destructive) { confirmBlock = true } label: {
                    Label(L(store.blockedUserIds.contains(p.id) ? "safety.unblock" : "safety.block"), systemImage: "person.slash")
                }
            }
        }
        .sheet(isPresented: $report) { ReportContentSheet(userId: p.id) }
        .adminActionDialog($pending, person: p, conversationId: conv.id)
        .confirmationDialog(L(store.blockedUserIds.contains(p.id) ? "safety.unblock" : "safety.blockConfirm"), isPresented: $confirmBlock, titleVisibility: .visible) {
            Button(L(store.blockedUserIds.contains(p.id) ? "safety.unblock" : "safety.block"), role: .destructive) {
                Task {
                    do { try await store.setUserBlocked(p.id, blocked: !store.blockedUserIds.contains(p.id)) }
                    catch { store.show(L10n.errorText(error)) }
                }
            }
            Button(L("common.cancel"), role: .cancel) {}
        } message: { Text(L("safety.blockHint")) }
    }

    /// El directo que ya existe con esa persona o uno nuevo (mismo camino que «Mensaje nuevo»).
    private func message() {
        Task { do { try await store.openDirect(with: p.id) } catch { store.show(L10n.errorText(error)) } }
    }
}

// MARK: - Reuniones, tareas y lo compartido de un chat

private struct InfoMeetings: View {
    @Environment(AppStore.self) private var store
    let conversationId: String
    @Binding var sheet: InfoSheet?
    @State private var load = InfoLoad.wait

    var body: some View {
        let now = Date()
        let next = store.events.values.filter { $0.conversationId == conversationId && AgendaRules.isOpen($0, now) }.sorted(by: AgendaRules.byStart)
        Section {
            if next.isEmpty { InfoNothing(load: load, text: L("info.noMeetings")) { Task { await fetch() } } }
            ForEach(next.prefix(3)) { e in
                Button { store.push(.event(e.id)) } label: { EventRow(event: e, showConv: false) }.buttonStyle(.plain)
            }
            if next.count > 3 { InfoMore(text: L("info.calendar"), id: "details.calendar") { sheet = .agenda(conversationId) } }
        } header: {
            InfoHeader(title: L("info.meetings"), count: next.count, addLabel: L("cal.newTitle"), addId: "details.newMeeting") { sheet = .newEvent(conversationId) }
        }
        .task(id: conversationId) { await fetch() }
    }

    private func fetch() async {
        do {
            _ = try await store.loadEvents(from: Date().addingTimeInterval(-3600), to: Date().addingTimeInterval(60 * 86400), conversationId: conversationId)
            load = .ok
        } catch { if !Task.isCancelled { load = .failed } }
    }
}

private struct InfoTasks: View {
    @Environment(AppStore.self) private var store
    let conversationId: String
    let canCreate: Bool
    @Binding var sheet: InfoSheet?
    @State private var load = InfoLoad.wait

    var body: some View {
        let here = store.issues.values.filter { $0.conversationId == conversationId }
        let open = here.filter { !$0.status.closed && $0.parentIssueId == nil }.sorted(by: AgendaRules.byDue)
        Section {
            if open.isEmpty { InfoNothing(load: load, text: L("info.noTasks")) { Task { await fetch() } } }
            ForEach(open.prefix(3)) { i in IssueRow(issue: i, showWhere: false) { store.push(.issue(i.id)) } }
            if open.count > 3 || here.count > open.count { InfoMore(text: L("info.allTasks"), id: "details.allTasks") { sheet = .tasks(conversationId) } }
        } header: {
            InfoHeader(title: L("nav.issues"), count: open.count, addLabel: L("issue.newTitle"), addId: "details.newTask",
                       onAdd: canCreate ? { sheet = .newTask(conversationId, []) } : nil)
        }
        .task(id: conversationId) { await fetch() }
    }

    private func fetch() async {
        do { _ = try await store.loadIssues(conversationId: conversationId); load = .ok } catch { if !Task.isCancelled { load = .failed } }
    }
}

struct InfoShared: View {
    @Environment(AppStore.self) private var store
    let c: ConversationDTO
    @Binding var sheet: InfoSheet?

    var body: some View {
        let pins = store.pins[c.id]?.count ?? 0
        Section(L("info.shared")) {
            Button { sheet = .pins(c.id) } label: { InfoRow(icon: "pin", title: L("pins.title"), value: pins > 0 ? "\(pins)" : nil) }
                .buttonStyle(.plain).accessibilityIdentifier("details.pins")
            if let ws = c.workspaceId {
                Button { store.push(.drive(workspaceId: ws, folderId: nil)) } label: { InfoRow(icon: "folder", title: L("nav.files")) }
                    .buttonStyle(.plain).accessibilityIdentifier("details.files")
            }
        }
    }
}
