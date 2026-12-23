import ImageIO
import SwiftUI

// Las piezas con las que se presenta una empresa o una comunidad (CH125 · showcase-ui.tsx de la web): la portada, su página y sus
// redes, lo que ofrece y sus fotos. Las usan el perfil de una empresa, la página de una comunidad y su directorio.

// MARK: - Fotos

/// Las fotos de la vitrina, encogidas al tamaño en que se pintan. Se piden, se leen y se encogen lejos del hilo principal: abrir
/// una ficha no espera por ellas. El archivo queda en la caché de disco de las fotos (RemoteImageCache).
enum ShowPhotos {
    struct Key: Hashable, Sendable {
        let path: String, width: Int, height: Int
        init(_ path: String, _ size: CGSize, _ scale: CGFloat) {
            self.path = path
            // De a 16 píxeles: medio punto de diferencia no vale otra foto.
            func pixels(_ v: CGFloat) -> Int { Int((v * scale / 16).rounded(.up)) * 16 }
            width = pixels(size.width); height = pixels(size.height)
        }
        fileprivate var name: NSString { "\(width)x\(height) \(path)" as NSString }
    }
    private static let cache: NSCache<NSString, UIImage> = { let c = NSCache<NSString, UIImage>(); c.totalCostLimit = 32 * 1024 * 1024; return c }()
    static func ready(_ key: Key) -> UIImage? { cache.object(forKey: key.name) }

    static func load(_ key: Key) async -> UIImage? {
        if let ready = ready(key) { return ready }
        guard key.width > 0, key.height > 0, let url = MediaURL.absolute(key.path) else { return nil }
        // Un intento con caché y otro sin ella, como las demás fotos.
        for policy in [URLRequest.CachePolicy.returnCacheDataElseLoad, .reloadIgnoringLocalCacheData] {
            var ask = URLRequest(url: url, cachePolicy: policy, timeoutInterval: 20)
            ask.setValue("image/*", forHTTPHeaderField: "accept")
            if let (data, answer) = try? await RemoteImageCache.session.data(for: ask), (200..<300).contains((answer as? HTTPURLResponse)?.statusCode ?? 0),
               let image = await Task.detached(priority: .userInitiated, operation: { fit(data, width: key.width, height: key.height) }).value {
                cache.setObject(image, forKey: key.name, cost: Int(image.size.width * image.size.height) * 4)
                return image
            }
            guard !Task.isCancelled else { return nil }
            try? await Task.sleep(nanoseconds: 800_000_000)
        }
        return nil
    }

