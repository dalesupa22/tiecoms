import Foundation

// Con quién es cada chat (CH125): las mismas reglas de la web (apps/web/src/companies.ts, places.ts y group-tree.ts) y de
// docs/GRUPOS.md.
//
// Sale de quiénes están adentro, no de en qué espacio se creó: si a un grupo con Los Andes entra alguien de Rosario, es un
// grupo con las dos. Mi empresa no se cuenta (se da por hecha) ni los agentes. Si de la otra empresa aún no entra nadie,
// vale la de la relación, con `people: 0`.

/// Con quién es un chat: una empresa de fuera o, si el grupo es de una comunidad, la comunidad.
struct Company: Identifiable, Equatable, Sendable {
    /// id de la empresa, «pending:<nombre>» si aún no entra o «community:<id>»: la misma clave de su tarjeta en Grupos.
    var id: String
    var name: String
    /// nil: una comunidad, o solo se conoce el nombre que alguien escribió.
    var org: OrganizationDTO?
    /// Cuánta gente suya está en el chat.
    var people = 0
    /// Es una comunidad: de aquí salen su emoji, su color y su foto.
    var community: CommunityInfoDTO?
}

extension Company {
    init(_ org: OrganizationDTO, people: Int = 0) { self.init(id: org.id, name: org.name, org: org, people: people) }
    init(community w: WorkspaceDTO) { self.init(id: "community:" + w.id, name: w.name, org: nil, community: w.community) }
    var isCommunity: Bool { community != nil }
    /// No es una empresa: es alguien que está a su nombre. Se ve como persona y tocarla abre su ficha.
    var personId: String? { org?.personId }
    var icon: String { isCommunity ? "person.3" : personId != nil ? "person" : "building.2" }
    /// Alguien escribió su nombre y todavía no entra nadie de allá.
    var isPending: Bool { org == nil && community == nil }
    /// Lo que se lee al ofrecer abrirla: «Ver el perfil de U. de los Andes» o «Ver la comunidad Red de Registro».
    var viewLabel: String { isCommunity ? L("co.viewCommunity", ["name": name]) : L("co.view", ["name": Companies.short(name)]) }
    /// Su color, si es una comunidad: el que le pusieron o uno fijo según su id.
    var communityColor: String? { community.map { Companies.communityColor(String(id.dropFirst("community:".count)), $0.color) } }
}

/// La ficha de un chat: con quién es y bajo quién vive. De aquí salen su cara, su segunda línea y lo que dice VoiceOver.
struct GroupWho: Equatable, Sendable {
    /// Las empresas de fuera que están adentro, la de la relación primero. Vacío: solo hay gente mía.
    var others: [Company] = []
    /// La otra empresa del espacio donde vive: la de la relación o la anfitriona. nil en mi organización y en un directo.
    var home: Company?
    /// Vive en mi empresa.
    var own = false
    /// La clave de la empresa de su espacio: la otra parte de la relación, o la mía si es de mi casa.
    var place = ""
    /// Canal propio de una relación: habla de la otra empresa, pero ella no lo ve. Lleva el nombre de la mía.
    var inside: String?
    /// La comunidad, si el grupo es de una: manda sobre las empresas de quienes estén adentro.
    var community: Company?
}

/// Lo que una fila escribe de con quién es, antes de lo último que se dijo.
struct WithWho: Equatable, Sendable {
    /// Cada empresa, con su color; tocar su nombre abre su perfil. Vacío: `text` va en gris y no abre nada.
    var parts: [Company] = []
    /// «+ 2»: las que no van por su nombre.
    var more = 0
    /// Empieza con «+»: además de la empresa de la tarjeta donde está la fila.
    var plus = false
    var text = ""
    /// Habla de esa empresa, pero ella no lo ve: su nombre en gris, con candado y «· interno».
    var lock = false
    /// Con varias, cada nombre va más corto para que se lean todos.
    var several: Bool { parts.count + more > 1 }
    /// Cuánto del renglón puede tomar si el mensaje también es largo: varios nombres, o uno con «· interno», piden más.
    var share: Double { lock ? 0.9 : several ? 0.76 : 0.54 }
}

extension WithWho {
    /// Hasta dos van por su nombre; con más, la primera y cuántas faltan.
    init(_ list: [Company], plus: Bool = false) {
        let many = list.count > 2
        self.init(parts: many ? [list[0]] : list, more: many ? list.count - 1 : 0, plus: plus)
    }
}

extension GroupWho {
    /// Las empresas (o la comunidad) que se pueden abrir desde este chat.
    var places: [Company] { community.map { [$0] } ?? (inside != nil ? home.map { [$0] } ?? [] : others) }

