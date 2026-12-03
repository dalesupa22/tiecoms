import SwiftUI

/// Lista sobre el compositor al escribir «@»: participantes (los que más escriben primero), «@todos» en grupos y,
/// si coincide alguien que no está en el chat, «Añadir» (si puedo administrar) o «Preguntarle en un sidechat».
struct MentionPicker: View {
    let d: BootstrapDTO
    let c: ConversationDTO
    let query: String
    let messages: [MessageDTO]
    var onPick: (String, String) -> Void
    var onAdd: (PersonDTO) -> Void
    var onAskSide: (PersonDTO) -> Void

    var body: some View {
        let people = Array(MentionText.candidates(d, c, query: query, messages: messages).prefix(6))
        let fold: (String) -> String = { $0.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
        let q = fold(query)
        let showAll = MentionText.allowsAll(c) && (q.isEmpty || fold(L("mention.all")).hasPrefix(q) || "todos".hasPrefix(q) || "all".hasPrefix(q))
        let outsiders = people.isEmpty ? MentionText.outsiders(d, c, query: query) : []
        VStack(alignment: .leading, spacing: 0) {
            Text(L("mention.picker")).font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                .padding(.horizontal, 14).padding(.top, 8).padding(.bottom, 4)
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(people) { p in
                        Button { onPick(p.name, p.id) } label: {
                            HStack(spacing: 10) {
                                Avatar(person: p, org: Naming.org(d, p.orgId), size: 30)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(p.name).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                                    let line = [Naming.roleLine(p), Naming.org(d, p.orgId)?.name ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
                                    if !line.isEmpty { Text(line).font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(1) }
                                }
                                Spacer()
                            }
                            .padding(.horizontal, 14).padding(.vertical, 6)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("mention.pick.\(p.id)")
                    }
                    if showAll {
                        Button { onPick(L("mention.all"), Mention.all) } label: {
                            HStack(spacing: 10) {
                                Image(systemName: "person.3.fill").foregroundStyle(Theme.accentText).frame(width: 30, height: 30)
                                    .background(Circle().fill(Theme.orange.opacity(0.14)))
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(L("mention.allLabel")).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                                    Text(L("mention.allHint")).font(.caption).foregroundStyle(Theme.textSecondary)
                                }
                                Spacer()
                            }
                            .padding(.horizontal, 14).padding(.vertical, 6)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("mention.pick.all")
                    }
                    ForEach(outsiders) { p in
                        HStack(spacing: 8) {
                            Avatar(person: p, org: Naming.org(d, p.orgId), size: 26).opacity(0.7)
                            Text(L("mention.notInChat", ["name": p.name.split(separator: " ").first.map(String.init) ?? p.name]))
                                .font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(2)
                            Spacer()
                            if c.canManage && !Naming.isSide(c) && c.kind != .direct {
                                Button(L("mention.addToChat")) { onAdd(p) }.font(.caption.weight(.semibold))
                            }
                            if !Naming.isSide(c) { Button(L("mention.askSide")) { onAskSide(p) }.font(.caption.weight(.semibold)) }
                        }
                        .foregroundStyle(Theme.accentText)
                        .padding(.horizontal, 14).padding(.vertical, 6)
                        .accessibilityIdentifier("mention.outsider.\(p.id)")
                    }
                    if people.isEmpty && !showAll && outsiders.isEmpty {
                        Text(L("mention.noMatch")).font(.footnote).foregroundStyle(Theme.textSecondary).padding(14)
                    }
                }
            }
            .frame(maxHeight: 230)
        }
        .background(Theme.surface)
        .overlay(alignment: .top) { Divider() }
        .transition(.move(edge: .bottom).combined(with: .opacity))
        .accessibilityIdentifier("mention.picker")
    }
}

