import SwiftUI

/// Ficha de una persona (mencionada, autor de un mensaje o participante de un grupo), como hoja. CH102 y CH125: foto,
/// rol en el grupo, atajos y lo que tenemos en común.
struct PersonCardSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let personId: String
    /// Grupo desde el que se abrió (su rol ahí y la etiqueta «Admin del grupo»).
    var conversationId: String? = nil

    /// «Enviar mensaje» solo para otra persona humana que no bloqueé (ni a mí, ni a gg u otros agentes).
    static func canMessage(_ p: PersonDTO, me: String, blocked: Set<String>) -> Bool {
        p.id != me && p.kind == "human" && !blocked.contains(p.id)
    }

    var body: some View {
        NavigationStack {
            Group {
                if let d = store.data, let p = Naming.person(d, personId) {
                    PersonInfoList(d: d, p: p, conv: conversationId.flatMap { store.meta($0) }, onLeave: { dismiss() })
                } else {
                    ContentUnavailableView(L("chat.formerParticipant"), systemImage: "person.slash")
                }
            }
            .background(Theme.background.ignoresSafeArea())
            .navigationTitle(L("info.person"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("common.close")) { dismiss() }.accessibilityIdentifier("person.close") } }
        }
        .sheetToasts()
        .companySheets()
        .infoCard("person:" + personId)
        .accessibilityIdentifier("person.card")
    }
}

