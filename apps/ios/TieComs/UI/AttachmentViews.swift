import AVKit
import CryptoKit
import PhotosUI
import QuickLook
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WebKit

/// Descarga autenticada (Bearer) con caché en memoria y en disco (Caches/TieComsAttachments).
@MainActor
final class AttachmentCache {
    static let shared = AttachmentCache()
    private let memory: NSCache<NSString, NSData> = { let c = NSCache<NSString, NSData>(); c.totalCostLimit = 32 * 1024 * 1024; c.countLimit = 64; return c }()
    /// Descargas en curso por clave, con su hora de inicio: una que lleva más de `staleAfter` no se espera (1.7.15:
    /// una descarga trabada dejaba a todas las vistas de esa foto esperándola y la ruedita no se iba nunca).
    private var inflight: [String: (task: Task<Data, Error>, started: Date)] = [:]
    static let staleAfter: TimeInterval = 30
    /// Tope de una descarga de imagen antes de darla por fallida (y reintentar).
    static let timeout: TimeInterval = 25
    private var waFiles: [String: Set<URL>] = [:]
    func purgeWhatsApp(where affected: (String) -> Bool) {
        for source in Array(waFiles.keys) where affected(source) {
            for file in waFiles.removeValue(forKey: source) ?? [] { try? FileManager.default.removeItem(at: file) }
        }
    }
    private let dir: URL = {
        let d = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("TieComsAttachments", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }()

    private func key(_ path: String, api: APIClient) -> String {
        // Por usuario y no por token: el token cambia cada pocos minutos y con él se volvían a bajar todas las fotos (CH031).
        let scope = api.baseURL.absoluteString + "|" + api.cacheScope + "|" + path
        return SHA256.hash(data: Data(scope.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// `timeout`: 25 s para fotos y miniaturas; un documento grande que se abre o comparte lleva más (CH031: un PDF
    /// pesado en una red lenta se cortaba a los 25 s y salía «No se pudo abrir»).
    func data(_ path: String, api: APIClient, timeout: TimeInterval = AttachmentCache.timeout) async throws -> Data {
        let k = key(path, api: api)
        if WaPrivacy.requestSource(path) != nil {
            memory.removeObject(forKey: k as NSString)
            try? FileManager.default.removeItem(at: dir.appendingPathComponent(k))
            return try await api.download(path) // Private WA media is revalidated, never read from disk/memory.
        }
        if let d = memory.object(forKey: k as NSString) { return d as Data }
        let file = dir.appendingPathComponent(k)
        // Disco fuera del hilo principal (CH035): leer y escribir aquí frenaba el scroll con fotos.
        if let d = await Self.read(file) { memory.setObject(d as NSData, forKey: k as NSString, cost: d.count); return d }
        if let t = inflight[k], Date().timeIntervalSince(t.started) < max(Self.staleAfter, timeout) { return try await Self.withTimeout(timeout) { try await t.task.value } }
        let t = Task { try await api.download(path) }
        inflight[k] = (t, Date())
        defer { if inflight[k]?.task == t { inflight[k] = nil } }
        let d = try await Self.withTimeout(timeout) { try await t.value }
        if d.count <= 8 * 1024 * 1024 { memory.setObject(d as NSData, forKey: k as NSString, cost: d.count) }
        await Self.write(d, to: file)
        return d
    }
    nonisolated private static func read(_ file: URL) async -> Data? { try? Data(contentsOf: file) }
    nonisolated private static func write(_ d: Data, to file: URL) async { try? d.write(to: file, options: .atomic) }

    /// Olvida lo guardado de una ruta (p. ej. datos que no se pudieron leer como imagen) para volver a bajarla.
    func forget(_ path: String, api: APIClient) {
        let k = key(path, api: api)
        memory.removeObject(forKey: k as NSString)
        try? FileManager.default.removeItem(at: dir.appendingPathComponent(k))
    }

    /// La operación o un error de tiempo agotado, lo que llegue primero.
    nonisolated static func withTimeout<T: Sendable>(_ seconds: TimeInterval, _ op: @escaping @Sendable () async throws -> T) async throws -> T {
        try await withThrowingTaskGroup(of: T.self) { group in
            group.addTask { try await op() }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
                throw ApiRequestError(status: 0, code: "timeout", message: L("att.loadFailed"))
            }
            defer { group.cancelAll() }
            return try await group.next()!
        }
    }

    /// Archivo local con su nombre (Quick Look y video necesitan una URL de archivo).
    func fileURL(_ att: AttachmentDTO, api: APIClient) async throws -> URL {
        let source = WaPrivacy.requestSource(att.url)
        let token = try source.map { try api.waPrivacyCheck?($0) ?? 0 }
        // La copia con nombre también queda ligada al servidor, la cuenta y la ruta del adjunto.
        let folder = dir.appendingPathComponent("files-" + key(att.url, api: api), isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let safe = att.name.replacingOccurrences(of: "/", with: "-")
        let url = folder.appendingPathComponent(["", ".", ".."].contains(safe) ? "archivo" : safe)
        // Ya bajado: se abre sin volver a cargarlo entero en memoria.
        if source == nil, FileManager.default.fileExists(atPath: url.path) { return url }
        // 2 min + 1 min por cada 10 MB (cubre redes de ~1,5 Mbps).
        let wait = 120 + Double(att.sizeBytes) / (10 * 1024 * 1024) * 60
        let d = try await data(att.url, api: api, timeout: wait)
        if let source, let token { guard try (api.waPrivacyCheck?(source) ?? 0) == token else { throw CancellationError() } }
        if source != nil || !FileManager.default.fileExists(atPath: url.path) { try d.write(to: url, options: .atomic) }
        if let source { waFiles[source, default: []].insert(url) }
        return url
    }
}

/// Fotos de adjuntos ya decodificadas, en memoria y con tope (CH035). No entra lo de WhatsApp con privacidad (se
/// revalida en cada vista, como en `AttachmentCache.data`) ni los GIF (se animan aparte). «Una sola vista» no pasa por
/// `AttachmentImage`. Se vacía al cerrar sesión junto con lo demás del usuario.
enum DecodedImageCache {
    static let shared: NSCache<NSString, UIImage> = {
        let c = NSCache<NSString, UIImage>(); c.totalCostLimit = 48 * 1024 * 1024; c.countLimit = 120; return c
    }()
    static func key(_ att: AttachmentDTO, thumb: Bool) -> NSString? {
        guard !att.isGif, WaPrivacy.requestSource(att.url) == nil, att.thumbUrl.map({ WaPrivacy.requestSource($0) == nil }) ?? true else { return nil }
        return "\(att.id)#\(thumb && att.thumbUrl != nil ? "t" : "o")" as NSString
    }
    static func cost(_ img: UIImage) -> Int { Int(img.size.width * img.scale * img.size.height * img.scale) * 4 }
    /// Una foto enorme (original a pantalla completa) no desaloja a todas las miniaturas: no se guarda.
    static let maxCost = 12 * 1024 * 1024
    static func store(_ img: UIImage, _ key: NSString) {
        let c = cost(img)
        if c <= maxCost { shared.setObject(img, forKey: key, cost: c) }
    }
}

/// Imagen de un adjunto (miniatura si existe).
struct AttachmentImage: View {
    @Environment(AppStore.self) private var store
    let att: AttachmentDTO
    var useThumb = true
    @State private var image: UIImage?
    @State private var failed = false
    @State private var animation: GifAnimation?
    /// Toques en «reintentar» (vuelve a lanzar la carga).
    @State private var attempt = 0

    var body: some View {
        ZStack {
            Rectangle().fill(Theme.bubbleOther)
            if let animation { AnimatedGifImage(animation: animation, fill: true) }
            else if let image {
                Image(uiImage: image).resizable().scaledToFill()
            } else if failed {
                // Nunca una ruedita eterna: si no cargó, se dice y se puede reintentar con un toque.
                VStack(spacing: 4) {
                    Image(systemName: "arrow.clockwise.circle").font(.title2)
                    Text(L("att.retry")).font(.caption2.weight(.semibold))
                }
                .foregroundStyle(Theme.textSecondary)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("att.retry.\(att.id)")
            } else if !att.isVideo {
                ProgressView()
            }
        }
        .clipped()
        .contentShape(Rectangle())
        .highPriorityGesture(TapGesture().onEnded { attempt += 1 }, including: failed ? .all : .subviews)
        .task(id: "\(att.id)#\(attempt)") { await load() }
    }

    /// Miniatura y, si falla, el original; cada una con un reintento. Datos que no son imagen se olvidan del caché.
    private func load() async {
        // Ya decodificada (CH035): al reaparecer en el scroll no se vuelve a leer ni a decodificar, ni sale la ruedita.
        if let key = DecodedImageCache.key(att, thumb: useThumb), let hit = DecodedImageCache.shared.object(forKey: key) {
            image = hit; animation = nil; failed = false
            return
        }
        image = nil; animation = nil; failed = false
        var paths: [String] = []
        if useThumb && !att.isGif, let t = att.thumbUrl { paths.append(t) }
        // Un video nunca se baja para pintarlo como foto: sin miniatura queda el fondo con ▶ y el toque abre el reproductor.
        if !att.isVideo, !paths.contains(att.url) { paths.append(att.url) }
        for path in paths {
            for round in 0..<2 {
                if Task.isCancelled { return }
                // CH034: decodificar fuera del hilo principal y dejar la imagen lista para pintar (antes se decodificaba
                // en el MainActor y otra vez al dibujar, en pleno scroll).
                if let d = try? await AttachmentCache.shared.data(path, api: store.api),
                   let img = await Task.detached(priority: .userInitiated, operation: { UIImage(data: d).map { $0.preparingForDisplay() ?? $0 } }).value {
                    let decoded = att.isGif ? await Task.detached { GifAnimation.decode(d) }.value : nil
                    guard !Task.isCancelled else { return }
                    image = decoded?.frames.first ?? img; animation = decoded
                    if decoded == nil, let key = DecodedImageCache.key(att, thumb: useThumb) { DecodedImageCache.store(img, key) }
                    return
                }
                AttachmentCache.shared.forget(path, api: store.api)
                if round == 0 { try? await Task.sleep(nanoseconds: 1_200_000_000) }
            }
        }
        if !Task.isCancelled, !att.isVideo { failed = true }
    }
}

/// Adjuntos dentro de la burbuja: cuadrícula de fotos/videos (1–4 visibles + «+N») y chips de archivos.
struct AttachmentsBlock: View {
    @Environment(AppStore.self) private var store
    let attachments: [AttachmentDTO]
    var mine: Bool
    var messageId: String? = nil
    var conversationId: String? = nil
    @State private var viewer: ViewerStart?
    @State private var preview: URL?
    @State private var loadingFile: String?
    @State private var pdf: PdfOpen?
    @State private var textFile: AttachmentDTO?
    /// El archivo abierto en Quick Look (para su barra de acciones).
    @State private var previewAtt: AttachmentDTO?
    @Environment(\.askGgAboutMessage) private var askGgAboutMessage
    /// Abre «Editar» (Word, Excel, PowerPoint); solo lo pone el chat.
    @Environment(\.officeEditor) private var officeEditor
    /// Tareas: el visor solo comparte (sin gg ni tarea nueva).
    var shareOnly = false

    /// PDF abierto en el visor (ver) o directo en modo firma.
    struct PdfOpen: Identifiable { let att: AttachmentDTO; let sign: Bool; var id: String { att.id + (sign ? "-s" : "") } }

    struct ViewerStart: Identifiable { let index: Int; var id: Int { index } }

    var body: some View {
        let media = attachments.filter(\.isMedia)
        let files = attachments.filter { !$0.isMedia && !$0.isVoice }
        VStack(alignment: .leading, spacing: 6) {
            ForEach(attachments.filter(\.isVoice)) { v in
                VoiceNoteView(att: v, mine: mine, conversationId: conversationId, messageId: messageId, authorIsMe: mine)
            }
            if !media.isEmpty { grid(media) }
            ForEach(attachments.filter { $0.provenance != nil }) { a in if let p = a.provenance { ProvenanceCredits(provenance: p, mine: mine) } }
            ForEach(files) { f in
                if f.isPdf { pdfChip(f) }
                else if let officeEditor, !shareOnly, messageId != nil, conversationId != nil, OfficeRules.editable(f) { officeChip(f, officeEditor) }
                else { fileChip(f) }
            }
        }
        .sheet(item: $textFile) { UTF8FileSheet(attachment: $0) }
        .fullScreenCover(item: $pdf) { p in PdfSignScreen(att: p.att, startSigning: p.sign, actions: viewerActions) }
        .fullScreenCover(item: $viewer) { v in MediaViewer(items: media, start: v.index, actions: viewerActions) }
        .sheet(item: Binding(get: { preview.map(URLBox.init) }, set: { preview = $0?.url })) { box in
            FileQuickLookScreen(url: box.url, att: previewAtt, actions: viewerActions)
        }
    }

    private var originMessage: MessageDTO? {
        guard let conversationId, let messageId else { return nil }
        return store.conversations[conversationId]?.messages.first { $0.id == messageId }
    }

    /// Cierra el visor abierto y, cuando ya se fue, hace la acción (una hoja no se puede abrir encima mientras se cierra).
    private func afterClosing(_ action: @escaping () -> Void) {
        viewer = nil; pdf = nil; preview = nil
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6, execute: action)
    }

    /// Acciones del visor: solo con un chat donde se puede escribir (en el visor de una tarea, solo compartir).
    private var viewerActions: FileViewerActions? {
        if shareOnly { return FileViewerActions() }
        guard let conversationId, let c = store.meta(conversationId) else { return nil }
        return FileViewerActions(
            askGg: messageId.flatMap { id in askGgAboutMessage.map { ask in { afterClosing { ask(id) } } } },
            taskConversationId: c.canPost ? conversationId : nil,
            origin: originMessage)
    }

    @ViewBuilder private func grid(_ media: [AttachmentDTO]) -> some View {
        let shown = Array(media.prefix(4))
        let extra = media.count - shown.count
        let cols = shown.count == 1 ? 1 : 2
        let side: CGFloat = shown.count == 1 ? 230 : 112
        LazyVGrid(columns: Array(repeating: GridItem(.fixed(side), spacing: 4), count: cols), spacing: 4) {
            ForEach(Array(shown.enumerated()), id: \.element.id) { i, a in
                Button { viewer = ViewerStart(index: i) } label: {
                    ZStack {
                        AttachmentImage(att: a).frame(width: side, height: shown.count == 1 ? 230 * aspect(a) : side)
                        if a.isVideo && a.thumbUrl == nil { Color.black.opacity(0.35) }
                        if a.isVideo { Image(systemName: "play.circle.fill").font(.system(size: 34)).foregroundStyle(.white) }
                        if i == 3 && extra > 0 {
                            Color.black.opacity(0.5)
                            Text("+\(extra)").font(.title2.weight(.bold)).foregroundStyle(.white)
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                }
                .buttonStyle(.plain)
                .accessibilityLabel(a.isVideo ? L("att.video") : L("att.photo"))
                .accessibilityHint(L("att.openViewer"))
                .accessibilityIdentifier("att.media.\(a.id)")
                .contextMenu { if a.isImage { Button { Task { await ImageClipboard.copy(a, store: store) } } label: { Label(L("copy.image"), systemImage: "doc.on.doc") } } }
            }
        }
        // LazyVGrid ocupa todo el ancho disponible: se fija al de las fotos para que la burbuja se ciña.
        .frame(width: CGFloat(cols) * side + CGFloat(cols - 1) * 4)
    }

    private func aspect(_ a: AttachmentDTO) -> CGFloat {
        guard let w = a.width, let h = a.height, w > 0, h > 0 else { return 0.75 }
        return min(1.4, max(0.5, CGFloat(h) / CGFloat(w)))
    }

    /// PDF: tocarlo abre el visor; «✍️ Firmar» abre directo en modo firma. Si ya viene firmado, lo dice.
    private func pdfChip(_ f: AttachmentDTO) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            fileChip(f) { pdf = PdfOpen(att: f, sign: false) }
            HStack(spacing: 8) {
                Button { pdf = PdfOpen(att: f, sign: true) } label: {
                    Text("✍️ " + L("att.signBtn")).font(.footnote.weight(.semibold))
                        .padding(.horizontal, 14).frame(minHeight: 34)
                        .background(Capsule().fill(mine ? Color.white.opacity(0.22) : Theme.surface))
                        .foregroundStyle(mine ? Color.white : Theme.accentText)
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .frame(minHeight: 44)
                .accessibilityIdentifier("att.sign.\(f.id)")
                if let s = f.signing {
                    Text(L("att.signedBy", ["name": s.signerName])).font(.caption.weight(.semibold))
                        .foregroundStyle(mine ? Color.white : SignColors.ok)
                        .lineLimit(1)
                        .accessibilityIdentifier("att.signed.\(f.id)")
                }
            }
        }
    }

    /// Word, Excel y PowerPoint: tocarlo abre Quick Look; «Editar» abre el editor (si el servidor lo ofrece).
    private func officeChip(_ f: AttachmentDTO, _ editor: OfficeEditorPresenter) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            fileChip(f)
            if OfficeStatus.shared.enabled(store.sessionStamp) {
                Button { editor.item = .init(att: f) } label: {
                    Text("✏️ " + L("att.editBtn")).font(.footnote.weight(.semibold))
                        .padding(.horizontal, 14).frame(minHeight: 34)
                        .background(Capsule().fill(mine ? Color.white.opacity(0.22) : Theme.surface))
                        .foregroundStyle(mine ? Color.white : Theme.accentText)
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .frame(minHeight: 44)
                .accessibilityIdentifier("att.edit.\(f.id)")
            }
        }
        .task(id: store.sessionStamp) { await OfficeStatus.shared.load(store) }
    }

    private func fileChip(_ f: AttachmentDTO, open: (() -> Void)? = nil) -> some View {
        Button {
            if let open { open(); return }
            if f.isUTF8Text { textFile = f; return }
            loadingFile = f.id
            Task {
                defer { loadingFile = nil }
                do { previewAtt = f; preview = try await AttachmentCache.shared.fileURL(f, api: store.api) } catch { store.show(L10n.errorText(error)) }
            }
        } label: {
            HStack(spacing: 10) {
                FileBadge(contentType: f.contentType, name: f.name, onColor: mine)
                    .foregroundStyle(mine ? Color.white : Theme.accentText)
                VStack(alignment: .leading, spacing: 1) {
                    Text(f.name).font(.subheadline.weight(.semibold)).lineLimit(1)
                    Text(AttachmentRules.sizeLabel(f.sizeBytes)).font(.caption2).opacity(0.8)
                }
                .foregroundStyle(mine ? Color.white : Theme.textPrimary)
                Spacer(minLength: 0)
                if loadingFile == f.id { ProgressView().tint(mine ? .white : nil) } else {
                    Image(systemName: "arrow.down.circle").foregroundStyle(mine ? Color.white.opacity(0.9) : Theme.textSecondary)
                }
            }
            .padding(10)
            .frame(maxWidth: 260)
            .background(RoundedRectangle(cornerRadius: 12).fill(mine ? Color.white.opacity(0.18) : Theme.surface))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(f.name), \(AttachmentRules.sizeLabel(f.sizeBytes))")
        .accessibilityHint(L("att.openFile"))
        .accessibilityIdentifier("att.file.\(f.id)")
    }
}

private struct URLBox: Identifiable { let url: URL; var id: String { url.absoluteString } }

/// Visor a pantalla completa: fotos con zoom (pellizco y doble toque) y videos con el reproductor nativo.
struct MediaViewer: View {
    @Environment(AppStore.self) private var store
    @State private var sharing: URL?
    @Environment(\.dismiss) private var dismiss
    let items: [AttachmentDTO]
    @State var start: Int
    var actions: FileViewerActions? = nil

    var body: some View {
        NavigationStack {
            TabView(selection: $start) {
                ForEach(Array(items.enumerated()), id: \.element.id) { i, a in
                    Group {
                        if a.isVideo { VideoPage(att: a) } else { ZoomablePhoto(att: a) }
                    }
                    .tag(i)
                }
            }
            .tabViewStyle(.page(indexDisplayMode: items.count > 1 ? .automatic : .never))
            .background(Color.black.ignoresSafeArea())
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if let actions, items.indices.contains(start) { FileViewerActionBar(att: items[start], actions: actions, dark: true) }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(L("common.close")) { dismiss() }.accessibilityIdentifier("viewer.close") }
                ToolbarItem(placement: .primaryAction) {
                    if items.indices.contains(start) {
                        Menu {
                            if items[start].isImage { Button { Task { await ImageClipboard.copy(items[start], store: store) } } label: { Label(L("copy.image"), systemImage: "doc.on.doc") } }
                            Button { let selected = items[start]; Task { do { sharing = try await AttachmentCache.shared.fileURL(selected, api: store.api) } catch { store.show(L10n.errorText(error)) } } } label: { Label(L("copy.shareOriginal"), systemImage: "square.and.arrow.up") }
                        } label: { Image(systemName: "ellipsis.circle") }
                    }
                }
                ToolbarItem(placement: .principal) {
                    Text(items.indices.contains(start) ? items[start].name : "").font(.subheadline).foregroundStyle(.white).lineLimit(1)
                }
            }
            .sheet(item: Binding(get: { sharing.map(URLBox.init) }, set: { sharing = $0?.url })) { ActivityView(items: [$0.url]) }
            .toolbarColorScheme(.dark, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
        }
    }
}

private struct ZoomablePhoto: View {
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reducedMotion
    let att: AttachmentDTO
    @State private var image: UIImage?
    @State private var animation: GifAnimation?
    @State private var manual = false
    @State private var failed = false
    var body: some View {
        Group {
            if let image {
                ZoomableImage(image: image, animation: animation, manualPlayback: manual)
                    .overlay(alignment: .bottomTrailing) {
                        if reducedMotion, animation != nil {
                            Button { manual.toggle() } label: { Image(systemName: manual ? "pause.circle.fill" : "play.circle.fill").font(.largeTitle).foregroundStyle(.white).padding() }
                                .accessibilityLabel(L(manual ? "gifs.pause" : "gifs.play"))
                        }
                    }
            } else if failed { Label(L("att.loadFailed"), systemImage: "exclamationmark.triangle").foregroundStyle(.white) }
            else { ProgressView().tint(.white) }
        }
        .accessibilityIdentifier("viewer.photo")
        .task(id: att.id) {
            let stamp = store.sessionStamp
            do {
                let d = try await AttachmentCache.shared.data(att.url, api: store.api)
                let decoded = att.isGif ? await Task.detached { GifAnimation.decode(d, maxSide: 1280) }.value : nil
                guard !Task.isCancelled, stamp == store.sessionStamp else { return }; image = decoded?.frames.first ?? UIImage(data: d); animation = decoded; failed = image == nil
            } catch { if !Task.isCancelled, stamp == store.sessionStamp { failed = true } }
        }
    }
}

/// UIScrollView para zoom nativo.
struct ZoomableImage: UIViewRepresentable {
    let image: UIImage
    var animation: GifAnimation? = nil
    var manualPlayback = false
    func makeUIView(context: Context) -> UIScrollView {
        let s = UIScrollView()
        s.minimumZoomScale = 1
        s.maximumZoomScale = 5
        s.delegate = context.coordinator
        s.showsHorizontalScrollIndicator = false
        s.showsVerticalScrollIndicator = false
        let iv = GifImageView(image: image)
        iv.allowReducedMotion = manualPlayback
        iv.configure(animation)
        iv.contentMode = .scaleAspectFit
        iv.frame = s.bounds
        iv.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        iv.isAccessibilityElement = true
        iv.accessibilityTraits = .image
        s.addSubview(iv)
        context.coordinator.imageView = iv
        context.coordinator.configuredImage = image
        let dbl = UITapGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.doubleTap(_:)))
        dbl.numberOfTapsRequired = 2
        s.addGestureRecognizer(dbl)
        return s
    }
    func updateUIView(_ s: UIScrollView, context: Context) {
        let gif = context.coordinator.imageView as? GifImageView
        if context.coordinator.configuredImage !== image || gif?.animationID != animation?.identity || gif?.allowReducedMotion != manualPlayback {
            context.coordinator.configuredImage = image; context.coordinator.imageView?.image = image
            gif?.allowReducedMotion = manualPlayback; gif?.configure(animation)
        }
    }
    static func dismantleUIView(_ s: UIScrollView, coordinator: Coordinator) { (coordinator.imageView as? GifImageView)?.stop() }
    func makeCoordinator() -> Coordinator { Coordinator() }
    final class Coordinator: NSObject, UIScrollViewDelegate {
        weak var imageView: UIImageView?
        var configuredImage: UIImage?
        func viewForZooming(in scrollView: UIScrollView) -> UIView? { imageView }
        @objc func doubleTap(_ g: UITapGestureRecognizer) {
            guard let s = g.view as? UIScrollView else { return }
            s.setZoomScale(s.zoomScale > 1 ? 1 : 2.5, animated: true)
        }
    }
}

private struct VideoPage: View {
    @Environment(AppStore.self) private var store
    let att: AttachmentDTO
    @State private var player: AVPlayer?
    @State private var failed = false
    var body: some View {
        // El marco va por fuera y desde el principio: en iOS 27, dentro del TabView de páginas, la página conserva el
        // tamaño del ProgressView cuando llega el video y VideoPlayer se ve negro. Ponerlo solo al video no basta.
        GeometryReader { g in page.frame(width: g.size.width, height: g.size.height) }
    }
    private var page: some View {
        Group {
            if let player {
                VideoPlayer(player: player).onAppear { player.play() }.onDisappear { player.pause() }
            }
            else if failed { Image(systemName: "exclamationmark.triangle").foregroundStyle(.white) }
            else { ProgressView().tint(.white) }
        }
        .task(id: att.id) {
            // Descarga autenticada a un archivo local y reproduce desde ahí (AVPlayer no manda el Bearer).
            if let url = try? await AttachmentCache.shared.fileURL(att, api: store.api) { player = AVPlayer(url: url) } else { failed = true }
        }
    }
}

/// Quick Look para archivos.
struct QuickLookView: UIViewControllerRepresentable {
    let url: URL
    func makeUIViewController(context: Context) -> UINavigationController {
        let q = QLPreviewController()
        q.dataSource = context.coordinator
        return UINavigationController(rootViewController: q)
    }
    func updateUIViewController(_ vc: UINavigationController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(url: url) }
    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        let url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem { url as NSURL }
    }
}

