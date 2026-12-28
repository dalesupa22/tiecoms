import Foundation

/// CH102 Comunicados (docs/COMUNICADOS.md): escenas (`christmas`, …) y avisos `html` que el equipo de chaggu prende,
/// cambia y apaga desde el panel, sin publicar otra versión. Aquí: el modelo, la elección y la frecuencia (puros) y
/// la carga con respaldo en caché. La intro navideña ya no decide sola la temporada: la manda el servidor.

/// Texto en es/en; un `en` vacío usa el `es`.
struct LocalizedText: Equatable, Sendable {
    var es: String
    var en: String
    func text(_ lang: String) -> String { lang == "en" && !en.isEmpty ? en : es }
}

/// Parámetros de la escena `christmas` (packages/contracts ChristmasParams). Lo que falte o no sea válido toma el
/// valor por defecto, que es la intro de siempre.
struct ChristmasParams: Equatable, Sendable {
    var title = LocalizedText(es: "Feliz Navidad", en: "Merry Christmas")
    var subtitle = LocalizedText(es: "de parte de todo el equipo de chaggu ✨", en: "from all of us at chaggu ✨")
    var durationMs = 6200
    /// Degradado del cielo: arriba, medio, abajo («#rrggbb»).
    var sky = ["#1d3b6b", "#0f2347", "#08142b"]
    var stars = 46
    var snow = 60
    var moon = true
    var sleigh = true
    /// 0 a 3, en este orden: gorro, bufanda, pequeño.
    var penguins = 3

    static let defaults = ChristmasParams()

    init() {}