/// Lo que se ve de una persona: en la hoja y, en un directo, al tocar su nombre. `conv` es el grupo desde donde se abrió
/// o el directo con ella.
struct PersonInfoList: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let d: BootstrapDTO
    let p: PersonDTO
    let conv: ConversationDTO?
    /// Cierra la hoja antes de ir a otra pantalla (nil = la ficha está dentro de la navegación).
    var onLeave: (() -> Void)? = nil

    @State private var sheet: InfoSheet?
    @State private var busy = false
    @State private var pending: PendingAdminAction?
    @State private var allGroups = false
    // Seguridad (admins): cerrar la sesión de la persona en todos sus dispositivos.
    @State private var confirmSignOut = false
    @State private var signOutReason = ""
    @State private var signingOut = false
    @State private var signOutResult: (ok: Bool, text: String)?

    private var isMe: Bool { p.id == d.me.id }
    private var isBot: Bool { GroupAdmins.isBot(p) }
    private var direct: ConversationDTO? { conv?.kind == .direct ? conv : nil }
    private var group: ConversationDTO? { conv.flatMap { $0.kind != .direct && $0.memberIds.contains(p.id) ? $0 : nil } }
    private var firstName: String { p.name.split(separator: " ").first.map(String.init) ?? p.name }

    var body: some View {
        List {
            Section { hero }
                .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
                .listRowBackground(Color.clear)
            if let group { inGroup(group) }
            if !isMe && !isBot {
                MeetingsTogether(id: "person", title: L("info.commonMeetings"), none: L("info.noCommonMeetings"), onOpen: go,
                             pick: { AgendaRules.meetings($0, me: d.me.id, with: p.id) }) { withDirect { sheet = .newEvent($0) } }
                TasksTogether(id: "person", title: L("info.commonTasks"), none: L("info.noCommonTasks"), onOpen: go, pick: { all in
                    let t = AgendaRules.tasks(all, me: d.me.id, with: p.id)
                    return [.init(label: L("info.yourTurn"), list: t.mine), .init(label: L("info.theirTurn", ["name": firstName]), list: t.theirs)]
                }) { giveTask() }
            }
            commonGroups
            contact
            if let direct {
                InfoShared(c: direct, sheet: $sheet)
                MuteSection(conv: direct)
                ChatSoundRow(conv: direct)
            }
            if let orgId = PersonProfile.signOutOrg(d, p) { security(orgId: orgId) }
        }
        .listStyle(.insetGrouped)
        .listSectionSpacing(.compact)
        .scrollContentBackground(.hidden)
        .contentMargins(.top, 6, for: .scrollContent)
        .environment(\.defaultMinListRowHeight, 24)
        .disabled(busy)
        .infoSheets($sheet)
        .issueSheets(host: "person-\(p.id)")
        .adminActionDialog($pending, person: p, conversationId: group?.id)
    }

    // MARK: Arriba: quién es y qué puedo hacer con ella

    private var hero: some View {
        let org = Naming.org(d, p.orgId), role = MemberTags.of(group, p.id)
        return VStack(spacing: 6) {
            Avatar(person: p, org: org, size: 104).padding(.bottom, 4)
            Text(p.name + (isMe ? " " + L("common.you") : "")).font(.title2.weight(.bold)).multilineTextAlignment(.center)
            if let role { RoleChip(text: role).accessibilityIdentifier("person.roleHere") }
            if let title = p.title, !title.isEmpty {
                Text(title).font(.subheadline).foregroundStyle(Theme.textSecondary).multilineTextAlignment(.center)
            }
            badges(org: org)
            if let time = PersonProfile.localTime(p), !isMe {
                Label("\(L("person.local")): \(time)", systemImage: "clock").font(.footnote).foregroundStyle(Theme.textSecondary)
                    .accessibilityIdentifier("person.localTime")
            }
            if !actions.isEmpty { InfoActions(items: actions).padding(.top, 10) }
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .contain)
    }

    private var actions: [InfoAction] {
        guard PersonCardSheet.canMessage(p, me: d.me.id, blocked: store.blockedUserIds) else {
            guard isMe, direct == nil else { return [] }
            return [InfoAction(id: "person.editProfile", icon: "pencil", label: L("profile.edit"), primary: true) { go(.profile) }]
        }
        var out: [InfoAction] = []
        if direct == nil { out.append(InfoAction(id: "person.sendMessage", icon: "bubble.left.fill", label: L("info.message"), primary: true) { open(call: nil) }) }
        if d.callsEnabled {
            out.append(InfoAction(id: "person.call", icon: "phone.fill", label: L("person.call")) { open(call: "audio") })
            out.append(InfoAction(id: "person.video", icon: "video.fill", label: L("info.video")) { open(call: "video") })
        }
        out.append(InfoAction(id: "person.meeting", icon: "calendar.badge.plus", label: L("info.meeting")) { withDirect { sheet = .newEvent($0) } })
        out.append(InfoAction(id: "person.task", icon: "checklist", label: L("issue.drawerTitle")) { giveTask() })
        if let direct { out.append(InfoAction(id: "info.search", icon: "magnifyingglass", label: L("info.search")) { store.searchInChat = direct.id; dismiss() }) }
        return out
    }

    /// Empresa (con su marca), «Invitado externo», «Bot» y «Admin del grupo».
    @ViewBuilder private func badges(org: OrganizationDTO?) -> some View {
        // Lo que alguien escribió de sí mismo no es su empresa: se dice que lo dice.
        let says = org == nil ? filled(p.company) : nil, company = filled(p.company) ?? org?.name
        let isAdmin = group.map { GroupAdmins.isAdmin($0, p.id) } ?? false, alone = org == nil && p.kind == "human" && !isBot
        if company != nil || p.guest || isBot || isAdmin || alone {
            HStack(spacing: 6) {
                if let org { CompanyChip(company: Company(org), label: company).accessibilityIdentifier("person.company") }
                else if says != nil || alone {
                    Text(says.map { L("person.saysFrom", ["company": $0]) } ?? L("common.noCompany")).font(.caption.weight(.semibold)).lineLimit(1)
                        .padding(.horizontal, 8).padding(.vertical, 5).background(Capsule().fill(Theme.surface))
                        .accessibilityIdentifier("person.company")
                }
                if p.guest { tag(L("person.guest")) }
                if isBot { tag(L("chat.bot")) }
                if isAdmin { tag(L("person.admin")).accessibilityIdentifier("person.adminBadge") }
            }
        }
    }

    private func tag(_ text: String) -> some View {
        Text(text).font(.caption2.weight(.semibold)).foregroundStyle(Theme.accentText)
            .padding(.horizontal, 7).padding(.vertical, 3)
            .background(Capsule().fill(Theme.orange.opacity(0.14)))
    }

    // MARK: En este grupo: su rol y lo que puede hacer quien administra

    @ViewBuilder private func inGroup(_ g: ConversationDTO) -> some View {
        let canRole = MemberTags.canEdit(g, userId: p.id, me: d.me.id)
        let admin = GroupAdmins.actions(g, person: p, me: d.me.id)
        if canRole || !admin.isEmpty {
            Section(L("info.inGroup", ["name": Naming.title(d, g)])) {
                if canRole {
                    Button { sheet = .role(g.id, p.id) } label: {
                        InfoRow(icon: "tag", title: L(isMe ? "mtag.mine" : "mtag.his"),
                                value: MemberTags.of(g, p.id) ?? L(isMe ? "mtag.empty" : "mtag.emptyFor"))
                    }
                    .buttonStyle(.plain).accessibilityIdentifier("person.setRole")
                }
                ForEach(admin) { a in
                    Button { pending = PendingAdminAction(action: a, session: store.sessionStamp) } label: {
                        InfoRow(icon: a.systemImage, title: L(a.labelKey), tint: a.isDestructive ? .red : Theme.accentText,
                                titleColor: a.isDestructive ? .red : Theme.textPrimary, chevron: false)
                    }
                    .buttonStyle(.plain).accessibilityIdentifier("person.do.\(a.rawValue)")
                }
            }
        }
    }

    // MARK: Grupos en común y contacto

    @ViewBuilder private var commonGroups: some View {
        let common = AgendaRules.groups(d, with: p.id)
        if !common.isEmpty {
            Section {
                ForEach(allGroups ? common : Array(common.prefix(4))) { c in
                    Button {
                        onLeave?()
                        store.navigate(to: .conversation(c.id))
                    } label: {
                        HStack(spacing: 12) {
                            ConvIcon(d: d, c: c, size: 34)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(Naming.title(d, c)).lineLimit(1).foregroundStyle(Theme.textPrimary)
                                if let role = MemberTags.of(c, p.id) {
                                    Label(role, systemImage: "tag.fill").labelStyle(TagLabel()).font(.subheadline).foregroundStyle(Theme.textPrimary.opacity(0.8)).lineLimit(1)
                                } else {
                                    let sub = Naming.subtitle(d, c)
                                    if !sub.isEmpty { Text(sub).font(.subheadline).foregroundStyle(Theme.textSecondary).lineLimit(1) }
                                }
                            }
                            Spacer(minLength: 4)
                            Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary.opacity(0.6)).accessibilityHidden(true)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("person.group.\(c.id)")
                }
                if common.count > 4 { InfoMore(text: allGroups ? L("info.less") : L("info.seeAll", ["n": common.count]), id: "person.allGroups") { withAnimation { allGroups.toggle() } } }
            } header: { InfoHeader(title: L("person.inGroups"), count: common.count).accessibilityIdentifier("person.commonGroups") }
        }
    }

    @ViewBuilder private var contact: some View {
        let phone = p.phone ?? "", area = p.area ?? "", bio = p.bio ?? ""
        if !(phone + area + bio).isEmpty {
            Section(L("info.contact")) {
                if !phone.isEmpty {
                    if let u = URL(string: "tel:" + phone.filter { $0.isNumber || $0 == "+" }) {
                        Link(destination: u) { field("phone", "phone", L("person.phone"), phone) }.buttonStyle(.plain)
                    } else { field("phone", "phone", L("person.phone"), phone) }
                }
                if !area.isEmpty { field("area", "person.2", L("person.area"), area) }
                if !bio.isEmpty { field("bio", "text.quote", L("person.bio"), bio) }
            }
        } else if (p.title ?? "").isEmpty && !isBot && !isMe {
            Section { Text(L("person.noProfile")).font(.footnote).foregroundStyle(Theme.textSecondary) }
        }
    }

    private func field(_ id: String, _ icon: String, _ title: String, _ value: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Image(systemName: icon).foregroundStyle(Theme.accentText).frame(width: 28).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.caption).foregroundStyle(Theme.textSecondary)
                Text(value).foregroundStyle(Theme.textPrimary).textSelection(.enabled)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("person.field.\(id)")
    }

    // MARK: Seguridad

    /// Botón rojo, confirmación con motivo opcional (queda en la auditoría) y el resultado debajo.
    @ViewBuilder private func security(orgId: String) -> some View {
        Section(L("person.security")) {
            Button(role: .destructive) {
                signOutReason = ""; signOutResult = nil; confirmSignOut = true
            } label: {
                HStack {
                    Label(L("person.signOutAll"), systemImage: "rectangle.portrait.and.arrow.right").foregroundStyle(.red)
                    Spacer(minLength: 0)
                    if signingOut { ProgressView() }
                }
            }
            .disabled(signingOut)
            .accessibilityIdentifier("person.signOutAll")
            if let r = signOutResult {
                Text(r.text).font(.footnote).foregroundStyle(r.ok ? Theme.textSecondary : .red)
                    .accessibilityIdentifier(r.ok ? "person.signOutDone" : "person.signOutError")
            }
        }
        .alert(L("person.signOutAll"), isPresented: $confirmSignOut) {
            TextField(L("person.signOutReasonPh"), text: $signOutReason)
                .accessibilityLabel(L("person.signOutReason"))
                .accessibilityIdentifier("person.signOutReason")
            Button(L("person.signOutNow"), role: .destructive) { signOut(orgId: orgId) }
            Button(L("common.cancel"), role: .cancel) {}
        } message: {
            Text(L("person.signOutConfirm") + "\n\n" + L("person.signOutReason"))
        }
    }

    private func signOut(orgId: String) {
        signingOut = true
        let reason = signOutReason
        Task {
            do {
                let n = try await store.signOutMember(orgId: orgId, userId: p.id, reason: reason)
                signOutResult = (true, L("person.signOutDone", ["n": n]))
            } catch { signOutResult = (false, L10n.errorText(error)) }
            signingOut = false
        }
    }

    // MARK: Ir y crear

    private func go(_ r: Route) { onLeave?(); store.push(r) }

    /// Con su directo (se crea si no lo había), sin salir de la ficha.
    private func withDirect(_ then: @escaping (String) -> Void) {
        if let direct { then(direct.id); return }
        busy = true
        Task {
            do { then(try await store.directId(with: p.id)) } catch { store.show(L10n.errorText(error)) }
            busy = false
        }
    }

    /// En el grupo desde donde se abrió, si ahí puedo crear tareas; si no, en su directo.
    private func giveTask() {
        if let conv, conv.canPost, !Naming.isGuest(d, conv) { sheet = .newTask(conv.id, [p.id]) } else { withDirect { sheet = .newTask($0, [p.id]) } }
    }

    /// Abre su directo (el que ya existe o uno nuevo, como «Mensaje nuevo») y, si se pidió, llama desde ahí
    /// con el flujo de siempre (CallCenter.start).
    private func open(call kind: String?) {
        busy = true
        Task {
            do {
                let id = try await store.directId(with: p.id)
                onLeave?()
                if direct == nil { store.navigate(to: .conversation(id)) }
                if let kind { try await store.callCenter.start(id, kind: kind) }
            } catch { store.show(L10n.errorText(error)) }
            busy = false
        }
    }
}