    /// Lo justo para llenar esa caja, ya descomprimida. Una más pequeña que la caja se queda como vino.
    nonisolated static func fit(_ data: Data, width: Int, height: Int) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let p = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let a = (p[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue, let b = (p[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue, a > 0, b > 0 else { return nil }
        // De la quinta orientación en adelante la foto viene acostada.
        let turned = ((p[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1) >= 5
        let k = min(1, max(Double(width) / (turned ? b : a), Double(height) / (turned ? a : b)))
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: Int((max(a, b) * k).rounded(.up))]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { UIImage(cgImage: $0) }
    }
}

/// Una foto que llena su caja. Mientras llega, o si no llega, se ve lo que tenga detrás.
struct ShowPhoto: View {
    @Environment(\.displayScale) private var scale
    let photo: ShowPhotoDTO
    @State private var done: (key: ShowPhotos.Key, image: UIImage)?

    var body: some View {
        GeometryReader { g in
            let key = ShowPhotos.Key(photo.url, g.size, scale)
            ZStack {
                // La que ya se había visto sale en el primer cuadro.
                if let image = done?.key == key ? done?.image : ShowPhotos.ready(key) {
                    Image(uiImage: image).resizable().scaledToFill().frame(width: g.size.width, height: g.size.height).clipped().transition(.opacity)
                }
            }
            .frame(width: g.size.width, height: g.size.height)
            .task(id: key) {
                if let ready = ShowPhotos.ready(key) { done = (key, ready); return }
                guard let image = await ShowPhotos.load(key), !Task.isCancelled else { return }
                withAnimation(.easeOut(duration: 0.2)) { done = (key, image) }
            }
        }
        .accessibilityHidden(true)
    }
}

private enum ShowMargin { static let list: CGFloat = 16 }

/// Las fotos abiertas en el visor de siempre.
struct ShowViewer: Identifiable {
    var photos: [ShowPhotoDTO]
    var start = 0
    var id: String { photos.map(\.id).joined() + "\(start)" }
}

extension View {
    func showViewer(_ open: Binding<ShowViewer?>) -> some View {
        fullScreenCover(item: open) { v in
            MediaViewer(items: v.photos.enumerated().map { i, p in
                AttachmentDTO(id: p.id, name: p.caption ?? L("sw.photoN", ["i": i + 1, "n": v.photos.count]), contentType: "image/jpeg", sizeBytes: 0, url: p.url)
            }, start: v.start)
        }
    }

    /// Una lista con portada: los márgenes de siempre, pero fijos, para que algo pueda ir de borde a borde (`edgeToEdge`).
    func showList() -> some View { listStyle(.insetGrouped).contentMargins(.horizontal, ShowMargin.list, for: .scrollContent).scrollContentBackground(.hidden) }
    /// De borde a borde en esa lista: va de encabezado de su sección, que no se recorta como una fila.
    func edgeToEdge() -> some View { padding(.horizontal, -ShowMargin.list).textCase(nil).listRowInsets(EdgeInsets()) }
    /// Una fila sin fondo ni márgenes: tarjetas y fotos traen los suyos.
    func bareRow() -> some View { listRowInsets(EdgeInsets()).listRowBackground(Color.clear) }
}

// MARK: - La portada y la cara

/// La portada, tres de ancho por una de alto. Sin foto se arma con su color y su logo: nunca queda un hueco gris.
struct ShowCover: View {
    let photo: ShowPhotoDTO?
    let color: Color
    var logo: String?
    var mark = ""
    var onOpen: () -> Void = {}

    var body: some View {
        Color.clear.aspectRatio(3, contentMode: .fit)
            .frame(maxHeight: 260)
            .overlay { made }
            .overlay {
                if let photo {
                    Button(action: onOpen) { ShowPhoto(photo: photo).contentShape(Rectangle()) }
                        .buttonStyle(.plain).accessibilityLabel(L("sw.seeCover")).accessibilityIdentifier("show.cover")
                }
            }
            .clipped()
    }

    private var made: some View {
        GeometryReader { g in
            let w = g.size.width, h = g.size.height, side = h * 1.7
            ZStack {
                color
                RadialGradient(colors: [.white.opacity(0.38), .clear], center: .init(x: 0.08, y: 0), startRadius: 0, endRadius: w * 0.62)
                RadialGradient(colors: [Color(hex: 0x05070D).opacity(0.45), .clear], center: .init(x: 1, y: 1), startRadius: 0, endRadius: w * 0.6)
                if photo == nil {
                    RoundedRectangle(cornerRadius: side * 0.26, style: .continuous).fill(.white.opacity(0.1))
                        .overlay {
                            if let url = MediaURL.absolute(logo) {
                                RemoteImage(url: url) { $0.resizable().scaledToFit().clipShape(RoundedRectangle(cornerRadius: side * 0.16)) }.padding(side * 0.13).opacity(0.34)
                            } else {
                                Text(mark).font(.system(size: h * 0.86, weight: .heavy)).minimumScaleFactor(0.4).lineLimit(1).foregroundStyle(.white.opacity(0.3)).padding(.horizontal, side * 0.1)
                            }
                        }
                        .frame(width: side, height: side).rotationEffect(.degrees(-8)).position(x: w * 1.03 - side / 2, y: h / 2)
                }
            }
        }
        .accessibilityHidden(true)
    }
}

/// La portada con la cara montada encima y, a su lado, lo que más se hace desde ahí.
struct ShowHead<Cover: View, Face: View, Side: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    /// Cuánto se monta la cara, y si es redonda (una comunidad) o cuadrada (una empresa).
    var size: CGFloat = 80
    var round = false
    @ViewBuilder var cover: Cover
    @ViewBuilder var face: Face
    @ViewBuilder var side: Side

    var body: some View {
        let row = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10)) : AnyLayout(HStackLayout(alignment: .top, spacing: 12))
        VStack(alignment: .leading, spacing: 0) {
            cover
            row {
                face.padding(4).background(RoundedRectangle(cornerRadius: round ? size : size * 0.28 + 4, style: .continuous).fill(Theme.background))
                    .padding(.leading, -4).padding(.top, -size * 0.38 - 4)
                if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                side.padding(.top, typeSize.isAccessibilitySize ? 0 : 10)
            }
            .padding(.horizontal, 20)
        }
    }
}

/// El botón de al lado de la cara: «Abrir el chat», «Editar perfil», «Directorio».
struct ShowSideButton: View {
    let text: String, icon: String
    var body: some View {
        Label(text, systemImage: icon).font(.subheadline.weight(.semibold)).labelStyle(.titleAndIcon).lineLimit(1)
    }
}

// MARK: - Su página y sus redes

/// Cada red con un trazo propio y sencillo, los mismos de la web: se reconoce sin depender de su logo.
struct NetGlyph: View {
    let net: SocialNet
    var size: CGFloat = 18

