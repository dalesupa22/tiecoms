import SwiftUI

/// Franja arriba de un chat con su reunión: la que está pasando o la que empieza en 45 minutos o menos, con «Unirse» si
/// tiene enlace. Se puede cerrar; la siguiente vuelve a salir.
struct MeetingStrip: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openURL) private var openURL
    let conversationId: String
    @State private var closed: Set<String> = []

    var body: some View {
        TimelineView(.everyMinute) { ctx in
            if let me = store.me?.id, let e = AgendaRules.strip(store.events.values, conversationId: conversationId, me: me, now: ctx.date), !closed.contains(e.id) {
                let live = AgendaRules.moment(e, ctx.date) == .live
                HStack(spacing: 10) {
                    Button { store.push(.event(e.id)) } label: {
                        HStack(spacing: 10) {
                            Image(systemName: CalendarGrid.isVideoLink(e.location) ? "video.fill" : "calendar")
                                .font(.subheadline.weight(.semibold)).foregroundStyle(Theme.accentText)
                                .symbolEffect(.pulse, options: .repeating, isActive: live)
                                .accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(e.title).font(.footnote.weight(.semibold)).foregroundStyle(Theme.textPrimary).lineLimit(1)
                                Text(L10n.countdown(e, now: ctx.date) ?? AgendaTime.time(e.start)).font(.caption).foregroundStyle(live ? Theme.accentText : Theme.textSecondary).lineLimit(1)
                            }
                            Spacer(minLength: 4)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("meeting.strip.open")
                    if AgendaTime.isURL(e.location), let u = URL(string: e.location?.trimmingCharacters(in: .whitespaces) ?? "") {
                        Button(L("call.join")) { Haptics.tap(); openURL(u) }
                            .primaryProminent().controlSize(.small)
                            .accessibilityIdentifier("meeting.strip.join")
                    }
                    Button { withAnimation(.easeOut(duration: 0.2)) { _ = closed.insert(e.id) } } label: {
                        Image(systemName: "xmark").font(.caption.weight(.semibold)).foregroundStyle(Theme.textSecondary)
                            .frame(width: 32, height: 36).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(L("common.close")).accessibilityIdentifier("meeting.strip.close")
                }
                .padding(.leading, 14).padding(.trailing, 6).padding(.vertical, 6)
                .background(Theme.orange.opacity(live ? 0.12 : 0.07))
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("meeting.strip")
            }
        }
    }
}

/// Arriba del calendario: lo que está en curso o sigue, y las invitaciones sin responder, para contestarlas ahí mismo.
struct AgendaTop: View {
    @Environment(AppStore.self) private var store

    /// Lo que se muestra, en orden y sin repetir: la que sigue y después las que esperan mi respuesta.
    static func cards(_ d: BootstrapDTO, _ all: [CalendarEventDTO], now: Date) -> [CalendarEventDTO] {
        let visible = Set(d.conversations.map(\.id))
        let events = all.filter { visible.contains($0.conversationId) }
        let next = AgendaRules.nextUp(events, me: d.me.id, now: now)
        return [next].compactMap { $0 } + AgendaRules.unanswered(events, me: d.me.id, now: now).filter { $0.id != next?.id }.prefix(8)
    }

    var body: some View {
        TimelineView(.everyMinute) { ctx in
            if let d = store.data {
                let cards = Self.cards(d, Array(store.events.values), now: ctx.date)
                if !cards.isEmpty {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(alignment: .top, spacing: 10) {
                            ForEach(cards) { e in
                                AgendaCard(d: d, event: e, now: ctx.date)
                                    .containerRelativeFrame(.horizontal) { w, _ in cards.count == 1 ? w : w * 0.86 }
                            }
                        }
                        .fixedSize(horizontal: false, vertical: true)
                        .scrollTargetLayout()
                    }
                    .scrollTargetBehavior(.viewAligned)
                    .contentMargins(.horizontal, 16, for: .scrollContent)
                    .padding(.bottom, 8)
                    .accessibilityIdentifier("agenda.top")
                }
            }
        }
        .task {
            _ = try? await store.loadEvents(from: Date().addingTimeInterval(-12 * 3600), to: Date().addingTimeInterval(60 * 86400))
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
    }
}

private struct AgendaCard: View {
    @Environment(AppStore.self) private var store
    @Environment(\.openURL) private var openURL
    let d: BootstrapDTO
    let event: CalendarEventDTO
    let now: Date
    @State private var busy = false

    var body: some View {
        let moment = AgendaRules.moment(event, now), pending = AgendaRules.rsvp(event, d.me.id) == .pending
        let isNext = moment == .live || !pending || AgendaRules.nextUp([event], me: d.me.id, now: now) != nil
        VStack(alignment: .leading, spacing: 8) {
            Button { store.push(.event(event.id)) } label: {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 6) {
                        if moment == .live { Circle().fill(Theme.accentText).frame(width: 7, height: 7).accessibilityHidden(true) }
                        Text(kicker(isNext: isNext)).font(.caption.weight(.semibold)).foregroundStyle(Theme.accentText).lineLimit(1)
                    }
                    Text(event.title).font(.headline).foregroundStyle(Theme.textPrimary).lineLimit(1)
                    Text(meta).font(.subheadline).foregroundStyle(Theme.textSecondary).lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            if AgendaRules.canJoin(event, now), AgendaTime.isURL(event.location), let u = URL(string: event.location?.trimmingCharacters(in: .whitespaces) ?? "") {
                Button { Haptics.tap(); openURL(u) } label: { Text(L("call.join")).font(.subheadline.weight(.semibold)).frame(maxWidth: .infinity) }
                    .primaryProminent().controlSize(.regular)
                    .accessibilityIdentifier("agenda.join.\(event.id)")
            } else if pending {
                HStack(spacing: 8) {
                    answer(.yes, primary: true)
                    answer(.maybe)
                    answer(.no)
                }
                .disabled(busy)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: 18, style: .continuous).fill(Theme.surface))
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(moment == .live ? Theme.accentText.opacity(0.45) : Theme.textSecondary.opacity(0.14)))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("agenda.card.\(event.id)")
    }

    private func kicker(isNext: Bool) -> String {
        guard isNext else { return L("cal.toAnswer") }
        let left = L10n.countdown(event, now: now)
        if AgendaRules.moment(event, now) == .live { return left ?? L("cal.now") }
        return [L("cal.nextUp"), left].compactMap { $0 }.joined(separator: " · ")
    }

    private var meta: String {
        let when = Calendar.current.isDate(event.start, inSameDayAs: now) ? "\(AgendaTime.time(event.start)) – \(AgendaTime.time(event.end))"
            : "\(AgendaTime.day(event.start)), \(AgendaTime.time(event.start))"
        return [when, store.meta(event.conversationId).map { Naming.title(d, $0) }].compactMap { $0 }.joined(separator: " · ")
    }

    private func answer(_ a: Rsvp, primary: Bool = false) -> some View {
        Button { reply(a) } label: {
            Text(L("cal.ans.\(a.rawValue)")).font(.subheadline.weight(.semibold)).lineLimit(1).minimumScaleFactor(0.8)
                .frame(maxWidth: .infinity, minHeight: 36)
                .foregroundStyle(primary ? Theme.onPrimary : Theme.textPrimary)
                .background(Capsule().fill(primary ? Theme.primaryFill : Theme.textSecondary.opacity(0.14)))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("agenda.answer.\(a.rawValue).\(event.id)")
    }

    private func reply(_ a: Rsvp) {
        Haptics.tap(); busy = true
        Task {
            do { _ = try await store.rsvp(event.id, a); store.show("\(event.title) · \(L("cal.said.\(a.rawValue)"))") }
            catch { store.show(L10n.errorText(error)) }
            busy = false
        }
    }
}
