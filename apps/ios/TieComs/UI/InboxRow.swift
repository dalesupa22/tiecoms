import SwiftUI

// La fila de un chat en Grupos y DMs (CH125, la misma de la web): dos líneas y una sola cifra. Arriba el nombre, su empresa
// y la hora; abajo lo último que se dijo y cuánto falta. Si lo pendiente está en un hilo, la fila muestra ese mensaje y al
// tocarla abre ahí.

/// Lo que falta por leer en una fila. Con «@» y el color de la marca si me mencionaron; en tinta si hay algo nuevo; en gris
/// y sin fondo si está silenciado (se ve, pero no llama).
struct ChatCount: View {
    var n: Int
    var level: InboxChat.Level
    var body: some View {
        switch level {
        case .quiet: EmptyView()
        case .muted:
            if n > 0 { Text(shown).font(.caption2.weight(.bold)).monospacedDigit().foregroundStyle(Theme.textSecondary).fixedSize().accessibilityHidden(true) }
        case .mention: pill(HStack(spacing: 1) { Text(L("mention.badge")).fontWeight(.heavy); if n > 1 { Text(shown) } }, fill: Theme.primaryFill, ink: Theme.onPrimary)
        case .unread: pill(Text(shown), fill: Theme.textPrimary, ink: Theme.background)
        }
    }
    private var shown: String { n > 99 ? "99+" : "\(n)" }
    private func pill(_ text: some View, fill: Color, ink: Color) -> some View {
        text.font(.caption2.weight(.bold)).monospacedDigit().foregroundStyle(ink)
            .padding(.horizontal, 6).frame(minWidth: 20, minHeight: 20)
            .background(Capsule().fill(fill)).fixedSize()
            .accessibilityHidden(true)
    }
}

struct HierarchyConvRow: View {
    @Environment(AppStore.self) private var store
    /// Con tamaños de accesibilidad (o «Máximo» en Tú) el nombre y la vista previa usan dos líneas.
    @Environment(\.dynamicTypeSize) private var typeSize
    var d: BootstrapDTO
    /// El chat con lo de sus hilos sumado y de quién habla la fila.
    var chat: InboxChat
    /// En Grupos los asuntos van en filas bajo el grupo: sin chip.
    var showIssueChip = true
    /// «{espacio} · {grupo}» cuando dos grupos de la misma empresa se llaman igual.
    var titleOverride: String? = nil
    /// Grupos: chip «◆ N · N! ⌄» que despliega o pliega sus asuntos (sin abrir el chat).
    var issuesToggle: IssuesToggle? = nil
    var onToggleIssues: (() -> Void)? = nil
    /// «Solo {empresa}» junto al nombre de un grupo interno (en la Lista basta el candado: el título ya lleva la empresa).
    var showOnlyOrg = true
    /// Empresa en gris junto al nombre: Lista, fijados, DMs 1:1 y búsqueda. En el Árbol no va.
    var company: String? = nil
    var onIssues: () -> Void

    static let iconSize: CGFloat = 42