    var body: some View {
        if net == .web {
            Image(systemName: "link").font(.system(size: size * 0.86, weight: .semibold))
        } else {
            Canvas { ctx, box in
                ctx.scaleBy(x: box.width / 24, y: box.height / 24)
                func line(_ width: CGFloat, _ draw: (inout Path) -> Void) {
                    var p = Path(); draw(&p)
                    ctx.stroke(p, with: .foreground, style: StrokeStyle(lineWidth: width, lineCap: .round, lineJoin: .round))
                }
                func dot(_ x: CGFloat, _ y: CGFloat, _ r: CGFloat) { ctx.fill(Path(ellipseIn: CGRect(x: x - r, y: y - r, width: r * 2, height: r * 2)), with: .foreground) }
                func at(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: x, y: y) }
                switch net {
                case .linkedin:
                    line(2.6) { p in
                        p.move(to: at(6, 10)); p.addLine(to: at(6, 18)); p.move(to: at(11, 18)); p.addLine(to: at(11, 10))
                        p.move(to: at(11, 13.5)); p.addCurve(to: at(14.5, 9.9), control1: at(11, 11.5), control2: at(12.4, 9.9))
                        p.addCurve(to: at(18, 13.5), control1: at(16.6, 9.9), control2: at(18, 11.3)); p.addLine(to: at(18, 18))
                    }
                    dot(6, 6, 1.7)
                case .instagram:
                    line(2) { $0.addRoundedRect(in: CGRect(x: 4, y: 4, width: 16, height: 16), cornerSize: CGSize(width: 5, height: 5)) }
                    line(2) { $0.addEllipse(in: CGRect(x: 8.4, y: 8.4, width: 7.2, height: 7.2)) }
                    dot(16.7, 7.3, 1.2)
                case .facebook:
                    line(2.8) { p in
                        p.move(to: at(15.5, 5)); p.addLine(to: at(14, 5)); p.addArc(center: at(14, 8), radius: 3, startAngle: .degrees(270), endAngle: .degrees(180), clockwise: true)
                        p.addLine(to: at(11, 20)); p.move(to: at(8, 12.5)); p.addLine(to: at(14.5, 12.5))
                    }
                case .x:
                    line(2.4) { p in p.move(to: at(5, 5)); p.addLine(to: at(19, 19)); p.move(to: at(19, 5)); p.addLine(to: at(5, 19)) }
                case .youtube:
                    line(2) { $0.addRoundedRect(in: CGRect(x: 3, y: 6, width: 18, height: 12), cornerSize: CGSize(width: 4, height: 4)) }
                    ctx.fill(Path { p in p.move(to: at(10.5, 9.5)); p.addLine(to: at(10.5, 14.5)); p.addLine(to: at(14.5, 12)); p.closeSubpath() }, with: .foreground)
                case .tiktok:
                    line(2.4) { p in
                        p.move(to: at(13, 4)); p.addLine(to: at(13, 15.2)); p.addArc(center: at(9.6, 15.2), radius: 3.4, startAngle: .degrees(0), endAngle: .degrees(270), clockwise: false)
                        p.move(to: at(13, 4)); p.addCurve(to: at(18, 8.7), control1: at(13.3, 6.7), control2: at(15.2, 8.5))
                    }
                case .whatsapp:
                    line(1.9) { p in
                        p.move(to: at(4.3, 19.7)); p.addLine(to: at(5.5, 15.6)); p.addArc(center: at(12.31, 11.79), radius: 7.8, startAngle: .degrees(150.8), endAngle: .degrees(479.2), clockwise: false); p.closeSubpath()
                    }
                    line(1.7) { p in
                        p.move(to: at(9.3, 9.3)); p.addCurve(to: at(14.9, 14.9), control1: at(9.3, 12.3), control2: at(11.9, 14.9)); p.addLine(to: at(15.8, 13.7)); p.addLine(to: at(14.1, 12.7))
                        p.addLine(to: at(13.1, 13.5)); p.addQuadCurve(to: at(10.8, 11.2), control: at(11.5, 12.8)); p.addLine(to: at(11.6, 10.2)); p.addLine(to: at(10.6, 8.5)); p.closeSubpath()
                    }
                case .web: break
                }
            }
            .frame(width: size, height: size)
        }
    }
}