    init(json: [String: Any]?) {
        guard let j = json else { return }
        func text(_ key: String, _ fallback: LocalizedText) -> LocalizedText {
            guard let o = j[key] as? [String: Any] else { return fallback }
            let es = ((o["es"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let en = ((o["en"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            // Un `es` vacío no deja la escena sin mensaje: vuelve al texto de siempre.
            return LocalizedText(es: es.isEmpty ? fallback.es : es, en: es.isEmpty && en.isEmpty ? fallback.en : en)
        }
        func int(_ key: String, _ fallback: Int, _ range: ClosedRange<Int>) -> Int {
            guard let n = j[key] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return fallback }
            return min(max(n.intValue, range.lowerBound), range.upperBound)
        }
        func bool(_ key: String, _ fallback: Bool) -> Bool {
            guard let n = j[key] as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return fallback }
            return n.boolValue
        }
        title = text("title", title)
        subtitle = text("subtitle", subtitle)
        durationMs = int("durationMs", durationMs, 2500...20000)
        if let s = j["sky"] as? [String], s.count == 3, s.allSatisfy(Self.isHex) { sky = s }
        stars = int("stars", stars, 0...120)
        snow = int("snow", snow, 0...150)
        moon = bool("moon", moon)
        sleigh = bool("sleigh", sleigh)
        penguins = int("penguins", penguins, 0...3)
    }

    static func isHex(_ s: String) -> Bool {
        s.count == 7 && s.hasPrefix("#") && UInt32(s.dropFirst(), radix: 16) != nil
    }
}

struct Announcement: Equatable, Sendable {
    enum Kind: String, Sendable { case scene, html }
    enum Frequency: String, Sendable { case once, daily, everyOpen = "every_open" }

    var id: String
    var revision: Int
    var kind: Kind?
    var scene: String?
    var christmas: ChristmasParams?
    var frameUrl: String?
    var frequency: Frequency
    var startsAt: Date?
    var endsAt: Date?
    var priority: Int
    var signedOut: Bool

    /// Escenas que esta versión sabe dibujar; las demás se saltan (app vieja).
    static let knownScenes: Set<String> = ["christmas"]

    init?(json o: [String: Any]) {
        guard let id = o["id"] as? String, !id.isEmpty else { return nil }
        self.id = id
        revision = (o["revision"] as? NSNumber)?.intValue ?? 1
        kind = (o["kind"] as? String).flatMap(Kind.init(rawValue:))
        scene = o["scene"] as? String
        christmas = scene == "christmas" ? ChristmasParams(json: o["params"] as? [String: Any]) : nil
        frameUrl = o["frameUrl"] as? String
        // Una frecuencia que esta versión no conozca se trata como «una vez al día».
        frequency = (o["frequency"] as? String).flatMap(Frequency.init(rawValue:)) ?? .daily
        startsAt = ISODate.parse(o["startsAt"] as? String)
        endsAt = ISODate.parse(o["endsAt"] as? String)
        priority = (o["priority"] as? NSNumber)?.intValue ?? 0
        signedOut = (o["signedOut"] as? Bool) ?? false
    }

    /// ¿Esta versión lo sabe mostrar? Escena conocida, o `html` con su página.
    var isDisplayable: Bool {
        switch kind {
        case .scene: return scene.map(Self.knownScenes.contains) ?? false
        case .html: return !(frameUrl ?? "").isEmpty
        case nil: return false
        }
    }

    /// Vigente según la hora del dispositivo (para la respuesta guardada cuando no hay red).
    func isLive(at now: Date) -> Bool {
        if let s = startsAt, now < s { return false }
        if let e = endsAt, now >= e { return false }
        return true
    }

    /// `{ announcements: [...] }` → los que se pudieron leer, en el orden del servidor (ya viene por prioridad).
    static func list(from data: Data) -> [Announcement]? {
        guard let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let items = o["announcements"] as? [[String: Any]] else { return nil }
        return items.compactMap(Announcement.init(json:))
    }
}

/// Elección y frecuencia (puras; el estado vive en UserDefaults).
enum AnnouncementPicker {
    static let offKey = "chaggu.ann.off"
    /// Compatibilidad: el interruptor anterior de la intro navideña.
    static let legacyOffKeys = ["chaggu.xmas.off", "xmas_off"]

    static func seenKey(_ a: Announcement) -> String { "chaggu.ann.\(a.id).\(a.revision)" }

    static func dayKey(_ date: Date, calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// Apagado por la persona (acepta true, "1", "true", "YES").
    static func isOff(_ defaults: UserDefaults) -> Bool {
        ([offKey] + legacyOffKeys).contains { defaults.bool(forKey: $0) }
    }

    /// ¿Ya se vio según su frecuencia? `once`: alguna vez; `daily`: hoy (día local); `every_open`: nunca cuenta.
    static func alreadySeen(_ a: Announcement, now: Date, calendar: Calendar = .current, defaults: UserDefaults) -> Bool {
        guard let v = defaults.string(forKey: seenKey(a)) else { return false }
        switch a.frequency {
        case .once: return true
        case .daily: return v == dayKey(now, calendar: calendar)
        case .everyOpen: return false
        }
    }

    /// Se marca al empezar a mostrarlo (la fecha local de hoy).
    static func markSeen(_ a: Announcement, now: Date, calendar: Calendar = .current, defaults: UserDefaults) {
        defaults.set(dayKey(now, calendar: calendar), forKey: seenKey(a))
    }

    /// El primero que toca mostrar. `forcedId` (vista previa del panel, `-TCAnnouncement <id>`) lo muestra aunque ya
    /// se haya visto o esté apagado, si esta versión lo sabe mostrar.
    static func pick(_ list: [Announcement], now: Date, calendar: Calendar = .current, defaults: UserDefaults,
                     forcedId: String? = nil) -> Announcement? {
        if let forcedId { return list.first { $0.id == forcedId && $0.isDisplayable } }
        guard !isOff(defaults) else { return nil }
        return list.first { a in
            a.isDisplayable && a.isLive(at: now) && !alreadySeen(a, now: now, calendar: calendar, defaults: defaults)
        }
    }
}

/// Pide los comunicados vigentes (sin token: la ruta es pública) con 4 s de espera; si falla, la última respuesta
/// guardada filtrada por fechas. Sin nada, lista vacía.
enum AnnouncementsLoader {
    static let cacheKey = "chaggu.ann.cache"
    static let timeout: TimeInterval = 4

    static func activeURL(baseURL: URL, signedIn: Bool) -> URL {
        let base = baseURL.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        return URL(string: base + "/api/v1/announcements/active?platform=ios&signedIn=\(signedIn ? 1 : 0)")!
    }

    static func load(baseURL: URL, signedIn: Bool, session: URLSession? = nil, now: Date = Date(),
                     defaults: UserDefaults = .standard) async -> [Announcement] {
        var req = URLRequest(url: activeURL(baseURL: baseURL, signedIn: signedIn), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        let s = session ?? URLSession(configuration: {
            let c = URLSessionConfiguration.ephemeral
            c.timeoutIntervalForRequest = timeout
            c.timeoutIntervalForResource = timeout
            c.httpCookieStorage = nil
            c.httpShouldSetCookies = false
            return c
        }())
        if let (data, resp) = try? await s.data(for: req),
           (resp as? HTTPURLResponse)?.statusCode == 200, let list = Announcement.list(from: data) {
            defaults.set(data, forKey: cacheKey)
            return list
        }
        return cached(now: now, defaults: defaults)
    }

    /// La última respuesta guardada, solo lo vigente con la hora del dispositivo.
    static func cached(now: Date, defaults: UserDefaults) -> [Announcement] {
        guard let data = defaults.data(forKey: cacheKey), let list = Announcement.list(from: data) else { return [] }
        return list.filter { $0.isLive(at: now) }
    }
}