/// Ficha de una persona (mencionada, autor de un mensaje o participante de un grupo). CH102, como la web
/// (PersonProfileDialog): foto grande, cargo, empresa, etiquetas, hora local, atajos Mensaje / Llamar / Video,
/// datos del perfil y «Grupos en común».
struct PersonCardSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let personId: String
    /// Grupo desde el que se abrió (etiqueta «Admin del grupo»).
    var conversationId: String? = nil
    @State private var busy = false
    /// Seguridad (admins): cerrar la sesión de la persona en todos sus dispositivos.
    @State private var confirmSignOut = false
    @State private var signOutReason = ""
    @State private var signingOut = false
    @State private var signOutResult: (ok: Bool, text: String)?

    /// «Enviar mensaje» solo para otra persona humana que no bloqueé (ni a mí, ni a gg u otros agentes).
    static func canMessage(_ p: PersonDTO, me: String, blocked: Set<String>) -> Bool {
        p.id != me && p.kind == "human" && !blocked.contains(p.id)
    }

    var body: some View {
        if let d = store.data, let p = Naming.person(d, personId) {
            let org = Naming.org(d, p.orgId)
            let isMe = p.id == d.me.id
            let isBot = GroupAdmins.isBot(p)
            let conv = conversationId.flatMap { store.meta($0) }
            let fields: [(String, String, String)] = [("phone", L("person.phone"), p.phone ?? ""), ("area", L("person.area"), p.area ?? ""),
                                                      ("bio", L("person.bio"), p.bio ?? "")].filter { !$0.2.isEmpty }
            let common = PersonProfile.commonGroups(d, personId: p.id)
            ScrollView {
                VStack(spacing: 14) {
                    VStack(spacing: 6) {
                        Avatar(person: p, org: org, size: 96)
                        Text(p.name + (isMe ? " " + L("common.you") : "")).font(.title3.weight(.bold)).multilineTextAlignment(.center)
                        if let title = p.title, !title.isEmpty {
                            Text(title).font(.subheadline).foregroundStyle(Theme.textSecondary).multilineTextAlignment(.center)
                        }
                        badges(p, org: org, conv: conv, isBot: isBot)
                        if let time = PersonProfile.localTime(p) {
                            Label("\(L("person.local")): \(time)", systemImage: "clock")
                                .font(.footnote).foregroundStyle(Theme.textSecondary)
                                .accessibilityIdentifier("person.localTime")
                        }
                    }
                    if Self.canMessage(p, me: d.me.id, blocked: store.blockedUserIds) {
                        HStack(spacing: 10) {
                            action(L("common.message"), "bubble.left.fill", id: "person.sendMessage", primary: true) { open(p.id, call: nil) }
                            action(L("person.call"), "phone.fill", id: "person.call") { open(p.id, call: "audio") }
                            action(L("person.video"), "video.fill", id: "person.video") { open(p.id, call: "video") }
                        }
                        .disabled(busy)
                    }
                    if !fields.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach(fields, id: \.0) { f in
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(f.1).font(.caption).foregroundStyle(Theme.textSecondary)
                                    Text(f.2).font(.body).textSelection(.enabled)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .accessibilityElement(children: .combine)
                                .accessibilityIdentifier("person.field.\(f.0)")
                            }
                        }
                        .padding(12)
                        .background(RoundedRectangle(cornerRadius: 12).fill(Theme.surface))
                    } else if (p.title ?? "").isEmpty && !isBot {
                        Text(L("person.noProfile")).font(.footnote).foregroundStyle(Theme.textSecondary)
                    }
                    if !common.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("\(L("person.inGroups")) · \(common.count)").font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                            ForEach(common.prefix(6)) { c in
                                Button {
                                    dismiss()
                                    store.navigate(to: .conversation(c.id))
                                } label: {
                                    HStack(spacing: 10) {
                                        ConvIcon(d: d, c: c, size: 26)
                                        Text(Naming.title(d, c)).lineLimit(1).foregroundStyle(Theme.textPrimary)
                                        Spacer(minLength: 4)
                                        Image(systemName: "chevron.right").font(.caption).foregroundStyle(Theme.textSecondary).accessibilityHidden(true)
                                    }
                                    .padding(.vertical, 6).padding(.horizontal, 10)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityIdentifier("person.group.\(c.id)")
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("person.commonGroups")
                    }
                    if let orgId = PersonProfile.signOutOrg(d, p) {
                        securitySection(orgId: orgId, userId: p.id)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.top, 24).padding(.bottom, 16)
                .frame(maxWidth: .infinity)
            }
            .background(Theme.background.ignoresSafeArea())
            .accessibilityIdentifier("person.card")
        }
    }

    /// «Seguridad»: botón rojo, confirmación con motivo opcional (queda en la auditoría) y el resultado debajo.
    @ViewBuilder private func securitySection(orgId: String, userId: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(L("person.security")).font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
            Button(role: .destructive) {
                signOutReason = ""
                signOutResult = nil
                confirmSignOut = true
            } label: {
                HStack {
                    Image(systemName: "rectangle.portrait.and.arrow.right")
                    Text(L("person.signOutAll")).multilineTextAlignment(.leading)
                    Spacer(minLength: 0)
                    if signingOut { ProgressView() }
                }
                .padding(12)
                .background(RoundedRectangle(cornerRadius: 12).fill(Theme.surface))
            }
            .buttonStyle(.plain)
            .foregroundStyle(.red)
            .disabled(signingOut)
            .accessibilityIdentifier("person.signOutAll")
            if let r = signOutResult {
                Text(r.text).font(.footnote).foregroundStyle(r.ok ? Theme.textSecondary : .red)
                    .accessibilityIdentifier(r.ok ? "person.signOutDone" : "person.signOutError")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .alert(L("person.signOutAll"), isPresented: $confirmSignOut) {
            TextField(L("person.signOutReasonPh"), text: $signOutReason)
                .accessibilityLabel(L("person.signOutReason"))
                .accessibilityIdentifier("person.signOutReason")
            Button(L("person.signOutNow"), role: .destructive) { signOut(orgId: orgId, userId: userId) }
            Button(L("common.cancel"), role: .cancel) {}
        } message: {
            Text(L("person.signOutConfirm") + "\n\n" + L("person.signOutReason"))
        }
    }

    private func signOut(orgId: String, userId: String) {
        signingOut = true
        let reason = signOutReason
        Task {
            do {
                let n = try await store.signOutMember(orgId: orgId, userId: userId, reason: reason)
                signOutResult = (true, L("person.signOutDone", ["n": n]))
            } catch { signOutResult = (false, L10n.errorText(error)) }
            signingOut = false
        }
    }

    /// Empresa (con su marca), «Invitado externo», «Bot» y «Admin del grupo».
    @ViewBuilder private func badges(_ p: PersonDTO, org: OrganizationDTO?, conv: ConversationDTO?, isBot: Bool) -> some View {
        let company = (p.company?.isEmpty == false ? p.company : nil) ?? org?.name
        let isAdmin = conv.map { GroupAdmins.isAdmin($0, p.id) } ?? false
        if company != nil || p.guest || isBot || isAdmin {
            HStack(spacing: 6) {
                if let company {
                    HStack(spacing: 5) {
                        OrgMark(org: org, size: 18)
                        Text(company).font(.caption.weight(.semibold)).lineLimit(1)
                    }
                    .padding(.leading, 3).padding(.trailing, 8).padding(.vertical, 3)
                    .background(Capsule().fill(Theme.surface))
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("person.company")
                }
                if p.guest { tag(L("person.guest")) }
                if isBot { tag(L("chat.bot")) }
                if isAdmin { tag(L("person.admin")).accessibilityIdentifier("person.adminBadge") }
            }
        }
    }

    private func tag(_ text: String) -> some View {
        Text(text)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(Theme.accentText)
            .padding(.horizontal, 7).padding(.vertical, 3)
            .background(Capsule().fill(Theme.orange.opacity(0.14)))
    }

    @ViewBuilder private func action(_ title: String, _ icon: String, id: String, primary: Bool = false, run: @escaping () -> Void) -> some View {
        let label = VStack(spacing: 4) {
            Image(systemName: icon).font(.body.weight(.semibold))
            Text(title).font(.caption.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity).padding(.vertical, 6)
        Group {
            if primary { Button(action: run) { label }.primaryProminent() }
            else { Button(action: run) { label }.buttonStyle(.bordered).tint(Theme.accentText) }
        }
        .accessibilityIdentifier(id)
    }

    /// Abre su directo (el que ya existe o uno nuevo, como «Mensaje nuevo») y, si se pidió, llama desde ahí
    /// con el flujo de siempre (CallCenter.start).
    private func open(_ personId: String, call kind: String?) {
        busy = true
        Task {
            do {
                dismiss()
                try await store.openDirect(with: personId)
                if let kind, let d = store.data, let c = QuickSearch.direct(d, with: personId) {
                    try await store.callCenter.start(c.id, kind: kind)
                }
            } catch { store.show(L10n.errorText(error)) }
            busy = false
        }
    }
}
