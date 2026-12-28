import AVFoundation
import Foundation
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// Adjuntos: límites, tipos y subida (la usan la app y la extensión Compartir).
enum AttachmentRules {
    /// Subida directa (POST …/attachments, nginx 26m). La extensión Compartir se queda en este límite por memoria.
    static let maxBytes = 25 * 1024 * 1024
    /// Archivos y videos grandes por stream (…/files y …/videos, MAX_LARGE_FILE_BYTES del API), como la web (CH031).
    static let maxLargeBytes = 150 * 1024 * 1024
    static let maxPerMessage = 10
    static let maxShareTargets = 5

    static func mimeType(for url: URL) -> String {
        UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
    }

    static func mimeType(for type: UTType) -> String { type.preferredMIMEType ?? "application/octet-stream" }

    static func sizeLabel(_ n: Int) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(n), countStyle: .file)
    }

    /// Error al subir un adjunto: 413 (límite del servidor) y red con su propio texto; siguen en el compositor.
    static func uploadErrorText(_ error: Error, name: String) -> String {
        if let e = error as? ApiRequestError {
            if e.code == "too_large", !e.message.isEmpty, e.status == 413, e.message.contains(name) { return e.message }
            if e.status == 413 || e.code == "http_413" { return L("att.uploadTooLarge", ["name": name]) }
            if e.isNetwork { return L("att.uploadNetwork", ["name": name]) }
        }
        return L("att.failed", ["name": name]) + ": " + L10n.errorText(error)
    }

    /// Icono por tipo (SF Symbols).
    static func icon(_ contentType: String, _ name: String) -> String {
        if contentType.hasPrefix("image/") { return "photo" }
        if contentType.hasPrefix("video/") { return "film" }
        if contentType.hasPrefix("audio/") { return "waveform" }
        if contentType == "application/pdf" || name.lowercased().hasSuffix(".pdf") { return "doc.richtext" }
        if contentType.contains("sheet") || contentType.contains("excel") || name.lowercased().hasSuffix(".csv") { return "tablecells" }
        if contentType.contains("zip") { return "doc.zipper" }
        return "doc"
    }
}

/// Tipo de documento para la insignia del archivo (los mismos colores que la web y el escritorio).
enum FileKind: String {
    case word, excel, powerpoint, pdf, archive, file

    static func ext(_ name: String) -> String { (name as NSString).pathExtension.lowercased() }

    static func of(_ contentType: String, _ name: String) -> FileKind {
        switch ext(name) {
        case "doc", "docx", "docm", "dot", "dotx", "odt": return .word
        case "xls", "xlsx", "xlsm", "xlt", "xltx", "ods", "csv": return .excel
        case "ppt", "pptx", "pptm", "pps", "ppsx", "odp": return .powerpoint
        case "pdf": return .pdf
        case "zip", "rar", "7z", "gz", "tar": return .archive
        default: break
        }
        let mime = contentType.split(separator: ";").first.map { $0.trimmingCharacters(in: .whitespaces).lowercased() } ?? ""
        if mime == "application/pdf" { return .pdf }
        if mime == "application/msword" || mime.contains("wordprocessingml") || mime.hasSuffix("opendocument.text") { return .word }
        if mime == "application/vnd.ms-excel" || mime.contains("spreadsheet") || mime == "text/csv" { return .excel }
        if mime == "application/vnd.ms-powerpoint" || mime.contains("presentation") { return .powerpoint }
        if mime == "application/zip" || mime == "application/x-zip-compressed" { return .archive }
        return .file
    }

    /// Texto de la placa: W, X y P para Office; en los demás, la extensión.
    static func label(_ contentType: String, _ name: String) -> String {
        let e = ext(name), kind = of(contentType, name)
        if ["odt", "ods", "odp", "csv"].contains(e) { return e.uppercased() }
        switch kind {
        case .word: return "W"
        case .excel: return "X"
        case .powerpoint: return "P"
        case .pdf: return "PDF"
        case .archive: return ["zip", "rar", "7z", "gz", "tar"].contains(e) ? e.uppercased() : "ZIP"
        case .file: return (1...4).contains(e.count) ? e.uppercased() : "•"
        }
    }

