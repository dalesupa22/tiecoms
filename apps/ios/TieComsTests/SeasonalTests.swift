import XCTest
@testable import TieComs

/// CH102 Intro navideña: temporada del 1 dic al 6 ene (calendario local) y como mucho una vez al día por dispositivo.
final class SeasonalTests: XCTestCase {
    private var defaults: UserDefaults!
    private let suite = "SeasonalTests"
    private var cal: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "America/Bogota")!
        return c
    }()

    override func setUp() {
        UserDefaults().removePersistentDomain(forName: suite)
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() { UserDefaults().removePersistentDomain(forName: suite) }

    private func day(_ y: Int, _ m: Int, _ d: Int, _ h: Int = 9) -> Date {
        cal.date(from: DateComponents(year: y, month: m, day: d, hour: h))!
    }

    func testSeasonBoundaries() {
        XCTAssertFalse(Seasonal.isChristmasSeason(day(2026, 11, 30, 23), calendar: cal), "30 nov: aún no")
        XCTAssertTrue(Seasonal.isChristmasSeason(day(2026, 12, 1, 0), calendar: cal), "1 dic: empieza")
        XCTAssertTrue(Seasonal.isChristmasSeason(day(2026, 12, 25), calendar: cal))
        XCTAssertTrue(Seasonal.isChristmasSeason(day(2027, 1, 1), calendar: cal))
        XCTAssertTrue(Seasonal.isChristmasSeason(day(2027, 1, 6, 23), calendar: cal), "6 ene: último día")
        XCTAssertFalse(Seasonal.isChristmasSeason(day(2027, 1, 7, 0), calendar: cal), "7 ene: terminó")
        XCTAssertFalse(Seasonal.isChristmasSeason(day(2026, 7, 15), calendar: cal))
    }

    func testOncePerDayPerDevice() {
        let morning = day(2026, 12, 2, 8), night = day(2026, 12, 2, 22), tomorrow = day(2026, 12, 3, 8)
        XCTAssertTrue(Seasonal.takeIntro(morning, calendar: cal, defaults: defaults), "primera apertura del día")
        XCTAssertEqual(defaults.string(forKey: Seasonal.seenKey), "2026-12-02")
        XCTAssertFalse(Seasonal.takeIntro(night, calendar: cal, defaults: defaults), "el mismo día ya no")
        XCTAssertTrue(Seasonal.takeIntro(tomorrow, calendar: cal, defaults: defaults), "al día siguiente, otra vez")
        XCTAssertFalse(Seasonal.takeIntro(day(2026, 11, 30), calendar: cal, defaults: defaults), "fuera de temporada nunca")
        XCTAssertEqual(defaults.string(forKey: Seasonal.seenKey), "2026-12-03", "fuera de temporada no marca nada")
    }

    func testCanBeTurnedOff() {
        defaults.set("1", forKey: Seasonal.offKey) // como la web: "1" = apagada
        XCTAssertFalse(Seasonal.shouldShowIntro(day(2026, 12, 24), calendar: cal, defaults: defaults))
        defaults.set(false, forKey: Seasonal.offKey)
        XCTAssertTrue(Seasonal.shouldShowIntro(day(2026, 12, 24), calendar: cal, defaults: defaults))
    }

    func testDrawingHelpersMatchTheWeb() {
        XCTAssertEqual(XmasScene.bezier(0, 0.35, 0.05, 0.4, 1), 0)
        XCTAssertEqual(XmasScene.bezier(1, 0.35, 0.05, 0.4, 1), 1)
        XCTAssertEqual(XmasScene.bezier(0.5, 0.25, 0.25, 0.75, 0.75), 0.5, accuracy: 0.001, "curva lineal")
        XCTAssertEqual(XmasScene.swing(0, 1), 0, accuracy: 1e-9)
        XCTAssertEqual(XmasScene.swing(1, 1), 1, accuracy: 1e-9)
        XCTAssertEqual(XmasScene.swing(2, 1), 0, accuracy: 1e-9)
        let hills = SVGPath.parse("M0 70 Q 150 20 300 60 T 600 55 T 900 50 T 1200 60 V120 H0Z").boundingRect
        XCTAssertEqual(hills.maxX, 1200, accuracy: 0.5)
        XCTAssertEqual(hills.maxY, 120, accuracy: 0.5)
        let leg = SVGPath.parse("M10 30 l-4 12 M18 31 l-1 12").boundingRect
        XCTAssertEqual(leg.minX, 6, accuracy: 0.01)
        XCTAssertEqual(leg.maxY, 43, accuracy: 0.01)
    }
}