/// La etiqueta de rol dentro de una fila: ícono pequeño y el texto pegado.
private struct TagLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 5) {
            configuration.icon.font(.caption2).foregroundStyle(Theme.accentText).accessibilityHidden(true)
            configuration.title
        }
    }
}

// MARK: - En común

/// Reuniones con alguien o con una empresa: las que vienen y, si se piden, las que ya pasaron.
struct MeetingsTogether: View {
    @Environment(AppStore.self) private var store
    /// De quién es la ficha: «person» o «company».
    let id: String
    let title: String
    let none: String
    var onOpen: (Route) -> Void
    var pick: ([CalendarEventDTO]) -> (next: [CalendarEventDTO], past: [CalendarEventDTO])
    var onAdd: (() -> Void)? = nil
    @State private var load = InfoLoad.wait
    @State private var past = false
    @State private var all = false

    var body: some View {
        let m = pick(Array(store.events.values))
        Section {
            if m.next.isEmpty { InfoNothing(load: load, text: none) { Task { await fetch() } } }
            ForEach(all ? m.next : Array(m.next.prefix(4))) { row($0) }
            if !all && m.next.count > 4 { InfoMore(text: L("info.seeAllF", ["n": m.next.count]), id: "\(id).allMeetings") { withAnimation { all = true } } }
            if past { ForEach(m.past.prefix(6)) { row($0) } }
            if !m.past.isEmpty { InfoMore(text: L(past ? "info.less" : "info.pastMeetings"), id: "\(id).pastMeetings") { withAnimation { past.toggle() } } }
        } header: {
            InfoHeader(title: title, count: m.next.count, addLabel: L("cal.newTitle"), addId: "\(id).newMeeting", onAdd: onAdd)
                .accessibilityIdentifier("\(id).meetings")
        }
        .task { await fetch() }
    }