    var body: some View {
        let c = chat.conv, lead = chat.lead, level = chat.level
        let big = typeSize.isAccessibilitySize
        let title = titleOverride ?? Naming.sideRowTitle(d, c)
        let beside = beside(c)
        let blocked = lead.memberIds.contains(where: { store.blockedUserIds.contains($0) })
        let preview = blocked ? L("safety.previewHidden") : (Naming.rowPreview(d, lead) ?? L("conv.noMessages"))
        let time = L10n.timeLabel(lead.lastHumanPreview?.createdAt ?? lead.lastMessageAt)
        let loud = level == .mention || level == .unread
        HStack(alignment: .center, spacing: 10) {
            ConvIcon(d: d, c: c, size: Self.iconSize)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(title).font(.callout.weight(loud ? .bold : .medium)).foregroundStyle(Theme.textPrimary)
                        .lineLimit(big ? 2 : 1).layoutPriority(1)
                    if let beside, !big {
                        Text(beside).font(.caption).foregroundStyle(Naming.isSide(c) ? Theme.sideText : Theme.textSecondary).lineLimit(1)
                            .accessibilityIdentifier(Naming.isSide(c) ? "dm.sideTag" : "row.company.\(c.id)")
                    }
                    Spacer(minLength: 4)
                    if c.pinnedAt != nil {
                        Image(systemName: "pin.fill").font(.caption2).foregroundStyle(Theme.textSecondary)
                            .accessibilityHidden(true).accessibilityIdentifier("row.pinned.\(c.id)")
                    }
                    Text(time).font(.caption.weight(loud ? .semibold : .regular)).foregroundStyle(loud ? Theme.textPrimary : Theme.textSecondary).lineLimit(1).fixedSize()
                }
                HStack(spacing: 6) {
                    HStack(spacing: 4) {
                        if chat.lead.id != c.id {
                            Image(systemName: "bubble.left.and.bubble.right.fill").font(.caption2).foregroundStyle(Theme.accentText).accessibilityHidden(true)
                        }
                        Text(preview).font(.footnote).foregroundStyle(loud ? Theme.textPrimary.opacity(0.78) : Theme.textSecondary).lineLimit(big ? 2 : 1)
                    }
                    Spacer(minLength: 4)
                    if let t = issuesToggle { issuesChip(t, c) }
                    else if showIssueChip && c.openIssues > 0 { plainIssues(c) }
                    if c.isMuted { Image(systemName: "bell.slash.fill").font(.caption2).foregroundStyle(Theme.textSecondary).accessibilityHidden(true) }
                    ChatCount(n: chat.count, level: level)
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel(spoken(c, title: title, beside: beside, preview: preview, time: time))
        .accessibilityActions {
            if let t = issuesToggle, let onToggleIssues {
                Button(t.expanded ? L("grp.hideIssues") : L("grp.showIssues"), action: onToggleIssues)
            }
        }
    }

    /// Lo que aclara de quién es: la empresa, de qué grupo salió un sidechat o «Solo {empresa}» en uno interno.
    private func beside(_ c: ConversationDTO) -> String? {
        if Naming.isSide(c) { return Naming.sideOrigin(d, c).map { L("row.sideOf", ["name": Naming.title(d, $0)]) } ?? L("dm.side") }
        if let company { return company }
        if showOnlyOrg, c.kind == .internal, let o = Naming.org(d, c.internalOrgId) { return L("grp.onlyOrg", ["org": o.name]) }
        return nil
    }

    private func spoken(_ c: ConversationDTO, title: String, beside: String?, preview: String, time: String) -> String {
        let parts: [String?] = [
            title, beside,
            c.pinnedAt != nil ? L("side.pinned") : nil,
            c.isMuted ? L("side.muted") : nil,
            chat.level == .mention ? L("mention.youMentioned") : nil,
            chat.count > 0 ? InboxCount.spokenMessages(chat.count) : nil,
            chat.lead.id != c.id ? L("row.inThread", ["name": Naming.title(d, chat.lead)]) : nil,
            preview, time, issueCountLabel(c),
        ]
        return parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
    }

    /// Asuntos para VoiceOver: los del chip (con vencidos) o el conteo del servidor.
    private func issueCountLabel(_ c: ConversationDTO) -> String? {
        let n = issuesToggle?.count ?? c.openIssues
        guard n > 0 else { return nil }
        var s = (n == 1 ? L("issue.chipOne") : L("issue.chipMany", ["n": n])).replacingOccurrences(of: "◆ ", with: "")
        if let o = issuesToggle?.overdue, o > 0 { s += ", " + (o == 1 ? L("grp.overdueOne") : L("grp.overdueMany", ["n": o])) }
        return s
    }

    private func plainIssues(_ c: ConversationDTO) -> some View {
        Button(action: onIssues) {
            Text("◆ \(c.openIssues)").font(.caption2.weight(.bold)).monospacedDigit().foregroundStyle(Theme.accentText)
                .padding(.horizontal, 7).padding(.vertical, 2)
                .background(Capsule().fill(Theme.orange.opacity(0.12)))
                .padding(.vertical, 6).padding(.horizontal, 2).contentShape(Rectangle()).padding(.vertical, -6)
        }
        .fixedSize()
        .buttonStyle(.borderless)
        .accessibilityLabel(issueCountLabel(c) ?? "")
        .accessibilityIdentifier("conv.issues.\(c.id)")
    }

    private func issuesChip(_ t: IssuesToggle, _ c: ConversationDTO) -> some View {
        Button { onToggleIssues?() } label: {
            // «◆ 18 · 2! ›»: el conteo, los vencidos en rojo y el chevron que gira al desplegar.
            HStack(spacing: 3) {
                Text("◆ \(t.count)").foregroundStyle(Theme.accentText).monospacedDigit()
                if t.overdue > 0 { Text("· \(t.overdue)!").foregroundStyle(.red).monospacedDigit() }
                Image(systemName: "chevron.right").scaledFont(8, weight: .heavy, relativeTo: .caption).foregroundStyle(Theme.accentText)
                    .rotationEffect(.degrees(t.expanded ? 90 : 0))
            }
            .font(.caption2.weight(.bold))
            .lineLimit(1)
            .padding(.horizontal, 7).padding(.vertical, 2)
            .background(Capsule().fill(Theme.orange.opacity(t.expanded ? 0.22 : 0.12)))
            // Área táctil más grande que la cápsula (sin agrandar la fila).
            .padding(.vertical, 6).padding(.horizontal, 2)
            .contentShape(Rectangle())
            .padding(.vertical, -6)
        }
        .fixedSize()
        .layoutPriority(1)
        .buttonStyle(.borderless)
        .accessibilityLabel(issueCountLabel(c) ?? "")
        .accessibilityHint(t.expanded ? L("grp.hideIssues") : L("grp.showIssues"))
        .accessibilityIdentifier("grp.issuesToggle.\(c.id)")
    }
}

extension View {
    /// Deslizar una fila, igual en todas partes: a la derecha fijar; a la izquierda «Leído» o «No leído».
    func rowSwipe(_ chat: InboxChat, store: AppStore) -> some View {
        let unread = chat.tree.canMarkRead
        return pinSwipe(pinned: chat.conv.pinnedAt != nil, id: chat.id) { store.togglePin(chat.conv) }
            .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                if unread || chat.conv.lastMessageSeq > chat.conv.historyFromSeq {
                    Button { store.toggleRead(chat) } label: {
                        Label(L(unread ? "swipe.read" : "swipe.unread"), systemImage: unread ? "checkmark.circle.fill" : "circle.fill")
                    }
                    .tint(Theme.sideText)
                    .accessibilityIdentifier("swipe.read.\(chat.id)")
                }
            }
    }
}