// MARK: - Compositor: elegir y previsualizar antes de enviar

/// Botón clip del compositor: Fotos (varias), Cámara o Archivos.
struct AttachButton: View {
    @Binding var staged: [LocalAttachment]
    var otherStagedCount = 0
    @State private var photos: [PhotosPickerItem] = []
    @State private var showPhotos = false
    @State private var showCamera = false
    @State private var showFiles = false
    @State private var showActions = false
    @State private var afterActions: (() -> Void)?
    /// El «＋» del compositor también crea un evento o un asunto del chat (nil = no se ofrece).
    var onEvent: (() -> Void)? = nil
    var onIssue: (() -> Void)? = nil
    /// «📹 Reunión ahora» y «📅 Agendar reunión con enlace» (Meet, Teams o Zoom), 1.6.6.
    var onMeeting: ((Bool) -> Void)? = nil
    /// «✉ Correo» y «Mensaje de WhatsApp» (docs/CORREO.md), solo con features.mail.
    var onMail: (() -> Void)? = nil
    var onWhatsApp: (() -> Void)? = nil
    var onWhatsAppShare: (() -> Void)? = nil
    var onGifs: (() -> Void)? = nil
    /// «✨ Ideas de respuesta de gg» (antes una ✨ suelta en la barra; 1.7.13).
    var onReplyIdeas: (() -> Void)? = nil
    var formatting: ComposerFormattingController? = nil
    /// Con texto («📎 Adjuntar» en tareas) en vez del «＋» del compositor.
    var title: String? = nil
    var onError: (String) -> Void

