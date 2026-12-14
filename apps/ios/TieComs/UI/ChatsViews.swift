import SwiftUI

// Chats entre personas (directos y grupales de varias empresas), reenvío a varios chats y
// vista previa de enlaces. Mismas reglas que apps/web/src/screens/Chats.tsx.

// MARK: - Enlaces en el texto

enum Linkify {
    /// Además de http(s), reconoce enlaces antiguos copiados por Chaggu de escritorio.
    private static let pattern = try! NSRegularExpression(pattern: #"\b(?:https?://|tauri://localhost/)[^\s<>"'`]+"#, options: [.caseInsensitive])
    /// La puntuación final no es parte del enlace.
    private static let trailing = CharacterSet(charactersIn: ".,;:!?¿¡)]}»”’")

    /// Rangos y URL de los enlaces del texto (sin la puntuación final).
    static func links(in text: String) -> [(range: Range<String.Index>, url: URL)] {
        let ns = text as NSString
        return pattern.matches(in: text, range: NSRange(location: 0, length: ns.length)).compactMap { m in
            guard var r = Range(m.range, in: text) else { return nil }
            while r.upperBound > r.lowerBound, let last = text[r].unicodeScalars.last, trailing.contains(last) {
                r = r.lowerBound..<text.index(before: r.upperBound)
            }
            guard r.upperBound > r.lowerBound, let u = URL(string: String(text[r])).flatMap(DeepLink.repairDesktopLink) else { return nil }
            return (r, u)
        }
    }

    /// El texto de una URL (incluidos sus parámetros) nunca produce un contacto separado.
    static func messageLinks(in text: String, mentions: [Mention] = []) -> [(range: Range<String.Index>, url: URL)] {
        let literals = MessageFormat.literalRanges(text)
        let urls = links(in: text).filter { r, _ in
            !literals.contains { NSIntersectionRange($0, NSRange(r, in: text)).length > 0 }
        }
        var blocked = literals + urls.map { NSRange($0.range, in: text) }
        if !mentions.isEmpty {
            blocked += MentionText.valid(mentions, in: text).map { NSRange(location: $0.start, length: $0.length) }
        }
        let contacts = MessageContact.matches(in: text, excluding: blocked)
        guard !contacts.isEmpty else { return urls }
        return (urls + contacts.map { (range: $0.0, url: $0.1.primary) }).sorted { $0.range.lowerBound < $1.range.lowerBound }
    }

    private final class Box: NSObject { let v: AttributedString; init(_ v: AttributedString) { self.v = v } }
    private static let cache: NSCache<NSString, Box> = { let c = NSCache<NSString, Box>(); c.countLimit = 400; return c }()

    /// `attributed(_:)` con caché (1.7.1): el regex de enlaces no se repite en cada pintada de la fila.
    static func cachedAttributed(_ text: String) -> AttributedString {
        let k = text as NSString
        if let hit = cache.object(forKey: k) { return hit.v }
        let v = attributed(text)
        cache.setObject(Box(v), forKey: k)
        return v
    }

    /// Texto con enlaces tocables (abren el navegador del sistema) y subrayados.
    static func attributed(_ text: String) -> AttributedString {
        var out = AttributedString(text)
        for (r, u) in messageLinks(in: text) {
            guard let lo = AttributedString.Index(r.lowerBound, within: out), let hi = AttributedString.Index(r.upperBound, within: out) else { continue }
            out[lo..<hi].link = u
            out[lo..<hi].underlineStyle = .single
        }
        return out
    }
}

/// Acciones explícitas. No se llama, envía ni exporta nada al mostrar el mensaje.
struct MessageContactSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let contact: MessageContact
    @State private var unavailable = false