/// Su página, con su dirección a la vista, y un botón por red. Se abren en el navegador del teléfono.
struct ShowSites: View {
    let show: any Showcase
    let name: String
    var body: some View {
        let nets = show.nets
        if show.site != nil || !nets.isEmpty {
            FlowLayout(spacing: 8) {
                if let site = show.site {
                    Link(destination: site.url) {
                        HStack(spacing: 7) {
                            Image(systemName: "globe").font(.subheadline)
                            Text(site.label).font(.subheadline.weight(.semibold)).lineLimit(1).truncationMode(.middle)
                            Image(systemName: "arrow.up.right").font(.caption2.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                        }
                        .padding(.horizontal, 13).frame(minHeight: 36).background(Capsule().fill(Theme.textPrimary.opacity(0.07))).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel(site.label).accessibilityIdentifier("show.site")
                }
                ForEach(nets) { l in
                    Link(destination: l.url) {
                        NetGlyph(net: l.net).frame(width: 36, height: 36).background(Circle().fill(Theme.textPrimary.opacity(0.07))).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .accessibilityLabel(l.spoken(of: name)).accessibilityIdentifier("show.net.\(l.net.rawValue)")
                }
            }
            .buttonStyle(.plain).foregroundStyle(Theme.textPrimary)
        }
    }
}

// MARK: - Texto largo

/// Tres renglones y «Leer más», solo si de verdad queda algo escondido.
struct ShowText: View {
    let text: String
    @State private var all = false
    @State private var cut: CGFloat = 0
    @State private var whole: CGFloat = 0
    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(text).lineLimit(all ? nil : 3).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { if !all { cut = $0 } }
                .background(alignment: .top) {
                    Text(text).fixedSize(horizontal: false, vertical: true).hidden().accessibilityHidden(true)
                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { whole = $0 }
                }
            if whole > cut + 2 {
                InfoMore(text: L(all ? "sw.readLess" : "sw.readMore"), id: "show.more") { withAnimation { all.toggle() } }.frame(minHeight: 36)
            }
        }
        .font(.subheadline).foregroundStyle(Theme.textPrimary)
    }
}

// MARK: - Lo que ofrece

/// La foto de lo que ofrece o, si no tiene, su emoji sobre el color de la empresa.
private struct OfferPicture: View {
    let offer: OrgOfferDTO, color: Color
    var emoji: CGFloat = 34
    var body: some View {
        ZStack {
            Theme.row
            color.opacity(0.2)
            if let photo = offer.photo { ShowPhoto(photo: photo) } else { Text(offer.icon).font(.system(size: emoji)).accessibilityHidden(true) }
        }
    }
}

private struct OfferTag: View {
    let text: String
    var body: some View {
        Text(text).font(.caption2.weight(.semibold)).lineLimit(1).foregroundStyle(.white)
            .padding(.horizontal, 8).padding(.vertical, 3).background(Capsule().fill(Color(hex: 0x0C0E14).opacity(0.68))).padding(8)
    }
}

/// Lo que ofrece, en tarjetas de a dos. Una sola, o con letra muy grande, va acostada.
struct OfferCards: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let list: [OrgOfferDTO], color: Color
    var onOpen: (OrgOfferDTO) -> Void
    @State private var all = false