    var body: some View {
        Button { showActions = true } label: {
            if let title {
                Label(title, systemImage: "paperclip").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.accentText)
                    .frame(minHeight: 44)
            } else {
                Image(systemName: "plus").font(.system(size: 20, weight: .semibold)).foregroundStyle(Theme.accentText)
                    .frame(width: 36, height: 40)
            }
        }
        .accessibilityLabel(title ?? (onEvent != nil || onIssue != nil || onMeeting != nil ? L("bar.plus") : L("att.attach")))
        .accessibilityIdentifier(title != nil ? "taskFiles.attach" : "composer.attach")
        .sheet(isPresented: $showActions, onDismiss: {
            let action = afterActions; afterActions = nil
            action?()
        }) {
            NavigationStack {
                ScrollView {
                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 76), spacing: 12)], spacing: 22) {
                        actionTile(L("att.fromPhotos"), "photo.on.rectangle.fill", .blue, "photos") { showPhotos = true }
                        if UIImagePickerController.isSourceTypeAvailable(.camera) {
                            actionTile(L("att.fromCamera"), "camera.fill", .secondary, "camera") { showCamera = true }
                        }
                        actionTile(L("att.fromFiles"), "doc.fill", .cyan, "files") { showFiles = true }
                        if let onWhatsAppShare { actionTile(L("wa.shareDraft"), "arrow.up.right", .green, "whatsappShare", onWhatsAppShare) }
                        if let onWhatsApp { actionTile(L("wa.fromChat"), "phone.bubble.fill", .green, "whatsapp", onWhatsApp) }
                        if let onGifs { actionTile(L("gifs.title"), "face.smiling.fill", .purple, "gifs", onGifs) }
                        if let onEvent { actionTile(L("bar.newEvent"), "calendar", .pink, "event", onEvent) }
                        if let onIssue { actionTile(L("bar.newIssue"), "checkmark.diamond.fill", .orange, "issue", onIssue) }
                        if let onMail { actionTile(L("mail.fromChat"), "envelope.fill", .blue, "mail", onMail) }
                        if let onMeeting {
                            actionTile(L("meet.now"), "video.fill", .mint, "meetNow") { onMeeting(true) }
                            actionTile(L("meet.schedule"), "calendar.badge.clock", .indigo, "meetSchedule") { onMeeting(false) }
                        }
                        if let onReplyIdeas { actionTile(L("ggs.replyIdeas"), "sparkles", Theme.orange, "ggReplies", onReplyIdeas) }
                        if let formatting {
                            Menu {
                                ForEach(ComposerFormattingController.items, id: \.command) { item in
                                    Button { chooseAction { formatting.apply(item.command) } } label: {
                                        Label(L(item.label), systemImage: item.symbol)
                                    }
                                    .disabled(!formatting.canApply(item.command))
                                    .accessibilityIdentifier("composer.format." + item.command)
                                }
                            } label: { tileLabel(L("composer.format"), "textformat", Theme.ink) }
                            .accessibilityIdentifier("composer.plus.format")
                        }
                    }
                    .padding(.horizontal, 18).padding(.top, 16).padding(.bottom, 28)
                }
                .background(Theme.background)
                .accessibilityIdentifier("composer.actions")
                .navigationTitle(title ?? L("bar.plus"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .confirmationAction) {
                    Button(L("common.close")) { showActions = false }
                } }
            }
            .presentationDetents([.medium, .large])
            .presentationDragIndicator(.visible)
            .presentationCornerRadius(30)
        }
        .photosPicker(isPresented: $showPhotos, selection: $photos, maxSelectionCount: max(1, AttachmentRules.maxPerMessage - staged.count - otherStagedCount),
                      matching: .any(of: [.images, .videos]), photoLibrary: .shared())
        .onChange(of: photos) { _, items in
            guard !items.isEmpty else { return }
            Task {
                for item in items {
                    let type = item.supportedContentTypes.first { $0.conforms(to: .movie) || $0.conforms(to: .image) } ?? .jpeg
                    guard let data = try? await item.loadTransferable(type: Data.self) else {
                        // Foto en iCloud sin descargar, formato no soportado…: se avisa en vez de perderla en silencio.
                        onError(L("att.loadFailed")); continue
                    }
                    let ext = type.preferredFilenameExtension ?? "jpg"
                    let name = "\(type.conforms(to: .movie) ? "video" : "foto")-\(staged.count + 1).\(ext)"
                    if type.conforms(to: .image) {
                        guard let img = ImagePrep.prepare(data, name: name, contentType: AttachmentRules.mimeType(for: type)) else { onError(L("att.loadFailed")); continue }
                        add(img)
                    } else {
                        add(LocalAttachment(name: name, contentType: AttachmentRules.mimeType(for: type), data: data))
                    }
                }
                photos = []
            }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker(front: false) { img in
                showCamera = false
                guard let img else { return }
                // Foto de la cámara: derecha, ≤ 2560 px y JPEG liviano (no los 5–12 MB del original).
                if let d = ImagePrep.jpeg(img) {
                    add(LocalAttachment(name: "foto-\(staged.count + 1).jpg", contentType: "image/jpeg", data: d))
                } else { onError(L("att.loadFailed")) }
            }
            .ignoresSafeArea()
        }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { result in
            guard case .success(let urls) = result else { return }
            Task {
                for url in urls {
                    guard let d = await PickedFile.read(url) else { onError(L("att.loadFailed")); continue }
                    let type = AttachmentRules.mimeType(for: url)
                    // HEIC u otras fotos grandes desde Archivos: igual que desde Fotos.
                    if type.hasPrefix("image/"), type != "image/svg+xml", let img = ImagePrep.prepare(d, name: url.lastPathComponent, contentType: type) { add(img) }
                    else { add(LocalAttachment(name: url.lastPathComponent, contentType: type, data: d)) }
                }
            }
        }
    }

    private func chooseAction(_ action: @escaping () -> Void) {
        afterActions = action
        showActions = false
    }

    private func actionTile(_ text: String, _ symbol: String, _ color: Color, _ id: String, _ action: @escaping () -> Void) -> some View {
        Button { chooseAction(action) } label: { tileLabel(text, symbol, color) }
            .buttonStyle(.plain)
            .accessibilityIdentifier(id == "ggReplies" ? "composer.ggReplies" : "composer.plus." + id)
    }

    private func tileLabel(_ text: String, _ symbol: String, _ color: Color) -> some View {
        VStack(spacing: 9) {
            Image(systemName: symbol).font(.system(size: 25, weight: .semibold))
                .foregroundStyle(color)
                .frame(width: 60, height: 60)
                .background(color.opacity(0.11), in: RoundedRectangle(cornerRadius: 21))
            Text(text).font(.caption.weight(.medium)).foregroundStyle(Theme.textPrimary)
                .multilineTextAlignment(.center).lineLimit(3).frame(minHeight: 30, alignment: .top)
        }
        .frame(maxWidth: .infinity).contentShape(Rectangle())
    }

    private func add(_ a: LocalAttachment) {
        guard staged.count + otherStagedCount < AttachmentRules.maxPerMessage else { onError(L("att.max", ["n": AttachmentRules.maxPerMessage])); return }
        if a.tooBig { onError(L("att.tooBigLarge", ["name": a.name])); return }
        staged.append(a)
    }
}