    private var isPhone: Bool {
        if case .phone = contact { return true }
        return false
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Button { launch(contact.primary) } label: {
                        Label(L(isPhone ? "contact.call" : "contact.compose"), systemImage: isPhone ? "phone" : "envelope")
                    }
                    if let url = contact.whatsApp {
                        Button { launch(url) } label: { Label(L("wa.openInWa"), systemImage: "message.fill") }
                    }
                    if let url = contact.sms {
                        Button { launch(url) } label: { Label(L("contact.sms"), systemImage: "message") }
                    }
                    Button {
                        MessageCopy.write(contact.value, store: store)
                        dismiss()
                    } label: {
                        Label(L(isPhone ? "contact.copyNumber" : "contact.copyEmail"), systemImage: "doc.on.doc")
                    }
                    ShareLink(item: contact, preview: SharePreview(contact.value)) {
                        Label(L("contact.vcard"), systemImage: "person.crop.rectangle")
                    }
                } header: {
                    Text(verbatim: contact.value)
                        .font(.headline).textCase(nil).foregroundStyle(Theme.textPrimary)
                        .textSelection(.enabled)
                }
            }
            .navigationTitle(L(isPhone ? "person.phone" : "contact.email"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L("common.close")) { dismiss() } }
            }
            .alert(L("contact.unavailable"), isPresented: $unavailable) {}
        }
        .presentationDetents([.height(isPhone ? 410 : 330), .large])
        .presentationDragIndicator(.visible)
    }

    private func launch(_ url: URL) {
        UIApplication.shared.open(url) { ok in
            if ok { dismiss() } else { unavailable = true }
        }
    }
}

// MARK: - Vista previa de enlace

/// Tarjeta bajo el texto: miniatura, sitio, título (2 líneas) y descripción (2 líneas). Abre la URL en el navegador.
struct LinkPreviewCard: View {
    @Environment(\.openURL) private var openURL
    let preview: LinkPreviewDTO
    var mine = false

    var body: some View {
        Button {
            if let u = URL(string: preview.url) { openURL(u) }
        } label: {
            HStack(alignment: .top, spacing: 10) {
                if let img = MediaURL.absolute(preview.imageUrl) {
                    RemoteImage(url: img) { $0.resizable().scaledToFill() }
                        .frame(width: 64, height: 64)
                        .background(Theme.bubbleOther)
                        .clipShape(RoundedRectangle(cornerRadius: 8))
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(preview.host).font(.caption2.weight(.semibold)).foregroundStyle(Theme.accentText).lineLimit(1)
                    if let t = preview.title, !t.isEmpty {
                        Text(t).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary).lineLimit(2).multilineTextAlignment(.leading)
                    }
                    if let desc = preview.description, !desc.isEmpty {
                        Text(desc).font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(2).multilineTextAlignment(.leading)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(8)
            .frame(maxWidth: 300, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 12).fill(Theme.surface))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(mine ? Color.white.opacity(0.4) : Theme.textSecondary.opacity(0.2)))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityLabel([preview.host, preview.title, preview.description].compactMap { $0 }.joined(separator: ". "))
        .accessibilityAddTraits(.isLink)
        .accessibilityIdentifier("msg.linkPreview")
    }
}

// MARK: - Selector de personas

/// Personas agrupadas por empresa con buscador y chips de seleccionados.
struct PeoplePicker: View {
    let d: BootstrapDTO
    @Binding var picked: [String]
    var exclude: Set<String> = []
    @Binding var query: String