    var body: some View {
        let shown = Array((all ? list : Array(list.prefix(4))).enumerated()), wide = list.count == 1 || typeSize.isAccessibilitySize
        VStack(alignment: .leading, spacing: 10) {
            if wide {
                ForEach(shown, id: \.offset) { _, o in button(o, wide: true) }
            } else {
                Grid(horizontalSpacing: 10, verticalSpacing: 10) {
                    ForEach(Array(stride(from: 0, to: shown.count, by: 2)), id: \.self) { i in
                        GridRow {
                            button(shown[i].element, wide: false)
                            if i + 1 < shown.count { button(shown[i + 1].element, wide: false) } else { Color.clear.gridCellUnsizedAxes(.vertical) }
                        }
                    }
                }
            }
            if list.count > 4 {
                InfoMore(text: all ? L("info.less") : L("info.seeAllF", ["n": list.count]), id: "show.offers.more") { withAnimation { all.toggle() } }.frame(minHeight: 36).padding(.horizontal, 16)
            }
        }
    }

    private func button(_ o: OrgOfferDTO, wide: Bool) -> some View {
        let words = VStack(alignment: .leading, spacing: 2) {
            Text(o.name).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary).lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
            if let desc = o.desc { Text(desc).font(.footnote).foregroundStyle(Theme.textSecondary).lineLimit(typeSize.isAccessibilitySize ? 4 : 2) }
        }
        .multilineTextAlignment(.leading).padding(.horizontal, 11).padding(.top, 9).padding(.bottom, 12)
        return Button { onOpen(o) } label: {
            Group {
                if wide {
                    HStack(spacing: 2) {
                        Color.clear.frame(width: 132).frame(minHeight: 99).overlay { OfferPicture(offer: o, color: color) }.clipped().overlay(alignment: .topLeading) { if let tag = o.tag { OfferTag(text: tag) } }
                        words
                        Spacer(minLength: 0)
                    }
                } else {
                    VStack(alignment: .leading, spacing: 0) {
                        Color.clear.aspectRatio(16 / 9, contentMode: .fit).overlay { OfferPicture(offer: o, color: color) }.clipped().overlay(alignment: .topLeading) { if let tag = o.tag { OfferTag(text: tag) } }
                        words
                        Spacer(minLength: 0)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                }
            }
            .background(Theme.row).clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(Theme.textPrimary.opacity(0.08), lineWidth: 0.5))
            .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
        }
        .buttonStyle(CardPressStyle())
        .accessibilityElement(children: .ignore).accessibilityAddTraits(.isButton)
        .accessibilityLabel([o.name, o.tag, o.desc].compactMap { $0 }.joined(separator: ", ")).accessibilityIdentifier("show.offer")
    }
}

/// Toque de una tarjeta: se hunde un poco.
private struct CardPressStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var still
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? 0.8 : 1).scaleEffect(configuration.isPressed && !still ? 0.98 : 1).animation(.easeOut(duration: 0.14), value: configuration.isPressed)
    }
}