/// Vista previa de lo elegido antes de enviar (con quitar y progreso de subida).
struct StagedAttachments: View {
    @Binding var staged: [LocalAttachment]
    var progress: [UUID: Double]
    var body: some View {
        if !staged.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(staged) { a in
                        ZStack(alignment: .topTrailing) {
                            Group {
                                if a.isImage {
                                    LocalAttachmentImage(file: a)
                                } else {
                                    VStack(spacing: 4) {
                                        FileBadge(contentType: a.contentType, name: a.name, height: 32)
                                        Text(a.name).font(.caption2).lineLimit(1)
                                        Text(AttachmentRules.sizeLabel(a.sizeBytes)).font(.caption2).foregroundStyle(Theme.textSecondary)
                                    }
                                    .padding(6)
                                }
                            }
                            .frame(width: 72, height: 72)
                            .background(Theme.bubbleOther)
                            .clipShape(RoundedRectangle(cornerRadius: 10))
                            .overlay(alignment: .bottom) {
                                if let p = progress[a.id] {
                                    ProgressView(value: p).progressViewStyle(.linear).tint(Theme.orange).padding(4)
                                }
                            }
                            if progress[a.id] == nil {
                                Button { staged.removeAll { $0.id == a.id } } label: {
                                    Image(systemName: "xmark.circle.fill").font(.title3).foregroundStyle(.white, .black.opacity(0.6))
                                }
                                .offset(x: 6, y: -6)
                                .accessibilityLabel(L("att.remove", ["name": a.name]))
                            }
                        }
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("staged.\(a.name)")
                    }
                }
                .padding(.horizontal, 12).padding(.top, 8)
            }
        }
    }
}