    var body: some View {
        let groups = Naming.peopleByOrg(d, query: query, exclude: exclude)
        if !picked.isEmpty {
            Section {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(picked, id: \.self) { id in
                            let p = Naming.person(d, id)
                            Button { toggle(id) } label: {
                                HStack(spacing: 4) {
                                    Avatar(person: p, org: Naming.org(d, p?.orgId), size: 22)
                                    Text(p?.name.split(separator: " ").first.map(String.init) ?? "?").font(.subheadline)
                                    Image(systemName: "xmark").font(.caption2.weight(.bold))
                                }
                                .padding(.leading, 3).padding(.trailing, 9).padding(.vertical, 3)
                                .background(Capsule().fill(Theme.orange.opacity(0.14)))
                                .foregroundStyle(Theme.textPrimary)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(L("common.remove")) \(p?.name ?? "")")
                            .accessibilityIdentifier("picker.chip.\(id)")
                        }
                    }
                    .padding(.vertical, 2)
                }
            }
        }
        if groups.isEmpty {
            Section { Text(L("chat.nobody")).foregroundStyle(Theme.textSecondary) }
        }
        ForEach(groups) { g in
            Section {
                ForEach(g.people) { p in
                    let on = picked.contains(p.id)
                    Button { toggle(p.id) } label: {
                        HStack(spacing: 12) {
                            Avatar(person: p, org: g.org, size: 38, badge: g.org != nil)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(p.name).font(.body).foregroundStyle(Theme.textPrimary).lineLimit(1)
                                let line = Naming.roleLine(p)
                                Text(line.isEmpty ? (p.guest ? L("common.guest") : g.org?.name ?? "") : line)
                                    .font(.subheadline).foregroundStyle(Theme.textSecondary).lineLimit(1)
                            }
                            Spacer()
                            Image(systemName: on ? "checkmark.circle.fill" : "circle")
                                .font(.title3)
                                .foregroundStyle(on ? Theme.accentText : Theme.textSecondary.opacity(0.5))
                        }
                    }
                    .accessibilityAddTraits(on ? .isSelected : [])
                    .accessibilityIdentifier("picker.person.\(p.id)")
                }
            } header: {
                HStack(spacing: 6) {
                    if let org = g.org { OrgMark(org: org, size: 18) }
                    Text(g.org?.name ?? L("common.guests"))
                    if g.isMine {
                        Text(L("chat.myTeam")).font(.caption2.weight(.semibold))
                            .padding(.horizontal, 6).padding(.vertical, 1)
                            .background(Capsule().fill(Theme.orange.opacity(0.15)))
                            .foregroundStyle(Theme.accentText)
                    }
                }
                .textCase(nil)
            }
        }
    }

    private func toggle(_ id: String) {
        if let i = picked.firstIndex(of: id) { picked.remove(at: i) } else { picked.append(id) }
    }
}

// MARK: - Mensaje nuevo

/// Reglas puras de «Mensaje nuevo» (las usan la hoja y las pruebas).
enum ComposeRules {
    enum Action: Equatable { case none, openDirect(String), createChat([String]) }
    /// Marca o desmarca (el orden de los chips es el de selección).
    static func toggle(_ picked: [String], _ id: String) -> [String] {
        picked.contains(id) ? picked.filter { $0 != id } : picked + [id]
    }
    /// Borrar con el campo vacío quita el último chip.
    static func backspace(_ picked: [String], query: String) -> [String] {
        query.isEmpty && !picked.isEmpty ? Array(picked.dropLast()) : picked
    }
    /// El botón de abajo: con 1, su directo; con 2 o más, un chat grupal. Marcarme a mí (`me`) con otras personas no
    /// suma a nadie (ya estoy); solo a mí es «Tú», notas para ti (create de NewChatDialog en la web).
    static func action(_ picked: [String], me: String? = nil) -> Action {
        let others = picked.filter { $0 != me }
        if picked.isEmpty { return .none }
        switch others.count {
        case 0: return .openDirect(me ?? picked[0])
        case 1: return .openDirect(others[0])
        default: return .createChat(others)
        }
    }
}