/// Lo que ofrece una comunidad, en una tira de un renglón: sus grupos siguen a la vista.
struct OfferStrip: View {
    let list: [OrgOfferDTO], color: Color
    var onOpen: (OrgOfferDTO) -> Void
    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(Array(list.enumerated()), id: \.offset) { _, o in
                    Button { onOpen(o) } label: {
                        HStack(spacing: 9) {
                            OfferPicture(offer: o, color: color, emoji: 18).frame(width: 36, height: 36).clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                            VStack(alignment: .leading, spacing: 1) {
                                Text(o.name).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary)
                                if let more = o.desc ?? o.tag { Text(more).font(.caption).foregroundStyle(Theme.textSecondary) }
                            }
                            .lineLimit(1).frame(maxWidth: 170, alignment: .leading).fixedSize(horizontal: true, vertical: false)
                        }
                        .padding(.leading, 6).padding(.trailing, 13).padding(.vertical, 6).frame(minHeight: 48)
                        .background(RoundedRectangle(cornerRadius: 15, style: .continuous).fill(Theme.row))
                        .overlay(RoundedRectangle(cornerRadius: 15, style: .continuous).strokeBorder(Theme.textPrimary.opacity(0.08), lineWidth: 0.5))
                    }
                    .buttonStyle(CardPressStyle())
                    .accessibilityElement(children: .ignore).accessibilityAddTraits(.isButton)
                    .accessibilityLabel([o.name, o.tag, o.desc].compactMap { $0 }.joined(separator: ", ")).accessibilityIdentifier("show.offer")
                }
            }
            .padding(.horizontal, 16)
        }
    }
}

/// Una tarjeta abierta: todo el texto, el enlace y qué hacer si me interesa.
struct OfferSheet: View {
    struct Card: Identifiable { var offer: OrgOfferDTO; var id: String { offer.name + (offer.desc ?? "") } }
    @Environment(\.dismiss) private var dismiss
    let offer: OrgOfferDTO, name: String, color: Color
    /// «Me interesa» y «Agendar», si se puede. En la mía, ninguna.
    var actions: [InfoAction] = []
    /// Buscando con quién es el chat.
    var busy = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Color.clear.aspectRatio(offer.photo == nil ? 2.6 : 3 / 2, contentMode: .fit).frame(maxHeight: 320)
                        .overlay { OfferPicture(offer: offer, color: color, emoji: 62) }.clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                    VStack(alignment: .leading, spacing: 6) {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 8) { title; tag }
                            VStack(alignment: .leading, spacing: 6) { title.fixedSize(horizontal: false, vertical: true); tag }
                        }
                        if let desc = offer.desc { Text(desc).font(.body).foregroundStyle(Theme.textPrimary).fixedSize(horizontal: false, vertical: true).textSelection(.enabled) }
                    }
                    VStack(spacing: 10) {
                        if let first = actions.first {
                            press(first) { Group { if busy { ProgressView().tint(Theme.onPrimary) } else { Label(first.label, systemImage: first.icon) } }.font(.headline).foregroundStyle(Theme.onPrimary).frame(maxWidth: .infinity, minHeight: 50).background(Capsule().fill(Theme.primaryFill)).contentShape(Capsule()) }
                        }
                        if actions.count > 1 || link != nil {
                            ViewThatFits(in: .horizontal) { HStack(spacing: 10) { rest }; VStack(spacing: 10) { rest } }
                        }
                        if !actions.isEmpty { Text(L("sw.askHow")).font(.footnote).foregroundStyle(Theme.textSecondary).multilineTextAlignment(.center).frame(maxWidth: .infinity) }
                    }
                }
                .padding(.horizontal, 20).padding(.top, 4).padding(.bottom, 24)
            }
            .background(Theme.background.ignoresSafeArea())
            .navigationTitle(name).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("common.close")) { dismiss() }.accessibilityIdentifier("offer.close") } }
        }
        .disabled(busy)
        .sheetToasts()
        .infoCard("offer:" + offer.name)
        .presentationDetents([.fraction(0.76), .large])
        .accessibilityIdentifier("offer.card")
    }

    private var link: WebLink? { WebLink(offer.url) }
    private var title: some View { Text(offer.name).font(.title2.weight(.bold)).foregroundStyle(Theme.textPrimary).accessibilityAddTraits(.isHeader).accessibilityIdentifier("offer.name") }
    @ViewBuilder private var tag: some View { if let tag = offer.tag { BoxTag(text: tag) } }
    @ViewBuilder private var rest: some View {
        ForEach(actions.dropFirst()) { a in press(a) { quiet(a.label, a.icon) } }
        if let link { Link(destination: link.url) { quiet(L("sw.visit"), "arrow.up.right") }.buttonStyle(.plain).accessibilityIdentifier("offer.visit") }
    }
    private func quiet(_ text: String, _ icon: String) -> some View {
        Label(text, systemImage: icon).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.textPrimary).lineLimit(1).padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 44).background(Capsule().fill(Theme.textPrimary.opacity(0.07))).contentShape(Capsule())
    }
    /// Con varios lugares donde hacerlo, primero se escoge.
    @ViewBuilder private func press<L: View>(_ a: InfoAction, @ViewBuilder _ label: () -> L) -> some View {
        let face = label()
        Group {
            if a.options.isEmpty { Button { Haptics.tap(); a.run() } label: { face } }
            else { Menu { Section(a.ask) { ForEach(a.options) { o in Button(o.label) { a.pick(o.id) }.accessibilityIdentifier("\(a.id).\(o.id)") } } } label: { face } }
        }
        .buttonStyle(.plain).accessibilityIdentifier(a.id)
    }
}