/// Cuando tocar la fila lleva a un hilo (lo nuevo está ahí), el menú deja entrar al grupo mismo, como «Abrir» en la web.
struct OpenItselfItem: View {
    @Environment(AppStore.self) private var store
    let chat: InboxChat
    var body: some View {
        if chat.lead.id != chat.conv.id {
            Button { store.push(.conversation(chat.conv.id)) } label: {
                Label(L(chat.conv.workspaceId != nil ? "share.openGroup" : "chat.openDirect"), systemImage: "arrow.up.forward")
            }
            .accessibilityIdentifier("menu.open")
            Divider()
        }
    }
}

/// «Marcar todo como leído» de una lista. Si hay menciones, primero ofrece dejar esas: son las que más cuesta perder.
struct MarkAllReadItems: View {
    @Environment(AppStore.self) private var store
    let place: InboxPlace
    var body: some View {
        let rows = store.pendingRows(place)
        let rest = rows.chats.filter { $0.sum.unreadMentions == 0 }
        if !rows.chats.isEmpty || !rows.wa.isEmpty {
            if rest.count < rows.chats.count, !rest.isEmpty || !rows.wa.isEmpty {
                Button { store.markRowsRead(rest, wa: rows.wa) } label: { Label(L("read.allButMentions"), systemImage: "at") }
                    .accessibilityIdentifier("read.allButMentions")
            }
            Button { store.markRowsRead(rows.chats, wa: rows.wa) } label: { Label(L("read.all"), systemImage: "checkmark.circle") }
                .accessibilityIdentifier("read.all")
            Divider()
        }
    }
}

/// El mismo, como botón de la barra: solo está cuando hay algo por leer.
struct MarkAllReadButton: View {
    let place: InboxPlace
    let count: Int
    var body: some View {
        if count > 0 {
            Menu { MarkAllReadItems(place: place) } label: { Image(systemName: "checkmark.circle") }
                .accessibilityLabel(L("read.all"))
                .accessibilityValue(InboxCount.spoken(count))
                .accessibilityIdentifier("read.menu")
        }
    }
}
