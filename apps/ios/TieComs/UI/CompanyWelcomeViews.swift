import SwiftUI

// Viralidad entre empresas (CH102, docs/VIRALIDAD-EMPRESAS.md), igual que la web (screens/Welcome.tsx):
//  - CompanyWelcomeCard: llegó la primera persona de otra empresa al grupo («member.joined» con `company`).
//  - GroupWelcomeCard: el grupo recién creado con otra empresa («group.created» con `with`).
//  - CompanySetupCard: «Configura tu empresa» para la empresa invitada (invitar a su equipo, más grupos, otra empresa).
// Los botones reusan las hojas de siempre: «Agregar al grupo» (AddMembersSheet) y «Nuevo grupo» (NewGroupSheet).

/// Hojas que abren las tarjetas.
enum WelcomeSheet: Identifiable {
    /// «Agregar al grupo»; `mine` = abre en «De {mi empresa}».
    case addMembers(String, mine: Bool)
    case newGroup(NewGroupPreset)
    var id: String {
        switch self {
        case .addMembers(let c, let mine): return "add-\(c)-\(mine)"
        case .newGroup(let p): return "new-\(p)"
        }
    }
}

private extension View {
    func welcomeSheet(_ item: Binding<WelcomeSheet?>) -> some View {
        sheet(item: item) { s in
            switch s {
            case .addMembers(let c, let mine): AddMembersSheet(conversationId: c, preferMyOrg: mine)
            case .newGroup(let p): NewGroupSheet(preset: p)
            }
        }
    }

    /// Tarjeta redondeada de las bienvenidas y la guía.
    func welcomeCardStyle(accent: Bool = true) -> some View {
        padding(14)
            .frame(maxWidth: 420, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Theme.surface))
            .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(accent ? Theme.orange.opacity(0.35) : Theme.textSecondary.opacity(0.2)))
            .shadow(color: .black.opacity(0.05), radius: 6, y: 2)
    }
}

/// Marca de una empresa que aún no tiene ficha (pendiente o sin datos): su inicial, con borde punteado si falta que entre.
struct PendingOrgMark: View {
    var name: String
    var size: CGFloat = 40
    var dashed = true
    var body: some View {
        Text(name.first.map { String($0).uppercased() } ?? "?")
            .font(.system(size: size * 0.4, weight: .bold))
            .foregroundStyle(dashed ? Theme.textSecondary : .white)
            .frame(width: size, height: size)
            .background(RoundedRectangle(cornerRadius: size * 0.28).fill(dashed ? Theme.bubbleOther.opacity(0.5) : Color(hex: 0x1F6FEB)))
            .overlay {
                if dashed {
                    RoundedRectangle(cornerRadius: size * 0.28).strokeBorder(Theme.textSecondary.opacity(0.6), style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                }
            }
            .accessibilityHidden(true)
    }
}

/// Las dos marcas unidas (anfitriona · 🤝 · la que llega).
private struct MarksPair<Left: View, Right: View>: View {
    var join: String
    @ViewBuilder var left: Left
    @ViewBuilder var right: Right
    var body: some View {
        HStack(spacing: 8) {
            left
            Text(join).font(.title3)
            right
        }
        .accessibilityHidden(true)
    }
}

/// Chip de «Qué pueden hacer juntos».
private struct FeatureChip: View {
    var text: String
    var body: some View {
        Text(text)
            .font(.caption.weight(.medium))
            .foregroundStyle(Theme.textPrimary)
            .padding(.horizontal, 10).padding(.vertical, 5)
            .background(Capsule().fill(Theme.bubbleOther))
    }
}

// MARK: - Bienvenida de empresa

/// La otra empresa llegó al grupo: marcas con 🤝, qué pueden hacer juntos y, según quién soy, invitar a mi equipo o saludar.
struct CompanyWelcomeCard: View {
    @Environment(AppStore.self) private var store
    let message: MessageDTO
    let payload: WelcomeCards.Company
    var canPost: Bool
    @State private var waved = false
    @State private var sheet: WelcomeSheet?

