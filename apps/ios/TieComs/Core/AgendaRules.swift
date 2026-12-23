import Foundation

/// Reglas de la agenda (CH125), iguales a las de la web (`agenda.ts`): qué sigue, cuánto falta, qué espera respuesta y
/// qué tengo en común con alguien. Puras y con pruebas.
enum AgendaRules {
    private static let hour: TimeInterval = 3600, day: TimeInterval = 86400

    static func byStart(_ a: CalendarEventDTO, _ b: CalendarEventDTO) -> Bool {
        a.start != b.start ? a.start < b.start : a.title < b.title
    }

    static func rsvp(_ e: CalendarEventDTO, _ userId: String) -> Rsvp? { e.invitees.first { $0.userId == userId }?.rsvp }

    /// `soon`: empieza en la próxima hora.
    enum Moment { case cancelled, past, live, soon, ahead }

    static func moment(_ e: CalendarEventDTO, _ now: Date = Date()) -> Moment {
        if e.isCancelled { return .cancelled }
        if e.end <= now { return .past }
        if e.start <= now { return .live }
        return e.start.timeIntervalSince(now) <= hour ? .soon : .ahead
    }

    static func isOpen(_ e: CalendarEventDTO, _ now: Date = Date()) -> Bool {
        switch moment(e, now) { case .live, .soon, .ahead: return true; case .past, .cancelled: return false }
    }

    /// Desde 10 minutos antes y hasta que termina se ofrece entrar.
    static func canJoin(_ e: CalendarEventDTO, _ now: Date = Date()) -> Bool {
        !e.isCancelled && e.start.timeIntervalSince(now) <= 600 && e.end > now
    }

    static func isAllDay(_ e: CalendarEventDTO) -> Bool { e.end.timeIntervalSince(e.start) >= day }

    /// Lo que falta, en la medida que sirve: minutos, horas o días de calendario. nil si ya pasó o se canceló.
    enum Countdown: Equatable { case now(minutesLeft: Int), minutes(Int), hours(Int), days(Int) }