    var color: Color {
        switch self {
        case .word: return Color(red: 0x24 / 255, green: 0x5F / 255, blue: 0xAF / 255)
        case .excel: return Color(red: 0x16 / 255, green: 0x70 / 255, blue: 0x44 / 255)
        case .powerpoint: return Color(red: 0xC2 / 255, green: 0x4E / 255, blue: 0x1C / 255)
        case .pdf: return Color(red: 0xBD / 255, green: 0x44 / 255, blue: 0x38 / 255)
        case .archive: return Color(red: 0x97 / 255, green: 0x70 / 255, blue: 0x2D / 255)
        case .file: return Color(red: 0x61 / 255, green: 0x74 / 255, blue: 0x87 / 255)
        }
    }
}

/// Hoja con la esquina doblada y la placa del tipo. Fotos, videos y audios siguen con su símbolo.
struct FileBadge: View {
    let contentType: String
    let name: String
    var height: CGFloat = 40
    /// Sobre un fondo de color (mis mensajes): hoja blanca para que el tipo se distinga.
    var onColor = false
    @Environment(\.colorScheme) private var scheme

    static func isMedia(_ type: String) -> Bool { type.hasPrefix("image/") || type.hasPrefix("video/") || type.hasPrefix("audio/") }

    var body: some View {
        if Self.isMedia(contentType) {
            Image(systemName: AttachmentRules.icon(contentType, name)).font(.system(size: height * 0.5))
        } else {
            let color = FileKind.of(contentType, name).color, label = FileKind.label(contentType, name)
            let solid = onColor || scheme == .dark
            let logo = FileKind.of(contentType, name) == .file ? FileLogos.of(name) : nil
            let u = height / 38
            ZStack(alignment: .topLeading) {
                Sheet().fill(solid ? Color.white : color.opacity(0.16))
                Sheet().stroke(color.opacity(0.55), style: StrokeStyle(lineWidth: 1.5 * u, lineJoin: .round))
                Fold().stroke(color.opacity(0.55), style: StrokeStyle(lineWidth: 1.5 * u, lineJoin: .round))
                if let logo {
                    ZStack {
                        // El de JavaScript es un cuadro amarillo con las letras caladas: van oscuras.
                        if logo.key == "javascript" { Color(red: 0.2, green: 0.2, blue: 0.19).padding(0.5 * u) }
                        LogoShape(path: logo.path).fill(Color(red: Double(logo.color >> 16 & 255) / 255, green: Double(logo.color >> 8 & 255) / 255, blue: Double(logo.color & 255) / 255))
                    }
                    .frame(width: 17 * u, height: 17 * u)
                    .offset(x: 6.5 * u, y: 14.5 * u)
                } else { Text(label)
                    .font(.system(size: (label.count == 1 ? 13 : label.count < 4 ? 9.5 : 7.5) * u, weight: .heavy))
                    .foregroundStyle(.white).lineLimit(1).fixedSize()
                    .frame(width: 25 * u, height: 17 * u)
                    .background(RoundedRectangle(cornerRadius: 4 * u).fill(color))
                    .offset(y: 14 * u) }
            }
            .frame(width: 32 * u, height: height)
            .accessibilityHidden(true)
        }
    }

    /// Símbolo del lenguaje: solo M, L, C y Z absolutos, en 24 × 24 (FileLogos).
    struct LogoShape: Shape {
        let path: String
        func path(in r: CGRect) -> Path {
            var out = Path(), n: [CGFloat] = [], cmd: Character = " "
            let k = r.width / 24
            func flush() {
                func p(_ i: Int) -> CGPoint { CGPoint(x: r.minX + n[i] * k, y: r.minY + n[i + 1] * k) }
                switch cmd {
                case "M" where n.count == 2: out.move(to: p(0))
                case "L" where n.count == 2: out.addLine(to: p(0))
                case "C" where n.count == 6: out.addCurve(to: p(4), control1: p(0), control2: p(2))
                case "Z": out.closeSubpath()
                default: break
                }
                n.removeAll(keepingCapacity: true)
            }
            var word = ""
            func number() { if let v = Double(word) { n.append(CGFloat(v)) }; word = "" }
            for c in path {
                if c == " " { number() } else if c.isLetter { number(); flush(); cmd = c } else { word.append(c) }
            }
            number(); flush()
            return out
        }
    }