/// «Mensaje nuevo» (✏️), como WhatsApp o Slack (web: Chats.tsx › NewChatDialog, bf9c180): tocar a una persona la marca
/// (una o varias, de cualquier empresa) y queda como chip en «Para:»; abajo «Abrir chat con X» con una o «Crear chat de N»
/// con varias (nombre opcional). El 💬 de la fila (o mantenerla presionada) abre el directo al instante. Al buscar también
/// salen los grupos, que se abren al tocarlos.
struct NewChatSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var picked: [String] = []
    @State private var name = ""
    @State private var busy = false
    @State private var error: String?
    @State private var spaceGroup = false
    @FocusState private var nameFocused: Bool

    var body: some View {
        NavigationStack {
            Group {
                if let d = store.data { list(d) } else { ProgressView() }
            }
            .safeAreaInset(edge: .top, spacing: 0) {
                if let d = store.data { toField(d) }
            }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let d = store.data { footer(d) }
            }
            .background(Color(uiColor: .systemGroupedBackground))
            .navigationTitle(L("dm.new"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L("common.cancel")) { dismiss() } }
            }
            .overlay { if busy { ProgressView().controlSize(.large) } }
            .disabled(busy)
            .sheet(isPresented: $spaceGroup) { NewGroupSheet(preset: .none) }
        }
    }

    // MARK: «Para:» con chips

    private func toField(_ d: BootstrapDTO) -> some View {
        HStack(alignment: .center, spacing: 6) {
            Text(L("compose.to")).font(.subheadline).foregroundStyle(Theme.textSecondary)
            ScrollViewReader { proxy in
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(picked, id: \.self) { id in chip(d, id) }
                        BackspaceField(text: $query, placeholder: picked.isEmpty ? L("compose.search") : L("compose.addMore"),
                                       identifier: "compose.search") { picked = ComposeRules.backspace(picked, query: query) }
                            .frame(minWidth: 140, maxWidth: .infinity)
                            .frame(height: 30)
                            .id("field")
                    }
                    .padding(.vertical, 2)
                }
                .onChange(of: picked) { _, _ in withAnimation { proxy.scrollTo("field", anchor: .trailing) } }
            }
            if !query.isEmpty {
                Button { query = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(Theme.textSecondary) }
                    .buttonStyle(.plain).accessibilityLabel(L("common.clear"))
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: 14).fill(Color(uiColor: .tertiarySystemFill)))
        .padding(.horizontal, 16).padding(.top, 6).padding(.bottom, 8)
        .background(Color(uiColor: .systemGroupedBackground))
    }

    private func chip(_ d: BootstrapDTO, _ id: String) -> some View {
        let p = Naming.person(d, id)
        return Button { toggle(id) } label: {
            HStack(spacing: 4) {
                Avatar(person: p, org: Naming.org(d, p?.orgId), size: 22)
                Text(p?.name.split(separator: " ").first.map(String.init) ?? "?").font(.subheadline)
                Image(systemName: "xmark").font(.caption2.weight(.bold))
            }
            .padding(.leading, 3).padding(.trailing, 9).padding(.vertical, 3)
            .background(Capsule().fill(Theme.orange.opacity(0.14)))
            .foregroundStyle(Theme.textPrimary)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(L("common.remove")) \(p?.name ?? "")")
        .accessibilityIdentifier("picker.chip.\(id)")
    }

    // MARK: Lista

    @ViewBuilder private func list(_ d: BootstrapDTO) -> some View {
        let searching = !query.trimmingCharacters(in: .whitespaces).isEmpty
        // Yo voy primero en mi equipo («Tú», notas para ti), y salgo al buscar mi nombre o «tú», «yo», «notas».
        let orgs = Naming.peopleByOrg(d, query: query, includeMe: true)
        let groups = picked.isEmpty ? QuickSearch.groups(d, query: query) : []
        List {
            if picked.isEmpty && !searching {
                Section {
                    Text(L("compose.tip")).font(.footnote).foregroundStyle(Theme.textSecondary)
                        .accessibilityIdentifier("compose.tip")
                }
            }
            if !searching {
                let recents = QuickSearch.recentPeopleIds(d).prefix(8).compactMap { Naming.person(d, $0) }
                if !recents.isEmpty {
                    Section {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(alignment: .top, spacing: 14) {
                                ForEach(recents) { p in recent(d, p) }
                            }
                            .padding(.vertical, 4)
                        }
                    } header: { Text(L("compose.recent")) }
                }
            }
            if !groups.isEmpty {
                Section(L("search.groups")) {
                    ForEach(groups.prefix(6)) { c in
                        Button { dismiss(); store.navigate(to: .conversation(c.id)) } label: {
                            HStack(spacing: 12) {
                                ConvIcon(d: d, c: c, size: 38)
                                Text(NewIssueSheet.label(d, c)).foregroundStyle(Theme.textPrimary).lineLimit(1)
                                Spacer()
                            }
                        }
                        .accessibilityIdentifier("compose.group.\(c.id)")
                    }
                }
            }
            if orgs.isEmpty && groups.isEmpty {
                Section { Text(L("chat.nobody")).foregroundStyle(Theme.textSecondary) }
            }
            ForEach(orgs) { g in
                Section {
                    ForEach(g.people) { p in personRow(d, p) }
                } header: {
                    HStack(spacing: 6) {
                        if let org = g.org { OrgMark(org: org, size: 18) }
                        Text(g.org?.name ?? L("common.guests"))
                        if g.isMine {
                            Text(L("chat.myTeam")).font(.caption2.weight(.semibold))
                                .padding(.horizontal, 6).padding(.vertical, 1)
                                .background(Capsule().fill(Theme.orange.opacity(0.15)))
                                .foregroundStyle(Theme.accentText)
                        }
                    }
                    .textCase(nil)
                }
            }
            if let error { Section { Text(error).foregroundStyle(.red).font(.footnote) } }
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.immediately)
    }

    private func recent(_ d: BootstrapDTO, _ p: PersonDTO) -> some View {
        let on = picked.contains(p.id)
        return Button { toggle(p.id) } label: {
            VStack(spacing: 4) {
                Avatar(person: p, org: Naming.org(d, p.orgId), size: 52)
                    .overlay(alignment: .bottomTrailing) {
                        if on {
                            Image(systemName: "checkmark.circle.fill").font(.system(size: 18)).foregroundStyle(Theme.accentText)
                                .background(Circle().fill(Theme.surface))
                        }
                    }
                Text(p.name.split(separator: " ").first.map(String.init) ?? p.name)
                    .font(.caption).foregroundStyle(Theme.textPrimary).lineLimit(1)
            }
            .frame(width: 60)
        }
        .buttonStyle(.plain)
        .contextMenu { Button { open(p) } label: { Label(L("search.opensChat"), systemImage: "bubble.left") } }
        .accessibilityLabel(p.name)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("compose.recent.\(p.id)")
    }

    private func personRow(_ d: BootstrapDTO, _ p: PersonDTO) -> some View {
        let on = picked.contains(p.id)
        return HStack(spacing: 10) {
            Button { toggle(p.id) } label: {
                HStack(spacing: 12) {
                    Image(systemName: on ? "checkmark.circle.fill" : "circle")
                        .font(.title3)
                        .foregroundStyle(on ? Theme.accentText : Theme.textSecondary.opacity(0.5))
                    PersonPickRow(d: d, p: p, selected: nil, trailing: false)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(on ? [.isSelected, .isButton] : .isButton)
            .accessibilityIdentifier("picker.person.\(p.id)")
            // Atajo de un toque: el directo al instante.
            Button { open(p) } label: {
                Text("💬").font(.title3).frame(width: 40, height: 40).contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("\(L("search.opensChat")): \(p.name)")
            .accessibilityIdentifier("compose.direct.\(p.id)")
        }
        .contextMenu { Button { open(p) } label: { Label(L("search.opensChat"), systemImage: "bubble.left") } }
    }

    // MARK: Botón de abajo

    @ViewBuilder private func footer(_ d: BootstrapDTO) -> some View {
        VStack(spacing: 10) {
            switch ComposeRules.action(picked, me: d.me.id) {
            case .none:
                HStack(spacing: 10) {
                    Button(L("common.cancel")) { dismiss() }
                        .buttonStyle(.bordered).controlSize(.large)
                    Button { spaceGroup = true } label: { Label(L("chat.mode.space"), systemImage: "square.grid.2x2") .frame(maxWidth: .infinity) }
                        .buttonStyle(.bordered).controlSize(.large)
                        .accessibilityIdentifier("compose.space")
                }
            case .openDirect(let id):
                let first = id == d.me.id ? L("self.title") : Naming.person(d, id)?.name.split(separator: " ").first.map(String.init) ?? ""
                Button(action: create) { Text(L("compose.openWith", ["name": first])).frame(maxWidth: .infinity) }
                    .buttonStyle(PrimaryButtonStyle())
                    .accessibilityIdentifier("newChat.create")
            case .createChat(let ids):
                let orgs = Array(Set([d.me.primaryOrgId] + ids.map { Naming.person(d, $0)?.orgId })).compactMap { $0 }
                HStack(spacing: 6) {
                    ForEach(orgs, id: \.self) { o in if let org = Naming.org(d, o) { OrgMark(org: org, size: 18) } }
                    Text(orgs.count > 1 ? L("chat.crossCompany", ["n": orgs.count]) : L("chat.sameCompany"))
                        .font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(2)
                    Spacer(minLength: 0)
                }
                TextField(L("chat.groupNamePh"), text: $name)
                    .focused($nameFocused)
                    .padding(.horizontal, 12).padding(.vertical, 10)
                    .background(RoundedRectangle(cornerRadius: 12).fill(Color(uiColor: .tertiarySystemFill)))
                    .onChange(of: name) { _, v in if v.count > 120 { name = String(v.prefix(120)) } }
                    .accessibilityIdentifier("newChat.name")
                Button(action: create) { Text(L("chat.createGroup", ["n": ids.count + 1])).frame(maxWidth: .infinity) }
                    .buttonStyle(PrimaryButtonStyle())
                    .accessibilityIdentifier("newChat.create")
            }
        }
        .padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 8)
        .background(.bar)
    }

    // MARK: Acciones

    /// Marca o desmarca; al buscar, limpia el texto para seguir eligiendo (como el «Para:» de Slack).
    private func toggle(_ id: String) {
        picked = ComposeRules.toggle(picked, id)
        if !query.isEmpty { query = "" }
        Haptics.tap()
    }

    /// Un toque en 💬 (o mantener presionada la fila): el directo con esa persona (el que ya existe o uno nuevo).
    private func open(_ p: PersonDTO) {
        busy = true; error = nil
        Task {
            do { try await store.openDirect(with: p.id); dismiss() } catch { self.error = L10n.errorText(error) }
            busy = false
        }
    }

    private func create() {
        let action = ComposeRules.action(picked, me: store.data?.me.id)
        busy = true; error = nil
        Task {
            do {
                switch action {
                case .none: break
                case .openDirect(let id): try await store.openDirect(with: id)
                case .createChat(let ids):
                    let r = try await store.createChat(userIds: ids, name: name)
                    store.navigate(to: .conversation(r.id))
                }
                dismiss()
            } catch { self.error = L10n.errorText(error) }
            busy = false
        }
    }
}

/// Campo de texto que avisa del borrado con el campo vacío (para quitar el último chip).
struct BackspaceField: UIViewRepresentable {
    @Binding var text: String
    var placeholder: String
    var identifier: String
    var onEmptyBackspace: () -> Void

    final class Field: UITextField {
        var onEmptyBackspace: (() -> Void)?
        override func deleteBackward() {
            if (text ?? "").isEmpty { onEmptyBackspace?() }
            super.deleteBackward()
        }
    }
    final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: BackspaceField
        init(_ p: BackspaceField) { parent = p }
        @objc func changed(_ f: UITextField) { parent.text = f.text ?? "" }
        func textFieldShouldReturn(_ f: UITextField) -> Bool { f.resignFirstResponder(); return true }
    }
    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeUIView(context: Context) -> Field {
        let f = Field()
        f.delegate = context.coordinator
        f.addTarget(context.coordinator, action: #selector(Coordinator.changed(_:)), for: .editingChanged)
        f.autocapitalizationType = .none
        f.autocorrectionType = .no
        f.returnKeyType = .search
        f.font = .preferredFont(forTextStyle: .body)
        f.adjustsFontForContentSizeCategory = true
        f.setContentHuggingPriority(.defaultLow, for: .horizontal)
        f.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return f
    }
    func updateUIView(_ f: Field, context: Context) {
        context.coordinator.parent = self
        if f.text != text { f.text = text }
        f.placeholder = placeholder
        f.accessibilityIdentifier = identifier
        f.onEmptyBackspace = onEmptyBackspace
    }
}

// MARK: - Reenviar a otros chats

/// Reenvío a hasta 10 chats (directos, grupos y chats grupales) con comentario opcional.
struct ForwardSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let source: MessageDTO
    @State private var query = ""
    @State private var picked: [String] = []
    @State private var comment = ""

    var body: some View {
        NavigationStack {
            if let d = store.data {
                let author = Naming.person(d, source.authorId)?.name
                let q = query.trimmingCharacters(in: .whitespaces)
                let list = d.conversations
                    .filter { $0.canPost && $0.id != source.conversationId && (q.isEmpty || Naming.title(d, $0).localizedCaseInsensitiveContains(q)) }
                    .sorted { ($0.lastMessageAt ?? "") > ($1.lastMessageAt ?? "") }
                Form {
                    Section {
                        VStack(alignment: .leading, spacing: 4) {
                            Text("“\(excerpt(source.body, 240))”").italic()
                            if let author { Text("— \(author)").font(.caption).foregroundStyle(Theme.textSecondary) }
                        }
                    }
                    Section {
                        TextField(L("fwd.comment"), text: $comment, axis: .vertical).lineLimit(1...4)
                            .accessibilityIdentifier("fwd.comment")
                    }
                    Section {
                        ForEach(list) { c in
                            let on = picked.contains(c.id)
                            Button { toggle(c.id) } label: { ChatOption(d: d, c: c, on: on) }
                                .disabled(!on && picked.count >= AppStore.maxForwardTargets)
                                .accessibilityAddTraits(on ? .isSelected : [])
                                .accessibilityIdentifier("fwd.target.\(c.id)")
                        }
                    } header: {
                        Text(picked.count >= AppStore.maxForwardTargets ? L("fwd.limit", ["n": AppStore.maxForwardTargets]) : L("fwd.pick"))
                    }
                }
                .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: L("fwd.search"))
                .navigationTitle(L("fwd.title"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button(L("common.cancel")) { dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(picked.count > 1 ? L("fwd.sendMany", ["n": picked.count]) : L("fwd.send")) {
                            let n = store.forward(source, to: picked, comment: comment)
                            store.show(n == 1 ? L("toast.sent") : L("fwd.sentMany", ["n": n]))
                            dismiss()
                        }
                        .disabled(picked.isEmpty)
                        .accessibilityIdentifier("fwd.send")
                    }
                }
            }
        }
    }

    private func toggle(_ id: String) {
        if let i = picked.firstIndex(of: id) { picked.remove(at: i) }
        else if picked.count < AppStore.maxForwardTargets { picked.append(id) }
    }
}