// MARK: - Editar Word, Excel y PowerPoint (docs/EDITAR-OFFICE.md)

enum OfficeRules {
    static let extensions: Set<String> = ["doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp"]

    static func editable(_ a: AttachmentDTO) -> Bool {
        !a.isVoice && a.url == "/api/v1/attachments/\(a.id)" && a.sizeBytes <= AttachmentRules.maxBytes
            && extensions.contains((a.name as NSString).pathExtension.lowercased())
    }
}

/// GET /office/status, una vez por sesión iniciada. Un servidor anterior responde 404: no se ofrece editar.
@MainActor @Observable
final class OfficeStatus {
    static let shared = OfficeStatus()
    private var known: (stamp: AppStore.SessionStamp, edit: Bool)?
    @ObservationIgnored private var loading: AppStore.SessionStamp?

    func enabled(_ stamp: AppStore.SessionStamp) -> Bool { known?.stamp == stamp && known?.edit == true }

    func load(_ store: AppStore) async {
        let stamp = store.sessionStamp
        guard known?.stamp != stamp, loading != stamp else { return }
        loading = stamp
        defer { if loading == stamp { loading = nil } }
        struct Status: Decodable { let edit: Bool }
        // En una tarea aparte: la fila puede salir de pantalla antes de que responda.
        let api = store.api
        let result = await Task { () -> Bool? in
            do { let s: Status = try await api.request("/office/status"); return s.edit }
            catch let e as ApiRequestError where e.status == 404 { return false }
            catch { return nil }
        }.value
        // Un fallo pasajero no se guarda: se vuelve a preguntar la próxima vez.
        if let result, stamp == store.sessionStamp { known = (stamp, result) }
    }
}

