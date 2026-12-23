import SwiftUI

// Cómo se ve con quién es un grupo (CH125 · companies-ui.tsx de la web). Una sola idea en toda la app: lo cuadrado es de una
// empresa y lo redondo de una comunidad; el logo es de la otra parte y el «#» de color es un grupo de mi gente. Con dos o más
// empresas van sus logos juntos, y con foto, la foto y el logo en la esquina. Las reglas de quién es quién están en
// Core/Companies.swift.

extension Theme {
    /// El fondo de una fila de las listas agrupadas: de él son los anillos que separan una insignia de lo que tapa.
    static let row = Color(uiColor: .secondarySystemGroupedBackground)
}

extension Color {
    init(_ ink: Companies.Ink) { self.init(light: ink.light, dark: ink.dark) }
}

extension Company {
    private var pair: (bg: String, fg: String)? { org.map { ($0.colorBg, $0.colorFg) } ?? communityColor.map { ($0, $0) } }
    /// Su cuadro: el color de la empresa, el de la comunidad en suave o gris si aún no entra.
    var tile: (fill: Color, ink: Color) {
        if let org { return (Color(css: org.colorBg), Color(css: org.colorFg)) }
        return isCommunity ? (tint, ink) : (Theme.bubbleOther, Theme.textSecondary)
    }
    /// Su color para escribir su nombre, legible en claro y en oscuro.
    var ink: Color { pair.flatMap { Companies.ink(bg: $0.bg, fg: $0.fg) }.map(Color.init) ?? Theme.textSecondary }
    /// Su color como fondo del encabezado de su tarjeta.
    var tint: Color { pair.flatMap { Companies.tint(bg: $0.bg, fg: $0.fg) }.map(Color.init) ?? Theme.bubbleOther }
}

/// El logo de una empresa o sus letras, con borde punteado si aún no entra; o la cara de la comunidad.
struct CompanyMark: View {
    var company: Company
    var size: CGFloat
    var body: some View {
        if let person = company.personId { PersonFace(id: person, name: company.org?.name ?? company.name, size: size) }
        else if let org = company.org { OrgMark(org: org, size: size) }
        else if company.isCommunity { CommunityFace(company: company, size: size) }
        else { PendingOrgMark(name: company.name, size: size) }
    }
}

/// La cara de quien está a su nombre: redonda, como la de cualquier persona. Aparte, para que solo ella lea a la gente.
private struct PersonFace: View {
    @Environment(AppStore.self) private var store
    var id: String, name: String, size: CGFloat
    var body: some View {
        let p = store.data?.person(id: id)
        Avatar(name: p?.name ?? name, org: nil, size: size, photo: p?.avatarUrl).accessibilityHidden(true)
    }
}