    /// No repite lo que el nombre ya trae («Uniandes - Finanzas»); en una comunidad manda la comunidad. `within`: la fila va
    /// en la tarjeta o en el perfil de esa empresa, así que solo dice quién más está.
    func line(title: String, within: String? = nil) -> WithWho? {
        if let within {
            guard community == nil, inside == nil else { return nil }
            let rest = others.filter { $0.id != within }
            return rest.isEmpty ? nil : WithWho(rest, plus: rest.count < others.count)
        }
        if let community { return Companies.named(community.name, in: title) ? nil : WithWho([community]) }
        if inside != nil { return WithWho(parts: home.map { [$0] } ?? [], lock: true) }
        guard let first = others.first, others.count > 1 || !Companies.named(first.name, in: title) else { return nil }
        return WithWho(others)
    }

    /// Lo mismo para VoiceOver, con los nombres completos y también dentro de su tarjeta: «con Universidad de los Andes».
    var spoken: String? {
        if let community { return community.name }
        if inside != nil { return [home?.name, L("co.inside")].compactMap { $0 }.joined(separator: " · ") }
        guard !others.isEmpty else { return nil }
        return L("co.withNames", ["names": others.map(\.name).formatted(.list(type: .and).locale(L10n.locale))])
    }
}

/// Un pedazo de la línea que va bajo el nombre de un chat: texto, o una empresa que se puede abrir y cómo se escribe ahí.
enum WhoPiece: Equatable, Sendable {
    case text(String), company(Company, String)
    var text: String { switch self { case .text(let s), .company(_, let s): return s } }
}

extension Naming {
    /// Bajo el nombre del chat abierto: en un grupo, con quién es (como su fila, con una sola empresa completa); en un directo,
    /// «cargo · empresa», y en un chat de varias personas, sus empresas. Vacío si el nombre ya lo dice. `wide`: hasta tres
    /// empresas por su nombre, si caben; si no, la primera y cuántas más.
    static func headerPieces(_ d: BootstrapDTO, _ c: ConversationDTO, wide: Bool = false) -> [WhoPiece] {
        func list(_ all: [Company], _ sep: String, _ name: (Company) -> String) -> [WhoPiece] {
            all.enumerated().flatMap { i, co in (i > 0 ? [WhoPiece.text(sep)] : []) + [.company(co, name(co))] }
        }
        if c.kind == .direct {
            guard let p = otherInDirect(d, c) else { return [] }
            let role = p.title.flatMap { $0.isEmpty ? nil : WhoPiece.text($0) }, from = org(d, p.orgId).map { WhoPiece.company(Company($0), $0.name) } ?? (p.guest ? .text(L("common.guest")) : nil)
            return [role, role != nil && from != nil ? .text(" · ") : nil, from].compactMap { $0 }
        }
        if c.kind == .multi {
            let all = companies(d, c).prefix(3).map { Company($0) }
            return [.text(L("chat.groupChat") + (all.isEmpty ? "" : " · "))] + list(all, ", ", \.name)
        }
        if isSide(c) { return list(companies(d, c).map { Company($0) }, " · ", \.name) }
        guard let w = d.workspaces.first(where: { $0.id == c.workspaceId }) else { return [] }
        let who = Companies.who(d, c, in: w)
        if who.community == nil && who.others.count > 1 {
            let n = who.others.count, shown = wide ? (n > 3 ? 2 : n) : (n > 2 ? 1 : n)
            return list(Array(who.others.prefix(shown)), " + ") { Companies.brief($0.name) } + (n > shown ? [.text(" + \(n - shown)")] : [])
        }
        if who.inside != nil { return who.home.map { [.company($0, $0.name), .text(" · " + L("co.inside"))] } ?? [] }
        // En uno de mi gente, mi empresa.
        let one = who.community ?? who.others.first ?? org(d, who.place).map { Company($0) }
        return one.flatMap { co in companyBelow(company: co.name, title: title(d, c)).map { [.company(co, $0)] } } ?? []
    }
}

enum Companies {
    /// Las empresas de fuera que están en el chat, la de la relación primero. Vacío: solo hay gente mía.
    static func of(_ d: BootstrapDTO, _ c: ConversationDTO, in space: WorkspaceDTO?, mine: Set<String>) -> [Company] {
        // El canal propio de una relación habla de la otra empresa, pero nadie de ella está adentro.
        guard c.kind != .internal else { return [] }
        var people: [String: Int] = [:]
        for id in c.memberIds {
            if let p = d.person(id: id), p.kind != "agent", let o = p.orgId, !mine.contains(o) { people[o, default: 0] += 1 }
        }
        var list = people.compactMap { id, n in d.organization(id: id).map { Company($0, people: n) } }
        let relation = space.flatMap { self.relation(d, $0, mine: mine) }
        // Una relación pendiente se queda con el nombre que alguien escribió: solo vale mientras no haya nadie de fuera.
        if let relation, list.isEmpty || (relation.only && !list.contains { $0.id == relation.company.id }) { list.append(relation.company) }
        let first = relation?.company.id
        return list.sorted { a, b in
            if (a.id == first) != (b.id == first) { return a.id == first }
            return a.people == b.people ? a.name.localizedCaseInsensitiveCompare(b.name) == .orderedAscending : a.people > b.people
        }
    }