    private func row(_ e: CalendarEventDTO) -> some View {
        Button { onOpen(.event(e.id)) } label: { EventRow(event: e) }.buttonStyle(.plain)
    }

    private func fetch() async {
        do {
            _ = try await store.loadEvents(from: Date().addingTimeInterval(-45 * 86400), to: Date().addingTimeInterval(60 * 86400))
            load = .ok
        } catch { if !Task.isCancelled { load = .failed } }
    }
}

/// Tareas abiertas con alguien o con una empresa, separadas por a quién le toca.
struct TasksTogether: View {
    struct Part: Identifiable {
        var label: String
        var list: [IssueDTO]
        /// Con una empresa son varias personas: se dice de quién es cada una.
        var owner = false
        var id: String { label }
    }
    @Environment(AppStore.self) private var store
    let id: String
    let title: String
    let none: String
    var onOpen: (Route) -> Void
    var pick: ([IssueDTO]) -> [Part]
    var onAdd: (() -> Void)? = nil
    @State private var load = InfoLoad.wait
    @State private var all = false

    var body: some View {
        let parts = pick(Array(store.issues.values)).filter { !$0.list.isEmpty }, n = parts.reduce(0) { $0 + $1.list.count }
        Section {
            if parts.isEmpty { InfoNothing(load: load, text: none) { Task { await fetch() } } }
            ForEach(parts) { p in
                sub(p.label)
                ForEach(all ? p.list : Array(p.list.prefix(4))) { row($0, p.owner) }
            }
            if !all && parts.contains(where: { $0.list.count > 4 }) { InfoMore(text: L("info.seeAllF", ["n": n]), id: "\(id).allTasks") { withAnimation { all = true } } }
        } header: {
            InfoHeader(title: title, count: n, addLabel: L("info.giveTask"), addId: "\(id).newTask", onAdd: onAdd)
                .accessibilityIdentifier("\(id).tasks")
        }
        .task { await fetch() }
    }