    static func countdown(_ e: CalendarEventDTO, _ now: Date = Date(), calendar: Calendar = .current) -> Countdown? {
        switch moment(e, now) {
        case .past, .cancelled: return nil
        case .live: return .now(minutesLeft: max(1, Int((e.end.timeIntervalSince(now) / 60).rounded(.up))))
        case .soon, .ahead:
            let left = e.start.timeIntervalSince(now)
            if left < hour { return .minutes(max(1, Int((left / 60).rounded()))) }
            let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: e.start)).day ?? 0
            return days < 1 ? .hours(Int((left / hour).rounded())) : .days(days)
        }
    }

    /// La reunión que sigue: la que está pasando y, si no, la más cercana dentro de `within`. No cuentan las que dije que
    /// no ni las de todo el día.
    static func nextUp<S: Sequence>(_ events: S, me: String, now: Date = Date(), within: TimeInterval = 86400) -> CalendarEventDTO?
    where S.Element == CalendarEventDTO {
        let list = events.filter { e in
            let m = moment(e, now)
            guard m == .live || m == .soon || (m == .ahead && e.start.timeIntervalSince(now) <= within) else { return false }
            return rsvp(e, me) != .no && !isAllDay(e)
        }
        return list.min { a, b in
            let al = moment(a, now) == .live, bl = moment(b, now) == .live
            return al != bl ? al : byStart(a, b)
        }
    }

    /// La reunión que se avisa arriba de un chat: la que está pasando o la que empieza en 45 minutos o menos.
    static func strip<S: Sequence>(_ events: S, conversationId: String, me: String, now: Date = Date()) -> CalendarEventDTO?
    where S.Element == CalendarEventDTO {
        guard let e = nextUp(events.filter { $0.conversationId == conversationId }, me: me, now: now, within: 0) else { return nil }
        return moment(e, now) == .live || e.start.timeIntervalSince(now) <= 45 * 60 ? e : nil
    }

    /// Invitaciones que siguen sin mi respuesta, la más próxima primero.
    static func unanswered<S: Sequence>(_ events: S, me: String, now: Date = Date()) -> [CalendarEventDTO] where S.Element == CalendarEventDTO {
        events.filter { rsvp($0, me) == .pending && isOpen($0, now) }.sorted(by: byStart)
    }

    // MARK: En común con una persona

    /// Reuniones donde estamos los dos: las que vienen, de la más próxima a la más lejana, y las últimas que pasaron.
    static func meetings<S: Sequence>(_ events: S, me: String, with other: String, now: Date = Date()) -> (next: [CalendarEventDTO], past: [CalendarEventDTO])
    where S.Element == CalendarEventDTO {
        let both = events.filter { e in
            !e.isCancelled && [me, other].allSatisfy { id in
                e.organizerId == id || e.invitees.contains { $0.userId == id && ($0.rsvp != .no || e.end > now) }
            }
        }
        return (both.filter { $0.end > now }.sorted(by: byStart), both.filter { $0.end <= now }.sorted { byStart($1, $0) })
    }

    /// Tareas abiertas entre los dos: lo que tiene la persona, y lo que me toca a mí y me lo pidió o lo creó ella.
    static func tasks<S: Sequence>(_ issues: S, me: String, with other: String) -> (mine: [IssueDTO], theirs: [IssueDTO]) where S.Element == IssueDTO {
        let open = issues.filter { !$0.status.closed && $0.conversationId != nil }
        return (open.filter { i in i.assignedIds.contains(me) && !i.assignedIds.contains(other) && (i.createdBy == other || i.requestedBy == other) }.sorted(by: byDue),
                open.filter { $0.assignedIds.contains(other) }.sorted(by: byDue))
    }

    // MARK: En común con una empresa

    /// Su gente y los grupos que son de ella. En uno de varias empresas cuenta solo aquello donde está su gente.
    struct Reach: Equatable { var people: Set<String> = []; var groups: Set<String> = [] }

    /// Reuniones con una empresa: las de sus grupos y las que organiza o a las que va alguien de allá.
    static func meetings<S: Sequence>(_ events: S, reach: Reach, now: Date = Date()) -> (next: [CalendarEventDTO], past: [CalendarEventDTO])
    where S.Element == CalendarEventDTO {
        let list = events.filter { e in
            !e.isCancelled && (reach.groups.contains(e.conversationId) || reach.people.contains(e.organizerId)
                || e.invitees.contains { $0.rsvp != .no && reach.people.contains($0.userId) })
        }
        return (list.filter { $0.end > now }.sorted(by: byStart), list.filter { $0.end <= now }.sorted { byStart($1, $0) })
    }

    /// Tareas abiertas con una empresa: lo que me toca, lo que le toca a su gente y lo demás. Una subtarea sale solo si la
    /// principal no está.
    static func tasks<S: Sequence>(_ issues: S, me: String, reach: Reach) -> (mine: [IssueDTO], theirs: [IssueDTO], rest: [IssueDTO]) where S.Element == IssueDTO {
        let open = issues.filter { i in
            guard !i.status.closed, let c = i.conversationId else { return false }
            return reach.groups.contains(c) || (i.assignedIds + [i.createdBy, i.requestedBy].compactMap { $0 }).contains { reach.people.contains($0) }
        }
        let here = Set(open.map(\.id)), list = open.filter { i in !(i.parentIssueId.map(here.contains) ?? false) }.sorted(by: byDue)
        var mine: [IssueDTO] = [], theirs: [IssueDTO] = [], rest: [IssueDTO] = []
        for i in list {
            if i.assignedIds.contains(me) { mine.append(i) } else if i.assignedIds.contains(where: reach.people.contains) { theirs.append(i) } else { rest.append(i) }
        }
        return (mine, theirs, rest)
    }

    static func byDue(_ a: IssueDTO, _ b: IssueDTO) -> Bool {
        let x = a.dueDate ?? "9", y = b.dueDate ?? "9"
        return x != y ? x < y : a.updatedAt > b.updatedAt
    }

    /// Grupos donde estamos los dos (sin hilos ni sidechats), el más activo primero.
    static func groups(_ d: BootstrapDTO, with other: String) -> [ConversationDTO] {
        guard other != d.me.id else { return [] }
        return d.conversations.filter { $0.kind != .direct && $0.parentId == nil && $0.memberIds.contains(other) && $0.memberIds.contains(d.me.id) }
            .sorted { ($0.lastMessageAt ?? "") > ($1.lastMessageAt ?? "") }
    }
}

/// Lo que falta, en palabras: «En curso · termina en 12 min», «En 20 min», «Mañana», «En 3 días».
extension L10n {
    static func countdown(_ e: CalendarEventDTO, now: Date = Date()) -> String? {
        switch AgendaRules.countdown(e, now) {
        case .none: return nil
        case .now(let n):
            if AgendaRules.isAllDay(e) { return nil }
            return n < 60 ? "\(L("cal.now")) · \(L("cal.endsIn", ["n": n]))" : L("cal.now")
        case .minutes(let n): return L("cal.inMin", ["n": n])
        case .hours(let n): return L("cal.inHour", ["n": n])
        case .days(let n): return n == 1 ? L("issue.dTomorrow") : L("cal.inDays", ["n": n])
        }
    }
}