    /// Sin nadie adentro todavía; quien está a su nombre es una persona, y ya está.
    private static func whole(_ o: OrganizationDTO) -> Company { Company(o, people: o.personId == nil ? 0 : 1) }

    /// La otra parte de un espacio. `only`: es la única, así que sus grupos son con ella aunque aún no haya entrado nadie.
    private static func relation(_ d: BootstrapDTO, _ w: WorkspaceDTO, mine: Set<String>) -> (company: Company, only: Bool)? {
        let p = Naming.placement(d, w, myOrgs: mine)
        switch p {
        case .relation(let id): return d.organization(id: id).map { (whole($0), w.organizationIds.filter { !mine.contains($0) }.count == 1) }
        case .guest(let id): return mine.contains(id) ? nil : d.organization(id: id).map { (whole($0), true) }
        case .pending(let name): return (Company(id: p.companyKey, name: name), false)
        case .mine, .community: return nil
        }
    }

    /// La ficha de un chat. Grupos pasa el espacio y mis empresas, que ya tiene; las demás pantallas, nada.
    static func who(_ d: BootstrapDTO, _ c: ConversationDTO, in space: WorkspaceDTO? = nil, mine: Set<String>? = nil) -> GroupWho {
        let mine = mine ?? Naming.myOrgIds(d)
        let w = space ?? c.workspaceId.flatMap { id in d.workspaces.first { $0.id == id } }
        var out = GroupWho(others: of(d, c, in: w, mine: mine))
        guard let w, !c.kind.isChat else { return out }
        let p = Naming.placement(d, w, myOrgs: mine)
        out.place = p.companyKey
        switch p {
        case .mine: out.own = true
        case .community: out.community = Company(community: w)
        case .relation(let id), .guest(let id): out.home = d.organization(id: id).map { Company($0) } ?? Company(id: id, name: w.name)
        case .pending(let name): out.home = Company(id: p.companyKey, name: name)
        }
        if c.kind == .internal, out.home != nil { out.inside = Naming.org(d, c.internalOrgId ?? d.me.primaryOrgId)?.name ?? "" }
        return out
    }

    // MARK: Cómo se escribe

    private static func cut(_ s: String, _ pattern: String, _ with: String = "") -> String {
        s.replacingOccurrences(of: pattern, with: with, options: [.regularExpression, .caseInsensitive])
    }