    private func sub(_ text: String) -> some View {
        Text(text).font(.footnote.weight(.semibold)).foregroundStyle(Theme.textSecondary)
            .listRowInsets(EdgeInsets(top: 10, leading: 18, bottom: 0, trailing: 18))
            .listRowSeparator(.hidden, edges: .bottom).accessibilityAddTraits(.isHeader)
    }

    private func row(_ i: IssueDTO, _ owner: Bool) -> some View { IssueRow(issue: i, showOwner: owner) { onOpen(.issue(i.id)) } }

    private func fetch() async {
        do { _ = try await store.loadIssues(open: true); load = .ok } catch { if !Task.isCancelled { load = .failed } }
    }
}

// MARK: - Rol en el grupo

/// Poner o cambiar un rol: se escribe con palabras propias y se ve cómo queda junto al nombre (como en WhatsApp).
struct RoleSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let conversationId: String
    let userId: String
    @State private var text = ""
    @State private var ready = false
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focused: Bool

    var body: some View {
        NavigationStack {
            if let d = store.data, let c = store.meta(conversationId), let p = Naming.person(d, userId) {
                let now = MemberTags.of(c, userId) ?? "", clean = MemberTags.clean(text) ?? "", mine = userId == d.me.id
                let first = p.name.split(separator: " ").first.map(String.init) ?? p.name
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        Text(L("mtag.in", ["name": Naming.title(d, c)])).font(.subheadline).foregroundStyle(Theme.textSecondary)
                        HStack(spacing: 8) {
                            TextField(L("mtag.ph"), text: $text)
                                .focused($focused).submitLabel(.done)
                                .onSubmit { if clean != now { save(clean) } }
                                .onChange(of: text) { _, v in
                                    if MemberTags.left(v) < 0 { text = String(String.UnicodeScalarView(v.unicodeScalars.prefix(MemberTags.maxLength))) }
                                }
                                .accessibilityLabel(mine ? L("mtag.mine") : L("mtag.of", ["name": p.name]))
                                .accessibilityIdentifier("role.field")
                            let left = MemberTags.left(text)
                            if left <= 12 { Text("\(left)").font(.footnote).monospacedDigit().foregroundStyle(Theme.textSecondary).accessibilityHidden(true) }
                            if !text.isEmpty {
                                Button { text = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.textSecondary) }
                                    .buttonStyle(.plain).accessibilityLabel(L("common.clear"))
                            }
                        }
                        .padding(14)
                        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Theme.surface))
                        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(focused ? Theme.accentText : Theme.textSecondary.opacity(0.3), lineWidth: focused ? 1.5 : 1))
                        FlowLayout(spacing: 8) {
                            ForEach(MemberTags.ideas(p, common: L("mtag.ideas"), current: clean), id: \.self) { idea in
                                Button { Haptics.tap(); text = idea } label: {
                                    Text(idea).font(.subheadline).padding(.horizontal, 12).padding(.vertical, 8)
                                        .background(Capsule().fill(Theme.surface)).overlay(Capsule().stroke(Theme.textSecondary.opacity(0.25)))
                                        .contentShape(Capsule())
                                }
                                .buttonStyle(.plain).foregroundStyle(Theme.textPrimary)
                            }
                        }
                        Text(mine ? L("mtag.help") : L("mtag.helpFor", ["name": first])).font(.footnote).foregroundStyle(Theme.textSecondary)
                        preview(d, p, clean)
                        if let error { Text(error).font(.footnote).foregroundStyle(.red) }
                        if !now.isEmpty {
                            Button(role: .destructive) { save("") } label: { Text(L("mtag.remove")).frame(maxWidth: .infinity, minHeight: 44) }
                                .buttonStyle(.plain).foregroundStyle(.red).disabled(busy).accessibilityIdentifier("role.remove")
                        }
                    }
                    .padding(20)
                }
                .background(Theme.background.ignoresSafeArea())
                .navigationTitle(mine ? L("mtag.mine") : L("mtag.of", ["name": first]))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button(L("common.cancel")) { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        if busy { ProgressView() } else {
                            Button(L("common.save")) { save(clean) }.disabled(clean == now).accessibilityIdentifier("role.save")
                        }
                    }
                }
                .onAppear {
                    guard !ready else { return }
                    ready = true; text = now; focused = true
                }
            }
        }
        .presentationDetents([.large])
        .interactiveDismissDisabled(busy)
    }

    /// Cómo lo verá el grupo: su nombre, el rol y lo último que dijo ahí (o dos renglones de muestra).
    private func preview(_ d: BootstrapDTO, _ p: PersonDTO, _ role: String) -> some View {
        let said = store.conversations[conversationId]?.messages.last { $0.authorId == userId && $0.kind == "text" && $0.deletedAt == nil && $0.body.count > 3 }?.body
        return VStack(alignment: .leading, spacing: 8) {
            Text(L("mtag.preview")).font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
            HStack(alignment: .bubbleTop, spacing: 8) {
                Avatar(person: p, org: nil, size: 28).alignmentGuide(.bubbleTop) { $0[.top] + 3 }
                VStack(alignment: .leading, spacing: 3) {
                    AuthorHeader(name: p.name, org: Naming.org(d, p.orgId)?.name ?? (p.guest ? L("common.guest") : nil), role: role.isEmpty ? nil : role, color: PersonColor.text(p.id))
                        .padding(.horizontal, 4)
                    Group {
                        if let said { Text(excerpt(said, 90)).font(.body) } else {
                            VStack(alignment: .leading, spacing: 7) {
                                Capsule().fill(Theme.textSecondary.opacity(0.25)).frame(width: 170, height: 9)
                                Capsule().fill(Theme.textSecondary.opacity(0.25)).frame(width: 110, height: 9)
                            }
                            .padding(.vertical, 4)
                        }
                    }
                    .padding(.horizontal, 13).padding(.vertical, 8)
                    .background(RoundedRectangle(cornerRadius: 18).fill(Theme.bubbleOther))
                    .alignmentGuide(.bubbleTop) { $0[.top] }
                }
                Spacer(minLength: 24)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func save(_ value: String) {
        guard !busy else { return }
        busy = true; error = nil
        Task {
            do {
                try await store.setMemberTag(conversationId, userId: userId, tag: value)
                Haptics.tap()
                store.show(L(value.isEmpty ? "mtag.removed" : "mtag.saved"))
                dismiss()
            } catch { self.error = L10n.errorText(error) }
            busy = false
        }
    }
}
