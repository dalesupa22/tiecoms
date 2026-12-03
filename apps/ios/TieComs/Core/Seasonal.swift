import Foundation

/// CH102 Temporada navideña (1 dic – 6 ene, calendario local): al abrir chaggu sale una intro de ~6 s, como la web
/// (apps/web/src/seasonal.tsx). Sale como mucho una vez al día por dispositivo («chaggu.xmas.seen» = la fecha de hoy)
/// y no sale si «chaggu.xmas.off» está prendido (aún no hay ajuste en la interfaz).
enum Seasonal {
    static let seenKey = "chaggu.xmas.seen"
    static let offKey = "chaggu.xmas.off"

    /// ¿Es temporada? Del 1 de diciembre al 6 de enero, ambos incluidos.
    static func isChristmasSeason(_ date: Date = Date(), calendar: Calendar = .current) -> Bool {
        let c = calendar.dateComponents([.month, .day], from: date)
        guard let m = c.month, let d = c.day else { return false }
        return (m == 12 && d >= 1) || (m == 1 && d <= 6)
    }

    /// Fecha local «yyyy-MM-dd» (la clave del «ya la vio hoy»).
    static func dayKey(_ date: Date, calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// ¿Toca la intro hoy? Solo en temporada, si no está apagada y si este dispositivo no la vio hoy.
    static func shouldShowIntro(_ date: Date = Date(), calendar: Calendar = .current, defaults: UserDefaults = .standard) -> Bool {
        guard isChristmasSeason(date, calendar: calendar), !defaults.bool(forKey: offKey) else { return false }
        return defaults.string(forKey: seenKey) != dayKey(date, calendar: calendar)
    }

    /// Decide y, si toca, la marca como vista hoy (la siguiente apertura del día ya no la muestra).
    static func takeIntro(_ date: Date = Date(), calendar: Calendar = .current, defaults: UserDefaults = .standard) -> Bool {
        guard shouldShowIntro(date, calendar: calendar, defaults: defaults) else { return false }
        defaults.set(dayKey(date, calendar: calendar), forKey: seenKey)
        return true
    }
}