/// Qué documento se está editando. Vive en la pantalla del chat (no en la fila): los mensajes nuevos no cierran el editor.
@MainActor @Observable
final class OfficeEditorPresenter {
    struct Item: Identifiable { let att: AttachmentDTO; var id: String { att.id } }
    var item: Item?
}

private struct OfficeEditorKey: EnvironmentKey { static let defaultValue: OfficeEditorPresenter? = nil }
extension EnvironmentValues {
    var officeEditor: OfficeEditorPresenter? {
        get { self[OfficeEditorKey.self] }
        set { self[OfficeEditorKey.self] = newValue }
    }
}

private struct OfficeEditorHost: ViewModifier {
    @Environment(AppStore.self) private var store
    @State private var presenter = OfficeEditorPresenter()

    func body(content: Content) -> some View {
        @Bindable var presenter = presenter
        content
            .environment(\.officeEditor, presenter)
            .fullScreenCover(item: $presenter.item) { OfficeEditorScreen(att: $0.att) }
            .onChange(of: store.status) { _, status in if status != .ready { presenter.item = nil } }
    }
}

extension View {
    func officeEditorHost() -> some View { modifier(OfficeEditorHost()) }
}

/// Pide la sesión de edición y muestra la página del editor, que trae su propia barra (cerrar, enviar al chat).
/// El «Cerrar» nativo solo está mientras carga o si no se pudo abrir.
struct OfficeEditorScreen: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let att: AttachmentDTO
    @State private var url: URL?
    @State private var loaded = false
    @State private var failure: String?

    var body: some View {
        ZStack {
            Theme.background.ignoresSafeArea()
            if let url, failure == nil {
                // Solo se ignora el área segura del equipo (la página la respeta sola); el teclado sí la encoge.
                OfficeWebView(url: url, onLoad: { loaded = true }, onFail: { failure = $0 }, onClose: { dismiss() })
                    .ignoresSafeArea(.container)
            }
            if let failure {
                ContentUnavailableView {
                    Label(L("att.editFailed"), systemImage: "exclamationmark.triangle")
                } description: { Text(failure) }
            } else if !loaded {
                ProgressView()
            }
        }
        .overlay(alignment: .topLeading) {
            if !loaded || failure != nil {
                Button(L("common.close")) { dismiss() }.padding()
                    .accessibilityIdentifier("office.close")
            }
        }
        .task { await open() }
    }

    private func open() async {
        guard url == nil else { return }
        struct Session: Decodable { let path: String }
        let stamp = store.sessionStamp
        do {
            let s: Session = try await store.api.request("/attachments/\(att.id)/office-session", method: "POST", json: ["lang": L10n.lang])
            guard stamp == store.sessionStamp else { return }
            let origin = store.api.baseURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            guard s.path.hasPrefix("/api/"), let u = URL(string: origin + s.path) else { failure = L("common.error"); return }
            url = u
        } catch { if !Task.isCancelled { failure = L10n.errorText(error) } }
    }
}

