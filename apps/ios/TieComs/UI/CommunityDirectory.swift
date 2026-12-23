import SwiftUI

/// El directorio de una comunidad (CH125 · CommunityShow.tsx de la web): qué empresas hay y qué ofrece cada una, y su gente.
/// Buscar «impresión» encuentra a quien imprime, no solo a quien se llama así. Con una sola empresa van directo las personas.
struct CommunityDirectory: View {
    @Environment(\.dismiss) private var dismiss
    let communityId: String
    var body: some View {
        NavigationStack {
            DirectoryList(communityId: communityId)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("common.close")) { dismiss() }.accessibilityIdentifier("directory.close") } }
        }
        .sheetToasts()
        .companySheets()
        .infoCard("directory:" + communityId)
        .accessibilityIdentifier("directory")
    }
}

private struct DirectoryList: View {
    @Environment(AppStore.self) private var store
    @Environment(CompanyDesk.self) private var companies: CompanyDesk?
    @Environment(\.dynamicTypeSize) private var typeSize
    let communityId: String
    enum Part { case firms, people }
    @State private var part = Part.firms
    @State private var q = ""
    @State private var load = InfoLoad.wait
    /// Un servidor que todavía no tiene el directorio: quedan las personas.
    @State private var old = false
    @State private var card: IdBox?

