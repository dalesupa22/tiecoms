import Foundation
import Contacts
import CoreTransferable
import UniformTypeIdentifiers

/// Un único dato tocado en una burbuja. No consulta la agenda ni asocia datos de personas distintas.
enum MessageContact: Identifiable, Equatable, Transferable {
    case phone(String), email(String)

    var value: String {
        switch self { case .phone(let n), .email(let n): return n }
    }
    var id: String { value }
    var primary: URL {
        // Los únicos valores admitidos son dígitos E.164 o una dirección sin parámetros.
        switch self {
        case .phone(let n): return URL(string: "tel:" + n)!
        case .email(let email):
            let encoded = email.replacingOccurrences(of: "%", with: "%25").replacingOccurrences(of: "+", with: "%2B")
            return URL(string: "mailto:" + encoded)!
        }
    }
    var whatsApp: URL? {
        guard case .phone(let n) = self else { return nil }
        return URL(string: "https://wa.me/" + n.dropFirst())
    }
    var sms: URL? {
        guard case .phone(let n) = self else { return nil }
        return URL(string: "sms:" + n)
    }

    func vCard() throws -> Data {
        let card = CNMutableContact()
        card.givenName = value
        switch self {
        case .phone(let n):
            card.phoneNumbers = [CNLabeledValue(label: CNLabelOther, value: CNPhoneNumber(stringValue: n))]
        case .email(let email):
            card.emailAddresses = [CNLabeledValue(label: CNLabelOther, value: email as NSString)]
        }
        return try CNContactVCardSerialization.data(with: [card])
    }
    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .vCard) { contact in try contact.vCard() }
            .suggestedFileName("Chaggu.vcf")
    }

    /// Validar también al tocar. Un mailto con destinatarios adicionales o parámetros no es un contacto.
    static func from(_ url: URL) -> Self? {
        // SwiftUI y UIKit pueden escapar «+» o «@» al abrir una dirección del texto atribuido.
        guard let scheme = url.scheme?.lowercased(), scheme == "mailto" || scheme == "tel",
              let text = String(url.absoluteString.dropFirst(scheme.count + 1)).removingPercentEncoding,
              let (range, contact) = matches(in: text).first, range == text.startIndex..<text.endIndex,
              contact.primary.scheme == scheme else { return nil }
        return contact
    }

    private static let mail = try! NSRegularExpression(pattern:
        #"(?<![\p{L}\p{N}_@%+./=\-!#$&'^|])[A-Za-z0-9_+%.-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}(?![\p{L}\p{N}@/%+\-]|[._][\p{L}\p{N}])"#)
    /// Preferir los diez dígitos colombianos para separar dos números pegados en una misma línea.
    private static let co = #"(?:(?:(?:(?:\+|00)\p{Zs}?)?57|\(\+?57\)|\+\(57\))[.\p{Zs}\-]?)?(?:\([36][0-9]{2}\)|[36][0-9]{2})(?:[.\p{Zs}\-]?[0-9]){7}"#
    private static let international = #"(?:\(\+[0-9]{1,3}\)[\p{Zs}\-]?|(?:\+|00)\p{Zs}?)[0-9(][0-9().\p{Zs}\-]{5,38}[0-9]"#
    private static let phone = try! NSRegularExpression(pattern:
        #"(?<![\p{L}\p{N}@#$%+./=\-])(?:"# + co + "|" + international + #")(?![\p{L}\p{N}@%/=+\-]|\.[0-9])"#)
    private static let colombia = try! NSRegularExpression(pattern: #"^(?:3[0-9]{9}|60[1245678][0-9]{7})$"#)
    private static let group = try! NSRegularExpression(pattern: #"\(\+?[0-9]{1,5}\)"#)
    private static let currency = try! NSRegularExpression(pattern: #"^\s{0,4}(?:cop|usd|eur|pesos)\b"#, options: .caseInsensitive)
    private static let identifier = try! NSRegularExpression(pattern:
        #"(?:[#\p{Sc}]|\b(?:id|nit|cc|c[eé]dula|pedido|factura|invoice|ref|referencia|orden|c[oó]digo|code|cuenta|saldo|total|cop|usd|eur))\s*[:.#°-]?\s*$"#, options: .caseInsensitive)

    private static func normalize(_ raw: String) -> String? {
        var digits = raw.filter { $0.isNumber }
        let international = raw.contains("+") || raw.hasPrefix("00")
        if raw.contains("(") || raw.contains(")") {
            let rest = group.stringByReplacingMatches(in: raw, range: NSRange(location: 0, length: raw.utf16.count), withTemplate: "")
            if rest.contains("(") || rest.contains(")") { return nil }
        }
        guard !raw.contains(".."), !raw.contains("--") else { return nil }
        if raw.hasPrefix("00") { digits.removeFirst(2) }
        guard (8...15).contains(digits.count), digits.first != "0" else { return nil }
        if digits.hasPrefix("57") {
            digits.removeFirst(2)
        } else if international {
            guard !digits.hasPrefix("1") || digits.count == 11 else { return nil }
            return "+" + digits
        }
        guard colombia.firstMatch(in: digits, range: NSRange(location: 0, length: digits.count)) != nil else { return nil }
        return "+57" + digits
    }

    /// Los rangos se calculan sobre el texto original (UTF-16). Las URL, el código y las menciones son opacos.
    static func matches(in text: String, excluding blocked: [NSRange] = []) -> [(Range<String.Index>, Self)] {
        let hasEmail = text.utf8.contains(64)
        let hasDigits = text.utf8.contains { (48...57).contains($0) }
        guard hasEmail || hasDigits else { return [] }
        let all = NSRange(location: 0, length: text.utf16.count)
        var masks = blocked.sorted { $0.location < $1.location }
        var hits: [(Range<String.Index>, Self)] = []
        func scan(_ regex: NSRegularExpression, isEmail: Bool) {
            var mask = 0
            for match in regex.matches(in: text, range: all) {
                let nr = match.range
                while mask < masks.count, NSMaxRange(masks[mask]) <= nr.location { mask += 1 }
                if mask < masks.count, masks[mask].location < NSMaxRange(nr) { continue }
                guard nr.length <= 254, let range = Range(nr, in: text) else { continue }
                var data = range
                if isEmail, text[range].first == "_", text[range.upperBound...].first == "_" {
                    data = text.index(after: range.lowerBound)..<range.upperBound
                }
                let raw = String(text[data])
                if isEmail {
                    guard !raw.hasPrefix("."), !raw.contains(".."), !raw.contains(".@") else { continue }
                    hits.append((data, .email(raw)))
                } else {
                    guard let number = normalize(raw) else { continue }
                    let prefix = NSRange(location: max(0, nr.location - 32), length: min(nr.location, 32))
                    let suffix = NSRange(location: NSMaxRange(nr), length: min(12, all.length - NSMaxRange(nr)))
                    guard identifier.firstMatch(in: text, range: prefix) == nil,
                          currency.firstMatch(in: text, range: suffix) == nil else { continue }
                    hits.append((range, .phone(number)))
                }
            }
        }
        if hasEmail {
            scan(mail, isEmail: true)
            if hasDigits, !hits.isEmpty {
                masks += hits.map { NSRange($0.0, in: text) }
                masks.sort { $0.location < $1.location }
            }
        }
        if hasDigits { scan(phone, isEmail: false) }
        return hits.sorted { $0.0.lowerBound < $1.0.lowerBound }
    }
}