private struct OfficeWebView: UIViewRepresentable {
    let url: URL
    let onLoad: () -> Void
    let onFail: (String) -> Void
    let onClose: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        // Persistente: el aviso de bienvenida del editor, una vez cerrado, no vuelve.
        config.websiteDataStore = .default()
        config.allowsInlineMediaPlayback = true
        let web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = context.coordinator
        web.uiDelegate = context.coordinator
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.accessibilityIdentifier = "office.web"
        web.load(URLRequest(url: url))
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {}

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        web.stopLoading()
        web.navigationDelegate = nil
        web.uiDelegate = nil
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        let parent: OfficeWebView
        init(_ parent: OfficeWebView) { self.parent = parent }

        private func sameOrigin(_ u: URL) -> Bool {
            u.scheme?.lowercased() == parent.url.scheme?.lowercased() && u.host?.lowercased() == parent.url.host?.lowercased() && u.port == parent.url.port
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            guard let u = action.request.url else { return decisionHandler(.cancel) }
            if u.scheme?.lowercased() == "chagguoffice" {
                decisionHandler(.cancel)
                if u.host == "close" { parent.onClose() }
                return
            }
            // Ventanas nuevas: no. El marco del editor (otro origen, recibe un POST): sí. La página principal no sale del API.
            guard let frame = action.targetFrame else { return decisionHandler(.cancel) }
            decisionHandler(!frame.isMainFrame || sameOrigin(u) ? .allow : .cancel)
        }

        func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void) {
            if response.isForMainFrame, let status = (response.response as? HTTPURLResponse)?.statusCode, status >= 400 {
                decisionHandler(.cancel)
                parent.onFail(HTTPURLResponse.localizedString(forStatusCode: status))
                return
            }
            decisionHandler(.allow)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { parent.onLoad() }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { fail(error) }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { fail(error) }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { parent.onFail(L("common.error")) }

        private func fail(_ error: Error) {
            let e = error as NSError
            // Las navegaciones que cancelamos nosotros no son un fallo.
            if (e.domain == NSURLErrorDomain && e.code == NSURLErrorCancelled) || (e.domain == "WebKitErrorDomain" && e.code == 102) { return }
            parent.onFail(e.localizedDescription)
        }

        /// confirm() de la página: «hay cambios sin guardar».
        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping @MainActor (Bool) -> Void) {
            var top = webView.window?.rootViewController
            while let next = top?.presentedViewController, !next.isBeingDismissed { top = next }
            guard let top else { return completionHandler(false) }
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: L("common.cancel"), style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: L("common.ok"), style: .default) { _ in completionHandler(true) })
            top.present(alert, animated: true)
        }
    }
}