    /// Trazos del SVG de la web, en una caja de 32 × 38.
    private struct Sheet: Shape {
        func path(in r: CGRect) -> Path {
            let u = r.height / 38
            func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint { CGPoint(x: r.minX + x * u, y: r.minY + y * u) }
            var s = Path()
            s.move(to: p(5.5, 1.5)); s.addLine(to: p(19, 1.5)); s.addLine(to: p(27, 9.5)); s.addLine(to: p(27, 34))
            s.addQuadCurve(to: p(24.5, 36.5), control: p(27, 36.5)); s.addLine(to: p(5.5, 36.5))
            s.addQuadCurve(to: p(3, 34), control: p(3, 36.5)); s.addLine(to: p(3, 4))
            s.addQuadCurve(to: p(5.5, 1.5), control: p(3, 1.5)); s.closeSubpath()
            return s
        }
    }
    private struct Fold: Shape {
        func path(in r: CGRect) -> Path {
            let u = r.height / 38
            var s = Path()
            s.move(to: CGPoint(x: r.minX + 19 * u, y: r.minY + 2 * u))
            s.addLine(to: CGPoint(x: r.minX + 19 * u, y: r.minY + 10 * u))
            s.addLine(to: CGPoint(x: r.minX + 27 * u, y: r.minY + 10 * u))
            return s
        }
    }
}

/// Archivo local listo para subir.
struct LocalAttachment: Identifiable, Equatable, Codable {
    var id = UUID()
    var name: String
    var contentType: String
    var data: Data
    var attribution: String? = nil
    var provenance: AttachmentProvenance? = nil
    var sourceText: String? = nil
    var sizeBytes: Int { data.count }
    var isImage: Bool { contentType.hasPrefix("image/") }
    var isVideo: Bool { contentType.hasPrefix("video/") }
    var tooBig: Bool { data.count > AttachmentRules.maxLargeBytes }
    /// Más de 25 MB: va por la ruta de stream en vez de …/attachments.
    var isLarge: Bool { data.count > AttachmentRules.maxBytes }
}

/// Lee un archivo elegido en Archivos (iCloud Drive, Drive, OneDrive…). Sin coordinador, un archivo de iCloud que
/// aún no está en el teléfono devolvía error y el adjunto no salía (CH031, César). Corre fuera del hilo principal.
enum PickedFile {
    static func read(_ url: URL) async -> Data? {
        await Task.detached(priority: .userInitiated) {
            let ok = url.startAccessingSecurityScopedResource()
            defer { if ok { url.stopAccessingSecurityScopedResource() } }
            if let d = try? Data(contentsOf: url, options: .mappedIfSafe) { return d }
            var out: Data?
            var err: NSError?
            NSFileCoordinator().coordinate(readingItemAt: url, options: .withoutChanges, error: &err) { real in
                out = try? Data(contentsOf: real, options: .mappedIfSafe)
            }
            return out
        }.value
    }
}

/// Fotos listas para enviar: orientación aplicada, lado mayor ≤ 2560 px y JPEG de ≤ ~2 MB (una foto de la cámara
/// sale de 3–12 MB). HEIC/HEIF y otros formatos pasan a JPEG para que se vean en web y Android. GIF y PNG pequeños no cambian.
enum ImagePrep {
    static let maxSide: CGFloat = 2560
    static let targetBytes = 2 * 1024 * 1024

    /// JPEG de una imagen (cámara o convertida). nil si no se puede codificar.
    static func jpeg(_ image: UIImage) -> Data? {
        guard image.size.width > 0, image.size.height > 0 else { return nil }
        let k = min(1, maxSide / max(image.size.width, image.size.height))
        let size = CGSize(width: (image.size.width * k).rounded(), height: (image.size.height * k).rounded())
        let fmt = UIGraphicsImageRendererFormat(); fmt.scale = 1; fmt.opaque = true
        // Dibujar aplica la orientación EXIF: el resultado queda derecho en cualquier visor.
        let out = UIGraphicsImageRenderer(size: size, format: fmt).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        var q: CGFloat = 0.82
        var d = out.jpegData(compressionQuality: q)
        while let x = d, x.count > targetBytes, q > 0.4 { q -= 0.12; d = out.jpegData(compressionQuality: q) }
        return d
    }