    /// El nombre como se dice en una lista: «U. de los Andes» por «Universidad de los Andes», y sin el «S.A.S.».
    static func short(_ name: String) -> String {
        let whole = name.trimmingCharacters(in: .whitespacesAndNewlines)
        var x = whole
        for _ in 0..<2 {
            let y = cut(x, #"[\s,]+(?:s\.?\s?a\.?\s?s|s\.?\s?a|s\.?\s?de\s?r\.?\s?l|ltda|e\.?\s?s\.?\s?p|inc|llc|corp|gmbh)\.?$"#).trimmingCharacters(in: .whitespacesAndNewlines)
            if !y.isEmpty { x = y }
        }
        x = cut(x, #"^(?:pontificia\s+)?universidad\s+"#, "U. ")
        return x.count >= 3 ? x : whole
    }

    /// Cuando van varias en el mismo renglón: «Los Andes», «Rosario». Con el «U. de los» de ambas no se alcanza a leer ninguna.
    static func brief(_ name: String) -> String {
        let x = cut(short(name), #"^U\.\s+(?:de\s+(?=los?\s|las?\s)|del?\s+)?"#)
        return x.count >= 3 ? x.prefix(1).uppercased() + x.dropFirst() : short(name)
    }

    /// Varias en una frase: una con su nombre completo, dos «Los Andes + Rosario», más «Los Andes + 2».
    static func names(_ all: [String]) -> String {
        all.count > 2 ? "\(brief(all[0])) + \(all.count - 1)" : all.count == 2 ? all.map(brief).joined(separator: " + ") : all.first ?? ""
    }

    /// ¿El nombre del grupo ya empieza por la empresa, completa o corta?
    static func named(_ company: String, in title: String) -> Bool {
        Naming.companyBelow(company: company, title: title) == nil || Naming.companyBelow(company: short(company), title: title) == nil
    }

    // MARK: Su color

    /// Los colores entre los que elige quien crea una comunidad; sin elegir, uno fijo según su id.
    static let communityColors = ["#2F6FDB", "#1A7F51", "#7C4DDB", "#0A7C87", "#B83280", "#C2410C", "#4C51BF", "#C53030"]
    static func communityColor(_ id: String, _ chosen: String?) -> String {
        chosen.flatMap { rgb($0) == nil ? nil : $0 } ?? communityColors[GroupColor.index(id) % communityColors.count]
    }

    /// ¿Sobre ese color se lee el blanco (≥ 4,5)? Si no, va el negro, que entonces siempre se lee.
    static func lightInk(on css: String) -> Bool { rgb(css).map { contrast($0, 0xFFFFFF) >= 4.5 } ?? false }

    /// Un color para el tema claro y otro para el oscuro.
    struct Ink: Equatable, Hashable, Sendable { var light: UInt32; var dark: UInt32 }
    /// «#RRGGBB», o nil si no lo es.
    private static func rgb(_ s: String) -> UInt32? { s.count == 7 && s.first == "#" ? UInt32(s.dropFirst(), radix: 16) : nil }

    private struct RGB {
        var r, g, b: Double
        init(_ hex: UInt32) { r = Double((hex >> 16) & 0xFF); g = Double((hex >> 8) & 0xFF); b = Double(hex & 0xFF) }
        var hex: UInt32 { UInt32(r) << 16 | UInt32(g) << 8 | UInt32(b) }
        /// Un blanco, un gris o un negro no dicen de quién es.
        var vivid: Bool { max(r, g, b) - min(r, g, b) >= 20 }
        var light: Double {
            func lin(_ v: Double) -> Double { let x = v / 255; return x <= 0.04045 ? x / 12.92 : pow((x + 0.055) / 1.055, 2.4) }
            return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
        }
        func mixed(_ o: RGB, _ k: Double) -> RGB {
            var out = self
            out.r = (r + (o.r - r) * k).rounded(); out.g = (g + (o.g - g) * k).rounded(); out.b = (b + (o.b - b) * k).rounded()
            return out
        }
    }
    static func contrast(_ a: UInt32, _ b: UInt32) -> Double {
        let x = RGB(a).light, y = RGB(b).light
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }
    /// Los fondos donde se escribe: el más oscuro del tema claro y el más claro del tema oscuro (los mismos de la web).
    static let onLight: UInt32 = 0xE0DACE, onDark: UInt32 = 0x2A2724

    /// El tono de la empresa que se deja leer (≥ 4,5) en claro y en oscuro: entre su fondo y su letra, el más vivo que
    /// cumpla. Los colores de una empresa son un fondo suave con letra casi negra; su letra sola parecería gris.
    static func ink(bg: String, fg: String) -> Ink? {
        guard let a = rgb(bg), let b = rgb(fg) else { return nil }
        let ends = [RGB(a), RGB(b)].sorted { $0.light > $1.light }
        func pick(_ from: RGB, _ to: RGB, on: UInt32, limit: UInt32) -> UInt32 {
            // Si ni su tono más oscuro (o más claro) alcanza, se sigue hacia el negro o el blanco.
            for (x, y) in [(from, to), (to, RGB(limit))] {
                for s in 0...20 { let c = x.mixed(y, Double(s) / 20).hex; if contrast(c, on) >= 4.6 { return c } }
            }
            return limit
        }
        return Ink(light: pick(ends[0], ends[1], on: onLight, limit: 0x000000), dark: pick(ends[1], ends[0], on: onDark, limit: 0xFFFFFF))
    }

    /// La fila de una lista en cada tema (Theme.row), que es sobre lo que se pinta el tono.
    static let card = Ink(light: 0xFFFFFF, dark: 0x1C1C1E)
    /// Su color como fondo del encabezado de su tarjeta: suave, y siempre con la misma claridad para que encima se lean los
    /// dos textos de la app (≥ 4,5 también con el gris). Una marca de color fuerte se aclara más que una de tono pastel.
    static func tint(bg: String, fg: String) -> Ink? {
        guard let a = rgb(bg), let b = rgb(fg) else { return nil }
        let ends = [RGB(a), RGB(b)].sorted { $0.light > $1.light }, soft = ends[0], deep = ends[1]
        func pick(_ from: RGB, on card: UInt32, top: Double, _ fits: (Double) -> Bool) -> UInt32 {
            for p in stride(from: top, to: 0.04, by: -0.02) { let c = RGB(card).mixed(from, p); if fits(c.light) { return c.hex } }
            return card
        }
        return Ink(light: pick(soft.vivid ? soft : deep, on: card.light, top: 0.72) { $0 >= 0.765 }, dark: pick(deep.vivid ? deep : soft, on: card.dark, top: 0.8) { $0 <= 0.041 })
    }
}