    var body: some View {
        if let d = store.data {
            let conv = store.meta(message.conversationId)
            let ws = conv?.workspaceId.flatMap { wid in d.workspaces.first { $0.id == wid } }
            let newcomer = Naming.person(d, message.authorId)
            let company = payload.companyId.flatMap { d.organization(id: $0) }
            let host = ws.flatMap { d.organization(id: $0.owningOrgId) }
            let companyName = company?.name ?? payload.company
            let hostName = host?.name ?? payload.host ?? ""
            let iAmCompany = payload.companyId.map { CompanySetups.myOrgIds(d).contains($0) } ?? false
            let isMe = message.authorId == d.me.id
            let fullName = newcomer?.name ?? payload.name ?? ""
            let first = WelcomeCards.firstName(fullName)
            let title = isMe ? L("welcome.titleMe", ["company": companyName]) : L("welcome.title", ["company": companyName])
            VStack(alignment: .leading, spacing: 10) {
                MarksPair(join: "🤝") {
                    OrgMark(org: host, size: 40)
                } right: {
                    if let company { OrgMark(org: company, size: 40) } else { PendingOrgMark(name: companyName, dashed: false) }
                }
                Text(title).font(.headline).foregroundStyle(Theme.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                Text(isMe ? L("welcome.bodyMe", ["company": companyName, "host": hostName])
                          : L("welcome.body", ["name": fullName, "company": companyName, "host": hostName]))
                    .font(.subheadline).foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                FlowLayout(spacing: 6) {
                    FeatureChip(text: "💬 " + L("welcome.featChat"))
                    FeatureChip(text: "☑ " + L("welcome.featTasks"))
                    FeatureChip(text: "📎 " + L("welcome.featFiles"))
                    FeatureChip(text: "📞 " + L("welcome.featCalls"))
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel(L("welcome.featsLabel"))
                actions(conv: conv, ws: ws, iAmCompany: iAmCompany, isMe: isMe, first: first, companyName: companyName)
            }
            .welcomeCardStyle()
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(title)
            .accessibilityIdentifier("welcome.company")
            .welcomeSheet($sheet)
        }
    }

    @ViewBuilder
    private func actions(conv: ConversationDTO?, ws: WorkspaceDTO?, iAmCompany: Bool, isMe: Bool, first: String, companyName: String) -> some View {
        if iAmCompany, conv != nil || ws != nil {
            HStack(spacing: 8) {
                if let conv {
                    Button { sheet = .addMembers(conv.id, mine: true) } label: { Label(L("setup.teamBtn"), systemImage: "person.badge.plus") }
                        .primaryProminent()
                        .accessibilityIdentifier("welcome.inviteTeam")
                }
                if let ws {
                    Button { sheet = .newGroup(.workspace(ws.id)) } label: { Label(L("setup.groupBtn"), systemImage: "number") }
                        .buttonStyle(.bordered).tint(Theme.accentText)
                        .accessibilityIdentifier("welcome.newGroup")
                }
            }
            .controlSize(.small)
        } else if !iAmCompany && !isMe && canPost {
            Button {
                waved = true
                Haptics.tap()
                if store.send(message.conversationId, body: L("welcome.waveText", ["name": first, "company": companyName])) == nil { waved = false }
            } label: {
                Text(waved ? "✓ " + L("welcome.waved") : "👋 " + L("welcome.wave", ["name": first]))
            }
            .primaryProminent()
            .controlSize(.small)
            .disabled(waved)
            .accessibilityIdentifier("welcome.wave")
        }
    }
}

// MARK: - Grupo con otra empresa

/// El grupo recién creado con otra empresa: qué es, quién llega y cómo invitarla.
struct GroupWelcomeCard: View {
    @Environment(AppStore.self) private var store
    let message: MessageDTO
    let payload: WelcomeCards.Group
    @State private var sheet: WelcomeSheet?

    var body: some View {
        if let d = store.data {
            let conv = store.meta(message.conversationId)
            let ws = conv?.workspaceId.flatMap { wid in d.workspaces.first { $0.id == wid } }
            let mine = CompanySetups.myOrgIds(d)
            let host = ws.flatMap { d.organization(id: $0.owningOrgId) }
            let other = ws.flatMap { w in w.organizationIds.first { $0 != w.owningOrgId } }.flatMap { d.organization(id: $0) }
            let myOrg = ws?.organizationIds.first { mine.contains($0) }.flatMap { d.organization(id: $0) }
            let pending = other == nil
            let creator = Naming.person(d, message.authorId)
            let canInvite = conv.map { $0.kind == .group && AddInvite.supportsInvite(d, $0) } == true && ws?.myRole != "guest"
            let withName = other?.name ?? payload.with
            let name = payload.name ?? conv?.name ?? ""
            VStack(alignment: .leading, spacing: 10) {
                MarksPair(join: "＋") {
                    if let host { CompanyMark(company: Company(host), size: 34) } else { OrgMark(org: host, size: 34) }
                } right: {
                    if let other { CompanyMark(company: Company(other), size: 34) } else { PendingOrgMark(name: payload.with, size: 34) }
                }
                Text("#" + name).font(.headline).foregroundStyle(Theme.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                Text(L("gwelcome.body", ["name": WelcomeCards.firstName(creator?.name ?? ""), "host": host?.name ?? "", "with": withName]))
                    .font(.subheadline).foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                VStack(alignment: .leading, spacing: 6) {
                    tip("clock.arrow.circlepath", L("gwelcome.tipHistory", ["with": withName]))
                    tip("lock", L("gwelcome.tipInternal", ["host": myOrg?.name ?? host?.name ?? ""]))
                    tip("checklist", L("gwelcome.tipTasks"))
                }
                if pending && canInvite, let conv {
                    HStack(spacing: 8) {
                        Text(L("gwelcome.waiting", ["with": payload.with]))
                            .font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                            .padding(.horizontal, 8).padding(.vertical, 4)
                            .background(Capsule().strokeBorder(Theme.textSecondary.opacity(0.5), style: StrokeStyle(lineWidth: 1, dash: [3, 2])))
                            .lineLimit(1)
                        Button { sheet = .addMembers(conv.id, mine: false) } label: { Label(L("gwelcome.invite", ["with": payload.with]), systemImage: "plus") }
                            .primaryProminent()
                            .controlSize(.small)
                            .accessibilityIdentifier("gwelcome.invite")
                    }
                }
            }
            .welcomeCardStyle(accent: !pending)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(L("gwelcome.title", ["name": name]))
            .accessibilityIdentifier("welcome.group")
            .welcomeSheet($sheet)
        }
    }

    private func tip(_ icon: String, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: icon).font(.caption).foregroundStyle(Theme.accentText).frame(width: 16)
            Text(text).font(.footnote).foregroundStyle(Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
        }
    }
}

// MARK: - «Configura tu empresa»

/// Arriba de un grupo de una relación que otra empresa abrió conmigo, mientras falten pasos y no se oculte («Ahora no»).
struct CompanySetupBanner: View {
    @Environment(AppStore.self) private var store
    let conversation: ConversationDTO
    @State private var hidden = CompanySetups.hidden()

    var body: some View {
        if conversation.kind == .group, let d = store.data,
           let setup = CompanySetups.setup(d, workspaceId: conversation.workspaceId), !hidden.contains(setup.workspaceId) {
            CompanySetupCard(setup: setup, compact: true) {
                withAnimation(.easeInOut(duration: 0.2)) { CompanySetups.hide(setup.workspaceId); hidden = CompanySetups.hidden() }
            }
            .padding(.horizontal, 12).padding(.vertical, 6)
            .transition(.opacity.combined(with: .move(edge: .top)))
        }
    }
}

/// Las guías pendientes de todas mis relaciones (portada de Grupos).
struct CompanySetupList: View {
    let setups: [CompanySetup]
    @State private var hidden = CompanySetups.hidden()

    var body: some View {
        ForEach(setups.filter { !hidden.contains($0.workspaceId) }) { s in
            // Solo el paso que sigue: así las empresas quedan a la vista.
            LooseSection {
                CompanySetupCard(setup: s, compact: true) {
                    withAnimation(.easeInOut(duration: 0.2)) { CompanySetups.hide(s.workspaceId); hidden = CompanySetups.hidden() }
                }
                .padding(.vertical, 6)
            }
        }
    }
}

/// Tarjeta «Configura {empresa} en Chaggu»: marca, cambiar nombre, n/3, barra de progreso, × y los tres pasos con su botón
/// (el siguiente pendiente resaltado). `compact` (en Grupos y dentro del chat): solo el siguiente paso, con «Ver los 3 pasos».
struct CompanySetupCard: View {
    @Environment(AppStore.self) private var store
    let setup: CompanySetup
    var compact = false
    var onHide: () -> Void
    @State private var expanded = false
    @State private var renaming = false
    @State private var newName = ""
    @State private var busy = false
    @State private var sheet: WelcomeSheet?

    var body: some View {
        let total = setup.steps.count
        let org = store.data.flatMap { $0.organization(id: setup.orgId) }
        let vars = ["org": setup.orgName, "host": setup.hostName]
        let shown = compact && !expanded ? setup.steps.filter { $0.key == setup.next } : setup.steps
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 10) {
                OrgMark(org: org, size: 36)
                VStack(alignment: .leading, spacing: 3) {
                    Text(L("setup.title", vars)).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityAddTraits(.isHeader)
                    Text(L("setup.sub", vars)).font(.caption).foregroundStyle(Theme.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if setup.canRename {
                        Button { newName = setup.orgName; renaming = true } label: {
                            Text("✎ " + L("setup.rename")).font(.caption.weight(.semibold)).foregroundStyle(Theme.accentText)
                        }
                        .buttonStyle(.plain)
                        .disabled(busy)
                        .accessibilityIdentifier("setup.rename")
                    }
                }
                Spacer(minLength: 4)
                Text("\(setup.doneCount)/\(total)")
                    .font(.caption.weight(.bold).monospacedDigit()).foregroundStyle(Theme.accentText)
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background(Capsule().fill(Theme.orange.opacity(0.12)))
                    .accessibilityLabel(L("setup.progress", ["n": setup.doneCount, "total": total]))
                Button(action: onHide) {
                    Image(systemName: "xmark").font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                        .frame(width: 28, height: 28)
                        .padding(8).contentShape(Rectangle()).padding(-8) // 44 pt para el dedo, sin mover nada
                }
                .buttonStyle(.plain)
                .accessibilityLabel(L("setup.hide"))
                .accessibilityIdentifier("setup.hide")
            }
            progressBar
            VStack(spacing: 10) {
                ForEach(shown, id: \.key) { step in stepRow(step, vars: vars) }
            }
            if compact && setup.steps.count > 1 {
                Button {
                    withAnimation(.easeInOut(duration: 0.2)) { expanded.toggle() }
                } label: {
                    Label(expanded ? L("setup.hideSteps") : L("setup.showSteps", ["total": total]), systemImage: expanded ? "chevron.up" : "chevron.down")
                        .font(.caption.weight(.semibold)).foregroundStyle(Theme.accentText)
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("setup.toggleSteps")
            }
        }
        .welcomeCardStyle()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("setup.card.\(setup.workspaceId)")
        .welcomeSheet($sheet)
        .alert(L("setup.rename"), isPresented: $renaming) {
            TextField(L("setup.nameLabel"), text: $newName)
                .textInputAutocapitalization(.words)
            Button(L("common.cancel"), role: .cancel) {}
            Button(L("common.save")) { rename() }
        } message: {
            Text(L("setup.nameLabel"))
        }
    }

    private var progressBar: some View {
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(Theme.bubbleOther)
                Capsule().fill(LinearGradient(colors: [Theme.orange, Theme.orangeLight], startPoint: .leading, endPoint: .trailing))
                    .frame(width: max(setup.doneCount > 0 ? 6 : 0, g.size.width * setup.progress))
            }
        }
        .frame(height: 6)
        .animation(.easeInOut(duration: 0.3), value: setup.doneCount)
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private func stepRow(_ step: CompanySetup.Step, vars: [String: String]) -> some View {
        let isNext = step.key == setup.next
        HStack(alignment: .center, spacing: 10) {
            ZStack {
                Circle().fill(step.done ? Theme.primaryFill : Color.clear)
                Circle().strokeBorder(step.done ? Color.clear : (isNext ? Theme.orange : Theme.textSecondary.opacity(0.4)), lineWidth: 1.5)
                if step.done { Image(systemName: "checkmark").font(.system(size: 10, weight: .bold)).foregroundStyle(Theme.onPrimary) }
            }
            .frame(width: 20, height: 20)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(L("setup.\(step.key.rawValue)", vars))
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(step.done ? Theme.textSecondary : Theme.textPrimary)
                    .strikethrough(step.done, color: Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                if !step.done {
                    Text(L("setup.\(step.key.rawValue)Hint", vars)).font(.caption).foregroundStyle(Theme.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 4)
            if !step.done && (step.key != .team || setup.conversationId != nil) {
                let b = Button { act(step.key) } label: { Text(L("setup.\(step.key.rawValue)Btn", vars)).lineLimit(1) }
                    .controlSize(.small)
                    .accessibilityIdentifier("setup.step.\(step.key.rawValue)")
                if isNext { b.primaryProminent() } else { b.buttonStyle(.bordered).tint(Theme.accentText) }
            }
        }
    }

    private func act(_ key: CompanySetup.StepKey) {
        Haptics.tap()
        switch key {
        case .team: if let c = setup.conversationId { sheet = .addMembers(c, mine: true) }
        case .group: sheet = .newGroup(.workspace(setup.workspaceId))
        case .company: sheet = .newGroup(.newCompany(setup.orgId))
        }
    }

    private func rename() {
        let n = newName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard n.count >= 2, n != setup.orgName else { return }
        busy = true
        Task {
            defer { busy = false }
            do { try await store.renameOrganization(setup.orgId, name: n); store.show(L("setup.renamed")) }
            catch { store.show(L10n.errorText(error)) }
        }
    }
}