/// La cara de una comunidad: su foto, su emoji o la primera letra, sobre su color.
struct CommunityFace: View {
    var company: Company
    var size: CGFloat
    var body: some View {
        let css = company.communityColor ?? "", color = Color(css: css)
        ZStack {
            if let icon = company.community?.icon {
                EmojiDisc(emoji: icon, color: color, size: size)
            } else {
                Circle().fill(color)
                Text(company.name.trimmingCharacters(in: .whitespaces).prefix(1).uppercased()).font(.system(size: size * 0.44, weight: .bold))
                    .foregroundStyle(Companies.lightInk(on: css) ? Color.white : .black)
            }
            if let url = MediaURL.absolute(company.community?.photoUrl) {
                RemoteImage(url: url) { $0.resizable().scaledToFill().frame(width: size, height: size).background(Theme.row).clipShape(Circle()) }
            }
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// Un emoji sobre su color en suave, siempre encima de blanco: se ve igual de bien en cualquier tono, claro u oscuro.
private struct EmojiDisc: View {
    var emoji: String, color: Color, size: CGFloat, ring = 0.55, line = 1.5
    var body: some View {
        ZStack {
            Circle().fill(.white)
            Circle().fill(color.opacity(0.22))
            Circle().strokeBorder(color.opacity(ring), lineWidth: line)
            Text(emoji).font(.system(size: size * 0.55))
        }
        .frame(width: size, height: size)
    }
}

/// La cara de un alias: su animal sobre su color (alias-ui.tsx de la web). No es la foto de nadie y tocarla no abre nada.
struct AliasFace: View {
    var alias: AnonAliasDTO
    var size: CGFloat
    var body: some View {
        EmojiDisc(emoji: alias.emoji, color: Color(css: alias.color), size: size, ring: 0.34, line: 1).accessibilityHidden(true)
    }
}

/// La cara de quien firma un mensaje, fuera de su burbuja: la del alias o la de la persona.
struct AuthorFace: View {
    var d: BootstrapDTO
    var message: MessageDTO
    var size: CGFloat
    var body: some View {
        if let alias = message.anon { AliasFace(alias: alias, size: size) }
        else {
            let p = Naming.person(d, message.authorId)
            Avatar(person: p, org: Naming.org(d, p?.orgId), size: size)
        }
    }
}

extension MessageDTO {
    /// El color del nombre de quien firma: el de su alias o el de la persona, legible en claro y en oscuro.
    var authorInk: Color { anon.flatMap { Companies.ink(bg: $0.color, fg: $0.color) }.map(Color.init) ?? PersonColor.text(authorId) }
}

/// Varias empresas en el lugar de un logo: dos en diagonal; de tres en adelante, en cuadrícula de tres logos y «+N».
struct CompanyStack: View {
    var list: [Company]
    var size: CGFloat
    var body: some View {
        if list.count == 2 {
            let each = (size * 0.66).rounded()
            ZStack {
                CompanyMark(company: list[0], size: each).frame(width: size, height: size, alignment: .topLeading)
                CompanyMark(company: list[1], size: each).ringed(each * 0.28).frame(width: size, height: size, alignment: .bottomTrailing)
            }
        } else {
            let each = ((size - 2) / 2).rounded(.down)
            LazyVGrid(columns: [GridItem(.fixed(each), spacing: 2), GridItem(.fixed(each), spacing: 2)], alignment: .leading, spacing: 2) {
                ForEach(list.prefix(3)) { CompanyMark(company: $0, size: each) }
                if list.count > 3 {
                    Text("+\(list.count - 3)").font(.system(size: each * 0.5, weight: .heavy)).foregroundStyle(Theme.textSecondary)
                        .frame(width: each, height: each).background(RoundedRectangle(cornerRadius: each * 0.3).fill(Theme.bubbleOther))
                }
            }
            .frame(width: size, height: size)
        }
    }
}

/// La cara de un grupo según con quién es.
struct GroupFace: View {
    var c: ConversationDTO
    var who: GroupWho
    var size: CGFloat
    /// Sin insignia: donde la esquina ya es de otra cosa (la cámara de la ficha).
    var badge = true

    var body: some View {
        GroupPhotoTile(photo: c.avatarUrl, size: size) { face }
            .overlay(alignment: .bottomTrailing) {
                // En una cara muy pequeña la insignia taparía el logo.
                if badge && size >= 30 { corner((size * 0.44).rounded()).offset(x: 4, y: 4) }
            }
            .accessibilityHidden(true)
    }

    @ViewBuilder private var face: some View {
        if let one = who.community ?? (who.inside != nil ? who.home : nil) {
            CompanyMark(company: one, size: size)
        } else if who.others.count > 1 {
            CompanyStack(list: who.others, size: size)
        } else if who.own || who.others.isEmpty {
            // Un grupo de mi casa con alguien de fuera sigue siendo de mi casa: su «#», con el logo de quien viene.
            TintedTile(tint: GroupColor.tint(c.id), size: size) { Image(systemName: "number") }
        } else {
            CompanyMark(company: who.others[0], size: size)
        }
    }

    @ViewBuilder private func corner(_ side: CGFloat) -> some View {
        if who.inside != nil || (who.isAnnouncements(c) && c.avatarUrl == nil) {
            Image(systemName: who.sign(c)).font(.system(size: side * 0.5, weight: .semibold)).foregroundStyle(Theme.textSecondary)
                .frame(width: side, height: side).background(Circle().fill(Theme.surface)).ringed(side / 2)
        } else if c.avatarUrl != nil || who.own {
            if let one = who.community ?? (who.others.count == 1 ? who.others[0] : nil) {
                CompanyMark(company: one, size: side).ringed(one.isCommunity ? side / 2 : side * 0.28)
            } else if who.others.count > 1 && c.avatarUrl != nil {
                Text("+\(who.others.count)").font(.system(size: side * 0.52, weight: .heavy)).foregroundStyle(Theme.background)
                    .frame(width: side, height: side).background(Circle().fill(Theme.textSecondary)).ringed(side / 2)
            }
        }
    }
}

extension GroupWho {
    func isAnnouncements(_ c: ConversationDTO) -> Bool { c.id == community?.community?.announcementsId }
    /// Qué clase de grupo es cuando ya se sabe de quién: avisos, privado (o solo de mi gente) o uno cualquiera.
    func sign(_ c: ConversationDTO) -> String { isAnnouncements(c) ? "megaphone.fill" : inside != nil || c.isPrivateHere ? "lock.fill" : "number" }
}

/// En el perfil de su empresa o en la página de su comunidad, donde el nombre ya está arriba: el mismo «#» en su tono, o la foto.
struct InsideFace: View {
    var c: ConversationDTO
    var who: GroupWho
    /// La de ese perfil o esa página.
    var company: Company
    var size: CGFloat
    var body: some View {
        GroupPhotoTile(photo: c.avatarUrl, size: size) {
            TintedTile(tint: company.tile, size: size) { Image(systemName: who.sign(c)) }
        }
        .accessibilityHidden(true)
    }
}

/// En la tarjeta de su empresa no se repite el logo: una seña pequeña y gris. Si hay alguien más adentro, su logo.
struct RowGlyph: View {
    var c: ConversationDTO
    var who: GroupWho
    /// La empresa de la tarjeta.
    var within: String
    var size: CGFloat
    var body: some View {
        GroupPhotoTile(photo: c.avatarUrl, size: size) {
            let rest = who.community != nil || who.inside != nil ? [] : who.others.filter { $0.id != within }
            if rest.count > 1 { CompanyStack(list: rest, size: size) }
            else if let one = rest.first { CompanyMark(company: one, size: size) }
            else { RowSign(icon: who.sign(c), size: size) }
        }
        .accessibilityHidden(true)
    }
}

/// «#», megáfono, candado…, del tamaño de un logo pequeño para que los nombres queden en la misma columna.
struct RowSign: View {
    var icon: String
    var size: CGFloat
    var ink = Theme.textSecondary
    var body: some View { Image(systemName: icon).font(.system(size: size * 0.62, weight: .semibold)).foregroundStyle(ink).frame(width: size, height: size) }
}

/// «#», candado o letra sobre un cuadro de color.
struct TintedTile<Glyph: View>: View {
    var tint: (fill: Color, ink: Color)
    var size: CGFloat
    @ViewBuilder var glyph: Glyph
    var body: some View {
        glyph.font(.system(size: size * 0.45, weight: .semibold)).foregroundStyle(tint.ink)
            .frame(width: size, height: size).background(RoundedRectangle(cornerRadius: size * 0.28).fill(tint.fill))
    }
}

/// La foto del grupo, en cuadro (las personas van en círculo). Sin foto, o mientras carga, `face`.
private struct GroupPhotoTile<Face: View>: View {
    var photo: String?
    var size: CGFloat
    @ViewBuilder var face: Face
    var body: some View {
        face.overlay {
            if let url = MediaURL.absolute(photo) {
                // Ya cargada, el fondo de la fila tapa la cara de atrás: si no, se asoma por las esquinas.
                RemoteImage(url: url) {
                    $0.resizable().scaledToFill().frame(width: size, height: size).clipShape(RoundedRectangle(cornerRadius: size * 0.28)).background(Theme.row)
                }
            }
        }
    }
}

private extension View {
    /// Un anillo del color de la fila alrededor.
    func ringed(_ radius: CGFloat) -> some View { background(RoundedRectangle(cornerRadius: radius + 2).fill(Theme.row).padding(-2)) }
}

/// El nombre de cada empresa con su color. Con varias se recorta cada nombre y nunca el «+ 2» ni el «· interno»: que son más
/// de una, o que ella no lo ve, es lo que hay que ver.
struct WithWhoText: View {
    var with: WithWho
    var tint = Theme.textSecondary
    /// En una fila: tocar un nombre abre esa empresa. nil: solo se leen.
    var names: RowNames? = nil
    var body: some View {
        HStack(spacing: 4) {
            if with.lock { Image(systemName: "lock.fill").font(.caption2) }
            if !with.text.isEmpty { Text(with.text) }
            ForEach(with.parts) { co in
                if with.plus || co.id != with.parts.first?.id { Text(verbatim: "+").fixedSize() }
                Text(with.several ? Companies.brief(co.name) : Companies.short(co.name)).foregroundStyle(with.lock ? tint : co.ink).nameTap(co, names)
            }
            if with.lock { Text(verbatim: "· " + L("co.inside")).fixedSize() }
            if with.more > 0 { Text(verbatim: "+ \(with.more)").fixedSize() }
        }
        .font(.footnote.weight(.semibold)).foregroundStyle(tint).lineLimit(1)
    }
}

/// La empresa y lo último que se dijo, en un renglón. La empresa usa lo que mida mientras el mensaje conserve su parte; si el
/// mensaje es corto, le cede lo que le sobra.
struct WhoLine: Layout {
    /// Cuánto del renglón puede tomar la empresa cuando el mensaje también es largo.
    var share: CGFloat
    private static let gap: CGFloat = 4

    static func widths(_ total: CGFloat, who: CGFloat, said: CGFloat, share: CGFloat) -> (who: CGFloat, said: CGFloat) {
        let room = max(0, total - gap), first = min(who, max(room * share, room - said))
        return (first, min(said, room - first))
    }
    private func widths(_ total: CGFloat, _ subviews: Subviews) -> [CGFloat] {
        let ideal = subviews.map { $0.sizeThatFits(.unspecified).width }
        guard ideal.count == 2 else { return ideal.map { min($0, total) } }
        let w = Self.widths(total, who: ideal[0], said: ideal[1], share: share)
        guard w.who < ideal[0] else { return [w.who, w.said] }
        // Un nombre recortado mide menos que su espacio: lo que sobra es del mensaje y no un hueco en la mitad.
        let cut = min(w.who, subviews[0].sizeThatFits(.init(width: w.who, height: nil)).width)
        return [cut, min(ideal[1], max(0, total - Self.gap) - cut)]
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let ideal = subviews.reduce(CGFloat(subviews.count - 1) * Self.gap) { $0 + $1.sizeThatFits(.unspecified).width }
        let total = min(ideal, proposal.width ?? ideal)
        let heights = zip(subviews, widths(total, subviews)).map { $0.sizeThatFits(.init(width: $1, height: proposal.height)).height }
        return CGSize(width: total, height: heights.max() ?? 0)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        for (view, w) in zip(subviews, widths(bounds.width, subviews)) {
            view.place(at: CGPoint(x: x, y: bounds.midY), anchor: .leading, proposal: .init(width: w, height: bounds.height))
            x += w + Self.gap
        }
    }
}