    private var asked: String { q.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        if let d = store.data, let ws = d.workspaces.first(where: { $0.id == communityId && $0.isCommunity }) {
            let count = CommunityDTO.companies(d, ws.memberIds).count, both = count > 1 && !old, firms = both && part == .firms
            List {
                if firms { firmRows(d) } else { peopleRows(d, ws) }
            }
            .listStyle(.insetGrouped)
            .contentMargins(.top, 8, for: .scrollContent)
            .environment(\.defaultMinListRowHeight, 1)
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.immediately)
            .background(Theme.background.ignoresSafeArea())
            .safeAreaInset(edge: .top, spacing: 0) {
                VStack(spacing: 10) {
                    if both {
                        Picker(L("sw.directory"), selection: $part) {
                            Text(verbatim: "\(L("sw.firms")) \(count)").tag(Part.firms)
                            Text(verbatim: "\(L("sw.people")) \(ws.memberIds.count)").tag(Part.people)
                        }
                        .pickerStyle(.segmented).accessibilityIdentifier("directory.part")
                    }
                    InlineSearchField(text: $q, prompt: L(firms ? "sw.findFirm" : "cm.find"), identifier: "directory.search")
                }
                .padding(.horizontal, 16).padding(.bottom, 8).background(Theme.background)
            }
            .navigationTitle(L(both ? "sw.directory" : "cm.people"))
            .navigationBarTitleDisplayMode(.inline)
            .task(id: ws.memberIds.count) { if count > 1 { await reload() } }
            .sheet(item: $card) { PersonCardSheet(personId: $0.id).presentationDetents([.medium, .large]) }
        } else {
            ContentUnavailableView(L("cm.notFound"), systemImage: "person.3")
        }
    }

    private func reload() async {
        do { try await store.loadDirectory(communityId); load = .ok } catch {
            guard !Task.isCancelled else { return }
            old = (error as? ApiRequestError)?.status == 404
            load = .failed
        }
    }

    // MARK: Empresas

    @ViewBuilder private func firmRows(_ d: BootstrapDTO) -> some View {
        if let all = store.directories[communityId] {
            let list = Firm.find(all, asked)
            if list.isEmpty {
                nothing(L("sw.noFirm", ["q": asked]), L("sw.noFirmHow"))
            } else {
                Section { ForEach(list) { firm($0, d) } }
            }
        } else {
            InfoNothing(load: load == .ok ? .wait : load, text: "") { load = .wait; Task { await reload() } }
        }
    }

    private func firm(_ f: Firm, _ d: BootstrapDTO) -> some View {
        let p = f.company.profile, org = d.organization(id: p.id) ?? f.company.org, big = typeSize.isAccessibilitySize
        let meta = [p.industry, p.city, L10n.count(f.company.people, "cm.person", "cm.persons")].compactMap { $0 }.joined(separator: " · ")
        let offers = f.hits.isEmpty ? p.offers : f.hits, names = offers.map(\.name).joined(separator: ", ")
        return Button { companies?.open(p.id, store) } label: {
            HStack(alignment: .top, spacing: 12) {
                OrgMark(org: org, size: 46).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 5) {
                        Text(p.name).font(.callout.weight(.semibold)).foregroundStyle(Theme.textPrimary).lineLimit(big ? 3 : 1)
                        if org.verification != "none" { Image(systemName: "checkmark.seal.fill").font(.footnote).foregroundStyle(Theme.accentText) }
                    }
                    if let line = p.tagline { Text(line).font(.subheadline).foregroundStyle(Theme.textPrimary).lineLimit(big ? 4 : 2) }
                    Text(meta).font(.footnote).foregroundStyle(Theme.textSecondary).lineLimit(big ? 4 : 1)
                    if !offers.isEmpty {
                        FlowLayout(spacing: 6) {
                            ForEach(Array(offers.prefix(3).enumerated()), id: \.offset) { _, o in chip("\(o.icon) \(o.name)", hit: !f.hits.isEmpty) }
                            if offers.count > 3 { chip("+\(offers.count - 3)", hit: false) }
                        }
                        .padding(.top, 5)
                    }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 2)
                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary.opacity(0.6)).padding(.top, 5)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(RowPressStyle())
        .listRowInsets(EdgeInsets(top: 12, leading: 16, bottom: 12, trailing: 14))
        .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] + 58 }
        .accessibilityElement(children: .ignore).accessibilityAddTraits(.isButton)
        .accessibilityLabel([p.name, org.verification != "none" ? L("co.verified") : nil, p.tagline, meta, offers.isEmpty ? nil : L("sw.firmOffers") + ": " + names].compactMap { $0 }.joined(separator: ", "))
        .accessibilityIdentifier("directory.firm.\(p.id)")
    }
    private func chip(_ text: String, hit: Bool) -> some View {
        Text(text).font(.caption.weight(.medium)).lineLimit(1).foregroundStyle(hit ? Theme.accentText : Theme.textPrimary)
            .padding(.horizontal, 9).padding(.vertical, 4).background(Capsule().fill(hit ? Theme.accentText.opacity(0.12) : Theme.textPrimary.opacity(0.07)))
    }

    // MARK: Personas

    /// Yo primero, quienes la administran y luego por su nombre.
    private func people(_ d: BootstrapDTO, _ ws: WorkspaceDTO, _ admins: Set<String>) -> [PersonDTO] {
        let words = asked.plain.split(whereSeparator: \.isWhitespace)
        func rank(_ p: PersonDTO) -> Int { p.id == d.me.id ? 0 : admins.contains(p.id) ? 1 : 2 }
        return ws.memberIds.compactMap { d.person(id: $0) }.filter { p in
            guard !words.isEmpty else { return true }
            let s = [p.name, p.title, p.area, Naming.org(d, p.orgId)?.name].compactMap { $0 }.joined(separator: " ").plain
            return words.allSatisfy { s.contains($0) }
        }
        .sorted { a, b in rank(a) == rank(b) ? a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending : rank(a) < rank(b) }
    }

    @ViewBuilder private func peopleRows(_ d: BootstrapDTO, _ ws: WorkspaceDTO) -> some View {
        let admins = Set(store.communities[communityId]?.adminIds ?? []), list = people(d, ws, admins)
        if list.isEmpty { nothing(L("cm.nobody"), nil) } else {
            Section {
                ForEach(list) { p in
                    Button { card = IdBox(id: p.id) } label: { person(p, d, admin: admins.contains(p.id)) }
                        .buttonStyle(RowPressStyle()).accessibilityHint(L("info.person")).accessibilityIdentifier("directory.person.\(p.id)")
                        .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 14))
                        .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] + 52 }
                }
            }
        }
    }

    private func person(_ p: PersonDTO, _ d: BootstrapDTO, admin: Bool) -> some View {
        let org = Naming.org(d, p.orgId), big = typeSize.isAccessibilitySize
        let from = org.map { Companies.short($0.name) } ?? (p.guest ? L("common.guest") : p.kind == "human" ? L(p.id == d.me.id ? "common.myOwnName" : "common.ownName") : "")
        return HStack(spacing: 12) {
            Avatar(person: p, org: org, size: 40, badge: org != nil)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(p.id == d.me.id ? "\(p.name) \(L("common.you"))" : p.name).foregroundStyle(Theme.textPrimary).lineLimit(big ? 3 : 1)
                    if admin { BoxTag(text: L("cm.admin")) }
                }
                let line = [Naming.roleLine(p), from].filter { !$0.isEmpty }.joined(separator: " · ")
                if !line.isEmpty { Text(line).font(.subheadline).foregroundStyle(Theme.textSecondary).lineLimit(big ? 4 : 1) }
            }
            Spacer(minLength: 0)
        }
        .frame(minHeight: 44).contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private func nothing(_ title: String, _ how: String?) -> some View {
        VStack(spacing: 5) {
            Text(title).font(.callout.weight(.semibold)).foregroundStyle(Theme.textPrimary)
            if let how { Text(how).font(.subheadline).foregroundStyle(Theme.textSecondary) }
        }
        .multilineTextAlignment(.center).frame(maxWidth: .infinity).padding(.vertical, 26)
        .listRowBackground(Color.clear)
        .accessibilityElement(children: .combine).accessibilityIdentifier("directory.none")
    }
}
