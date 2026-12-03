import XCTest
import WebKit
@testable import TieComs

/// CH102 Comunicados (docs/COMUNICADOS.md): elección, frecuencia por id+revisión, apagado, respaldo en caché,
/// parámetros de la escena navideña con sus valores por defecto y reglas del WebView de los `html`.
final class AnnouncementsTests: XCTestCase {
    private var defaults: UserDefaults!
    private let suite = "AnnouncementsTests"
    private let cal: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "America/Bogota")!
        return c
    }()

    override func setUp() {
        UserDefaults().removePersistentDomain(forName: suite)
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() {
        UserDefaults().removePersistentDomain(forName: suite)
        ControlledURLProtocol.handler = nil
    }

    private func at(_ m: Int, _ d: Int, _ h: Int = 9, year: Int = 2026) -> Date {
        cal.date(from: DateComponents(year: year, month: m, day: d, hour: h))!
    }

    private func ann(_ id: String, kind: String = "scene", scene: String? = "christmas", frequency: String = "daily",
                     revision: Int = 1, params: [String: Any] = [:], frameUrl: String? = nil,
                     starts: String = "2026-12-01T05:00:00Z", ends: String = "2027-01-07T05:00:00Z") -> [String: Any] {
        ["id": id, "revision": revision, "kind": kind, "scene": scene as Any? ?? NSNull(), "params": params,
         "frameUrl": frameUrl as Any? ?? NSNull(), "frequency": frequency, "startsAt": starts, "endsAt": ends,
         "priority": 0, "signedOut": false]
    }

    private func list(_ items: [[String: Any]]) throws -> [Announcement] {
        try XCTUnwrap(Announcement.list(from: JSONSerialization.data(withJSONObject: ["announcements": items])))
    }

    // MARK: Elección

    func testPicksTheFirstItCanShowAndSkipsUnknownScenes() throws {
        let l = try list([
            ann("nuevo", scene: "newyear"),                                   // escena que esta versión no conoce
            ann("roto", kind: "html", scene: nil, frameUrl: nil),             // html sin página
            ann("raro", kind: "video", scene: nil),                           // tipo desconocido
            ann("xmas"),
            ann("aviso", kind: "html", scene: nil, frameUrl: "/api/v1/announcements/aviso/frame?r=1"),
        ])
        XCTAssertEqual(AnnouncementPicker.pick(l, now: at(12, 24), calendar: cal, defaults: defaults)?.id, "xmas")
        let html = try list([ann("aviso", kind: "html", scene: nil, frameUrl: "/api/v1/announcements/aviso/frame?r=1")])
        XCTAssertEqual(AnnouncementPicker.pick(html, now: at(12, 24), calendar: cal, defaults: defaults)?.kind, .html)
        XCTAssertNil(AnnouncementPicker.pick([], now: at(12, 24), calendar: cal, defaults: defaults), "sin nada no se muestra nada")
    }

    func testDailyOnceAndEveryOpenPerIdAndRevision() throws {
        let morning = at(12, 2, 8), night = at(12, 2, 22), tomorrow = at(12, 3, 8)
        func takes(_ a: Announcement, _ now: Date) -> Bool {
            guard AnnouncementPicker.pick([a], now: now, calendar: cal, defaults: defaults) != nil else { return false }
            AnnouncementPicker.markSeen(a, now: now, calendar: cal, defaults: defaults)
            return true
        }
        let daily = try list([ann("d", frequency: "daily")])[0]
        XCTAssertEqual(AnnouncementPicker.seenKey(daily), "chaggu.ann.d.1")
        XCTAssertTrue(takes(daily, morning))
        XCTAssertEqual(defaults.string(forKey: "chaggu.ann.d.1"), "2026-12-02")
        XCTAssertFalse(takes(daily, night), "daily: una vez por día local")
        XCTAssertTrue(takes(daily, tomorrow), "al día siguiente sí")

        let once = try list([ann("o", frequency: "once")])[0]
        XCTAssertTrue(takes(once, morning))
        XCTAssertFalse(takes(once, tomorrow), "once: una sola vez")
        let onceRev2 = try list([ann("o", frequency: "once", revision: 2)])[0]
        XCTAssertTrue(takes(onceRev2, tomorrow), "el panel subió la revisión: se vuelve a mostrar")

        let every = try list([ann("e", frequency: "every_open")])[0]
        XCTAssertTrue(takes(every, morning))
        XCTAssertTrue(takes(every, morning), "every_open: cada vez que se abre")

        let unknown = try list([ann("u", frequency: "hourly")])[0]
        XCTAssertEqual(unknown.frequency, .daily, "frecuencia desconocida = una vez al día")
    }

    func testOffSwitchesIncludingTheOldChristmasOneAndForcedPreview() throws {
        let l = try list([ann("xmas")])
        for key in ["chaggu.ann.off", "chaggu.xmas.off", "xmas_off"] {
            defaults.removePersistentDomain(forName: suite)
            defaults.set("1", forKey: key)
            XCTAssertNil(AnnouncementPicker.pick(l, now: at(12, 24), calendar: cal, defaults: defaults), key)
            XCTAssertEqual(AnnouncementPicker.pick(l, now: at(12, 24), calendar: cal, defaults: defaults, forcedId: "xmas")?.id, "xmas",
                           "la vista previa del panel se ve aunque esté apagado")
        }
        defaults.removePersistentDomain(forName: suite)
        let a = l[0]
        AnnouncementPicker.markSeen(a, now: at(12, 24), calendar: cal, defaults: defaults)
        XCTAssertNil(AnnouncementPicker.pick(l, now: at(12, 24, 20), calendar: cal, defaults: defaults))
        XCTAssertNotNil(AnnouncementPicker.pick(l, now: at(12, 24, 20), calendar: cal, defaults: defaults, forcedId: "xmas"), "forzado: aunque ya se vio")
        XCTAssertNil(AnnouncementPicker.pick(l, now: at(12, 24), calendar: cal, defaults: defaults, forcedId: "otro"))
    }

    func testDatesFilterWithTheDeviceClock() throws {
        let a = try list([ann("xmas")])[0] // 1 dic 00:00 – 7 ene 00:00 en Bogotá
        XCTAssertFalse(a.isLive(at: at(11, 30, 23)))
        XCTAssertTrue(a.isLive(at: at(12, 1, 0)))
        XCTAssertTrue(a.isLive(at: at(1, 6, 23, year: 2027)))
        XCTAssertFalse(a.isLive(at: at(1, 7, 0, year: 2027)))
        XCTAssertNil(AnnouncementPicker.pick([a], now: at(1, 8, year: 2027), calendar: cal, defaults: defaults))
    }

    // MARK: Carga y caché

    func testLoadsFromTheServerAndFallsBackToTheCacheFilteredByDates() async throws {
        let cfg = URLSessionConfiguration.ephemeral
        cfg.protocolClasses = [ControlledURLProtocol.self]
        let session = URLSession(configuration: cfg)
        let base = URL(string: "https://synthetic.invalid")!
        var asked: URL?
        let body = try JSONSerialization.data(withJSONObject: ["announcements": [ann("xmas"), ann("viejo", ends: "2026-12-10T05:00:00Z")]])
        ControlledURLProtocol.handler = { req in asked = req.request.url; req.respond(String(decoding: body, as: UTF8.self)) }
        let fresh = await AnnouncementsLoader.load(baseURL: base, signedIn: true, session: session, now: at(12, 24), defaults: defaults)
        XCTAssertEqual(fresh.map(\.id), ["xmas", "viejo"])
        XCTAssertEqual(asked?.absoluteString, "https://synthetic.invalid/api/v1/announcements/active?platform=ios&signedIn=1")

        ControlledURLProtocol.handler = { req in req.respond(503, #"{"error":{"code":"down","message":"x"}}"#) }
        let offline = await AnnouncementsLoader.load(baseURL: base, signedIn: false, session: session, now: at(12, 24), defaults: defaults)
        XCTAssertEqual(offline.map(\.id), ["xmas"], "sin red: lo guardado, solo lo vigente")
        XCTAssertEqual(AnnouncementsLoader.activeURL(baseURL: base, signedIn: false).query, "platform=ios&signedIn=0")

        defaults.removeObject(forKey: AnnouncementsLoader.cacheKey)
        let nothing = await AnnouncementsLoader.load(baseURL: base, signedIn: false, session: session, now: at(12, 24), defaults: defaults)
        XCTAssertTrue(nothing.isEmpty, "sin red y sin caché: nada")
    }

    // MARK: Parámetros

    func testChristmasParamsDefaultsEqualTheBuiltInScene() throws {
        let missing = try list([ann("xmas")])[0].christmas
        XCTAssertEqual(missing, ChristmasParams.defaults)
        let d = ChristmasParams.defaults
        XCTAssertEqual(d.title.text("es"), "Feliz Navidad")
        XCTAssertEqual(d.title.text("en"), "Merry Christmas")
        XCTAssertEqual(d.subtitle.text("en"), "from all of us at chaggu ✨")
        XCTAssertEqual(d.durationMs, 6200)
        XCTAssertEqual(d.sky, ["#1d3b6b", "#0f2347", "#08142b"])
        XCTAssertEqual([d.stars, d.snow, d.penguins], [46, 60, 3])
        XCTAssertTrue(d.moon && d.sleigh)
        XCTAssertEqual(ChristmasParams(json: nil), d)
    }

    func testChristmasParamsReadWhatTheServerSendsAndClampOrIgnoreBadValues() {
        let p = ChristmasParams(json: [
            "title": ["es": "¡Felices fiestas!", "en": ""],
            "subtitle": ["es": "equipo chaggu", "en": "team chaggu"],
            "durationMs": 9000, "sky": ["#000000", "#111111", "#222222"],
            "stars": 10, "snow": 0, "moon": false, "sleigh": false, "penguins": 1,
        ])
        XCTAssertEqual(p.title.text("en"), "¡Felices fiestas!", "en vacío usa el es")
        XCTAssertEqual(p.subtitle.text("en"), "team chaggu")
        XCTAssertEqual(p.durationMs, 9000)
        XCTAssertEqual(p.sky, ["#000000", "#111111", "#222222"])
        XCTAssertEqual([p.stars, p.snow, p.penguins], [10, 0, 1])
        XCTAssertFalse(p.moon || p.sleigh)

        let bad = ChristmasParams(json: ["durationMs": 99_999, "stars": -4, "snow": 500, "penguins": 7, "moon": 1,
                                         "sky": ["red", "#111111", "#222222"], "title": "no es objeto", "subtitle": ["es": "  "]])
        XCTAssertEqual(bad.durationMs, 20000)
        XCTAssertEqual([bad.stars, bad.snow, bad.penguins], [0, 150, 3])
        XCTAssertTrue(bad.moon, "un número no es booleano: queda el valor por defecto")
        XCTAssertEqual(bad.sky, ChristmasParams.defaults.sky)
        XCTAssertEqual(bad.title, ChristmasParams.defaults.title)
        XCTAssertEqual(bad.subtitle, ChristmasParams.defaults.subtitle, "sin texto en es: el de siempre")
        XCTAssertEqual(ChristmasParams(json: ["durationMs": 100]).durationMs, 2500)
    }

    // MARK: HTML

    func testFrameURLAndNavigationRules() throws {
        let base = URL(string: "https://app.chaggu.com/")!
        let url = try XCTUnwrap(AnnouncementWebView.frameURL(baseURL: base, frameUrl: "/api/v1/announcements/a1/frame?r=2", lang: "en", dark: true, reducedMotion: false))
        XCTAssertEqual(url.absoluteString, "https://app.chaggu.com/api/v1/announcements/a1/frame?r=2#lang=en&platform=ios&theme=dark&reducedMotion=0")
        XCTAssertEqual(AnnouncementWebView.frameURL(baseURL: base, frameUrl: "/x", lang: "fr", dark: false, reducedMotion: true)?.fragment,
                       "lang=es&platform=ios&theme=light&reducedMotion=1")

        var opened: [URL] = []
        func decide(_ s: String?, main: Bool = true, link: Bool = false) -> WKNavigationActionPolicy {
            AnnouncementNavigation.decide(initial: url, target: s.flatMap(URL.init(string:)), mainFrame: main, userLink: link) { opened.append($0) }
        }
        XCTAssertEqual(decide(url.absoluteString), .allow, "la URL inicial")
        XCTAssertEqual(decide("https://app.chaggu.com/api/v1/announcements/a1/frame?r=2#otra"), .allow, "solo cambia el #")
        XCTAssertEqual(decide("https://app.chaggu.com/api/v1/me"), .cancel, "otra ruta del API, no")
        XCTAssertEqual(decide("file:///etc/hosts"), .cancel)
        XCTAssertEqual(decide("https://chaggu.com/novedades", link: true), .cancel)
        XCTAssertEqual(opened.map(\.absoluteString), ["https://chaggu.com/novedades"], "el enlace https va a Safari")
        XCTAssertEqual(decide("http://inseguro.example", link: true), .cancel)
        XCTAssertEqual(opened.count, 1, "http no se abre")
        XCTAssertEqual(decide("about:blank", main: false), .allow, "marco interno vacío")
        XCTAssertEqual(decide(nil), .cancel)
    }

    // MARK: Dibujo (antes en SeasonalTests)

    func testDrawingHelpersMatchTheWeb() {
        XCTAssertEqual(XmasScene.bezier(0, 0.35, 0.05, 0.4, 1), 0)
        XCTAssertEqual(XmasScene.bezier(1, 0.35, 0.05, 0.4, 1), 1)
        XCTAssertEqual(XmasScene.bezier(0.5, 0.25, 0.25, 0.75, 0.75), 0.5, accuracy: 0.001, "curva lineal")
        XCTAssertEqual(XmasScene.swing(1, 1), 1, accuracy: 1e-9)
        let hills = SVGPath.parse("M0 70 Q 150 20 300 60 T 600 55 T 900 50 T 1200 60 V120 H0Z").boundingRect
        XCTAssertEqual(hills.maxX, 1200, accuracy: 0.5)
        XCTAssertEqual(hills.maxY, 120, accuracy: 0.5)
    }
}