// MARK: - Fotos y casos

/// La primera en grande; las que no caben, detrás del «+N».
struct ShowGallery: View {
    let photos: [ShowPhotoDTO]
    var onOpen: (Int) -> Void
    var body: some View {
        let n = min(5, photos.count)
        VStack(spacing: 4) {
            if n == 2 {
                HStack(spacing: 4) { tile(0, 4 / 3, caption: true); tile(1, 4 / 3, caption: true) }
            } else {
                tile(0, 16 / 9, caption: true)
                if n > 2 { HStack(spacing: 4) { ForEach(1..<n, id: \.self) { tile($0, n == 3 ? 4 / 3 : 1, caption: false) } } }
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
    }

    private func tile(_ i: Int, _ ratio: CGFloat, caption: Bool) -> some View {
        let p = photos[i], hidden = photos.count - 5, last = i == 4 && hidden > 0
        return Button { onOpen(i) } label: {
            Color.clear.aspectRatio(ratio, contentMode: .fit)
                .overlay { Theme.bubbleOther; ShowPhoto(photo: p) }
                .overlay(alignment: .bottomLeading) {
                    if last {
                        ZStack { Color(hex: 0x05070D).opacity(0.5); Text(verbatim: "+\(hidden + 1)").font(.title3.weight(.bold)).foregroundStyle(.white) }
                    } else if caption, let text = p.caption {
                        Text(text).font(.footnote.weight(.semibold)).foregroundStyle(.white).lineLimit(2).multilineTextAlignment(.leading)
                            .padding(.horizontal, 12).padding(.top, 26).padding(.bottom, 10).frame(maxWidth: .infinity, alignment: .leading)
                            .background(LinearGradient(colors: [.clear, Color(hex: 0x05070D).opacity(0.76)], startPoint: .top, endPoint: .bottom))
                    }
                }
                .clipped().contentShape(Rectangle())
        }
        .buttonStyle(CardPressStyle())
        .accessibilityElement(children: .ignore).accessibilityAddTraits([.isButton, .isImage])
        .accessibilityLabel(last ? L("sw.morePhotos", ["n": hidden + 1]) : p.caption ?? L("sw.photoN", ["i": i + 1, "n": photos.count]))
        .accessibilityIdentifier("show.photo.\(i)")
    }
}