    /// Una imagen elegida (Fotos, Archivos): la deja lista para subir. nil si los bytes no son una imagen legible.
    static func prepare(_ data: Data, name: String, contentType: String) -> LocalAttachment? {
        let type = contentType.lowercased()
        let base = (name as NSString).deletingPathExtension
        if type == "image/gif" { return LocalAttachment(name: name, contentType: type, data: data) }
        guard let img = UIImage(data: data) else { return nil }
        let small = max(img.size.width, img.size.height) <= maxSide && data.count <= targetBytes && img.imageOrientation == .up
        if small && (type == "image/jpeg" || type == "image/png") { return LocalAttachment(name: name, contentType: type, data: data) }
        guard let jpg = jpeg(img) else { return nil }
        return LocalAttachment(name: "\(base.isEmpty ? "foto" : base).jpg", contentType: "image/jpeg", data: jpg)
    }
}

enum Thumbnails {
    /// JPEG de 480 px de lado mayor (≤ 512 KB) para imágenes y el primer fotograma de videos.
    static func jpeg(for file: LocalAttachment) -> Data? {
        var image: UIImage?
        if file.isImage { image = UIImage(data: file.data) }
        else if file.isVideo {
            let tmp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mov")
            try? file.data.write(to: tmp)
            defer { try? FileManager.default.removeItem(at: tmp) }
            let gen = AVAssetImageGenerator(asset: AVURLAsset(url: tmp))
            gen.appliesPreferredTrackTransform = true
            if let cg = try? gen.copyCGImage(at: .zero, actualTime: nil) { image = UIImage(cgImage: cg) }
        }
        guard let image, image.size.width > 0, image.size.height > 0 else { return nil }
        let k = min(1, 480 / max(image.size.width, image.size.height))
        let size = CGSize(width: (image.size.width * k).rounded(), height: (image.size.height * k).rounded())
        let fmt = UIGraphicsImageRendererFormat(); fmt.scale = 1; fmt.opaque = true
        let out = UIGraphicsImageRenderer(size: size, format: fmt).image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
        var q: CGFloat = 0.8
        var d = out.jpegData(compressionQuality: q)
        while let x = d, x.count > 512 * 1024, q > 0.3 { q -= 0.15; d = out.jpegData(compressionQuality: q) }
        return d
    }
}

extension APIClient {
    /// POST /conversations/:id/attachments (bytes; x-file-name URL-encoded y x-file-type). Queda pendiente hasta que un mensaje la use.
    func uploadAttachment(_ conversationId: String, _ file: LocalAttachment, progress: @escaping @Sendable (Double) -> Void) async throws -> AttachmentDTO {
        guard !file.tooBig else {
            throw ApiRequestError(status: 413, code: "too_large", message: L("att.tooBigLarge", ["name": file.name]))
        }
        let name = file.name.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "archivo"
        if file.isLarge {
            // Más de 25 MB: por stream (hasta 150 MB). Los videos conservan su reproductor; el resto queda como archivo.
            var a: AttachmentDTO = try await uploadWithProgress("/conversations/\(conversationId)/\(file.isVideo ? "videos" : "files")", data: file.data,
                                                               contentType: file.isVideo ? file.contentType : "application/octet-stream",
                                                               headers: ["x-file-name": name, "x-file-type": file.contentType], progress: progress)
            if file.isVideo, let thumb = Thumbnails.jpeg(for: file),
               let data = try? await requestData("/attachments/\(a.id)/thumb", method: "POST", body: .init(data: thumb, contentType: "application/octet-stream")) {
                a.thumbUrl = (try? JSONDecoder().decode(ThumbResult.self, from: data))?.thumbUrl ?? "/api/v1/attachments/\(a.id)/thumb"
            }
            return a
        }
        var a: AttachmentDTO = try await uploadWithProgress("/conversations/\(conversationId)/attachments", data: file.data, contentType: "application/octet-stream",
                                                           headers: ["x-file-name": name, "x-file-type": file.contentType], progress: progress)
        // La miniatura la genera y sube el cliente (opcional): si falla, se usa la original.
        if file.isImage || file.isVideo, let thumb = Thumbnails.jpeg(for: file) {
            if let data = try? await requestData("/attachments/\(a.id)/thumb", method: "POST", body: .init(data: thumb, contentType: "application/octet-stream")) {
                let t = try? JSONDecoder().decode(ThumbResult.self, from: data)
                a.thumbUrl = t?.thumbUrl ?? "/api/v1/attachments/\(a.id)/thumb"
            }
        }
        return a
    }
}

private struct ThumbResult: Decodable {
    var thumbUrl: String?
    init(from decoder: Decoder) throws { thumbUrl = (try container(decoder)).o("thumbUrl") }
}