/// Fila de un chat destino: avatar (directo), caritas (grupal) o # / candado (espacio), con logos de las empresas.
struct ChatOption: View {
    var d: BootstrapDTO
    var c: ConversationDTO
    var on: Bool

    var body: some View {
        let other = c.kind == .direct ? Naming.otherInDirect(d, c) : nil
        let ws = d.workspaces.first { $0.id == c.workspaceId }
        let sub: String = {
            if let other { return [other.title, Naming.org(d, other.orgId)?.name].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ") }
            return ws?.name ?? L("chat.groupChat")
        }()
        HStack(spacing: 12) {
            Group {
                if let other {
                    Avatar(person: other, org: Naming.org(d, other.orgId), size: 36, badge: true)
                } else if c.kind == .multi {
                    StackedAvatars(d: d, c: c, box: 36)
                } else {
                    Image(systemName: c.kind == .internal ? "lock.fill" : "number")
                        .font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.accentText)
                        .frame(width: 36, height: 36)
                        .background(RoundedRectangle(cornerRadius: 10).fill(Theme.orange.opacity(0.14)))
                }
            }
            .frame(width: 36, height: 36)
            VStack(alignment: .leading, spacing: 2) {
                Text(Naming.title(d, c)).foregroundStyle(Theme.textPrimary).lineLimit(1)
                if !sub.isEmpty { Text(sub).font(.caption).foregroundStyle(Theme.textSecondary).lineLimit(1) }
            }
            Spacer(minLength: 4)
            if other == nil {
                HStack(spacing: 2) { ForEach(Naming.companies(d, c).prefix(4)) { OrgMark(org: $0, size: 16) } }
            }
            Image(systemName: on ? "checkmark.circle.fill" : "circle")
                .font(.title3)
                .foregroundStyle(on ? Theme.accentText : Theme.textSecondary.opacity(0.5))
        }
        .accessibilityElement(children: .combine)
    }
}
