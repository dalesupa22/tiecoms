import XCTest
@testable import TieComs

private func dec<T: Decodable>(_ t: T.Type, _ s: String) throws -> T { try JSONDecoder().decode(T.self, from: Data(s.utf8)) }

/// CH125: rol en el grupo, participantes por empresa y reglas de la agenda (las mismas de la web).
final class CH125Tests: XCTestCase {
    // MARK: Rol

    func testRoleIsCleanedLikeTheServer() {
        XCTAssertNil(MemberTags.clean(nil))
        XCTAssertNil(MemberTags.clean("  \n "))
        XCTAssertNil(MemberTags.clean("\u{200B}\u{202E}"), "solo marcas invisibles = sin rol")
        XCTAssertEqual(MemberTags.clean("  Líder\n de\tproyecto "), "Líder de proyecto")
        XCTAssertEqual(MemberTags.clean("Cuentas\u{2028}por\u{0007}pagar"), "Cuentas por pagar")
        XCTAssertEqual(MemberTags.clean("\u{202E}Dise\u{200B}ño\u{FEFF}"), "Diseño")
        XCTAssertEqual(MemberTags.clean("n\u{0303}"), "ñ", "NFC, como lo guarda el servidor")
        XCTAssertEqual(MemberTags.clean(String(repeating: "a", count: 60))?.count, 40)
        XCTAssertEqual(MemberTags.clean(String(repeating: "a", count: 39) + " bcd"), String(repeating: "a", count: 39), "sin espacio colgando al cortar")
    }

    private func boot(manage: Bool = true, tags: String = #""memberTags":{"me":"Compras","bob":"Líder de obra"},"#) throws -> BootstrapDTO {
        try dec(BootstrapDTO.self, """
        {"contract":"2026-09-25","serverTime":"","me":{"id":"me","name":"Ana","kind":"human","primaryOrgId":"oA"},
         "organizations":[{"id":"oB","name":"Beta"},{"id":"oA","name":"Alfa","myRole":"owner"},{"id":"oC","name":"Casa"}],"workspaces":[],
         "conversations":[
          {"id":"g","kind":"group","name":"Obra","canManage":\(manage),"canPost":true,\(tags)"adminIds":["zoe"],"createdBy":"zoe","memberIds":["bot","dan","zoe","bob","eli","me","cam"],"lastMessageAt":"2026-12-01T00:00:00Z"},
          {"id":"h","kind":"multi","name":"Café","memberIds":["me","bob"],"lastMessageAt":"2026-12-05T00:00:00Z"},
          {"id":"t","kind":"group","name":"Hilo","parentId":"g","deriveKind":"same","memberIds":["me","bob"],"lastMessageAt":"2026-12-06T00:00:00Z"},
          {"id":"d","kind":"direct","memberIds":["me","bob"],"memberTags":{},"lastMessageAt":"2026-12-07T00:00:00Z"}],
         "people":[{"id":"me","name":"Ana","kind":"human","orgId":"oA"},{"id":"zoe","name":"Zoe","kind":"human","orgId":"oA"},{"id":"cam","name":"Camilo","kind":"human","orgId":"oA","title":"Contador"},
                   {"id":"bob","name":"Bob","kind":"human","orgId":"oB","title":"Ingeniería","area":"Obra"},{"id":"eli","name":"Élida","kind":"human","orgId":"oB"},
                   {"id":"dan","name":"Dan","kind":"human","guest":true},{"id":"bot","name":"Avisos","kind":"agent","orgId":"oA"}]}
        """)
    }

    func testWhoMayChangeARole() throws {
        let admin = try boot(), member = try boot(manage: false), old = try boot(tags: "")
        let g = { (d: BootstrapDTO, id: String) in d.conversations.first { $0.id == id } }
        XCTAssertTrue(MemberTags.canEdit(g(admin, "g"), userId: "bob", me: "me"), "quien administra, el de cualquiera")
        XCTAssertTrue(MemberTags.canEdit(g(member, "g"), userId: "me", me: "me"), "el propio siempre")
        XCTAssertFalse(MemberTags.canEdit(g(member, "g"), userId: "bob", me: "me"))
        XCTAssertFalse(MemberTags.canEdit(g(admin, "g"), userId: "fuera", me: "me"), "solo de quien está en el grupo")
        XCTAssertFalse(MemberTags.canEdit(g(admin, "d"), userId: "me", me: "me"), "en un directo no hay roles")
        XCTAssertFalse(MemberTags.canEdit(g(old, "g"), userId: "me", me: "me"), "servidor anterior: no se ofrece")
        XCTAssertEqual(MemberTags.of(g(admin, "g"), "bob"), "Líder de obra")
        XCTAssertNil(MemberTags.of(g(old, "g"), "bob"))
    }

    func testRoleIdeasComeFromTheProfileFirst() throws {
        let p = try XCTUnwrap(try boot().people.first { $0.id == "bob" })
        XCTAssertEqual(MemberTags.ideas(p, common: "Soporte|Obra|Diseño|Finanzas|Legal", current: "Soporte"), ["Ingeniería", "Obra", "Diseño", "Finanzas", "Legal"])
    }

    func testMembersAreGroupedByCompanyWithMineFirst() throws {
        let d = try boot(), c = try XCTUnwrap(d.conversations.first)
        let s = GroupMembers.sections(d, c)
        XCTAssertEqual(s.map { $0.org?.name }, ["Alfa", "Beta", nil])
        XCTAssertEqual(s[0].people.map(\.id), ["me", "zoe", "cam", "bot"], "yo, quien administra, los demás y el bot al final")
        XCTAssertEqual(s[1].people.map(\.id), ["bob", "eli"])
        XCTAssertEqual(s[2].people.map(\.id), ["dan"])
    }

    func testMembersAreFoundByRoleTitleOrCompanyWithoutAccents() throws {
        let d = try boot(), c = try XCTUnwrap(d.conversations.first)
        let find = { (q: String) in GroupMembers.sections(d, c, query: q).flatMap(\.people).map(\.id) }
        XCTAssertEqual(find("lider"), ["bob"])
        XCTAssertEqual(find("elida"), ["eli"])
        XCTAssertEqual(find("contador"), ["cam"])
        XCTAssertEqual(find("beta bob"), ["bob"], "todas las palabras")
        XCTAssertEqual(find("nadie"), [])
    }

    func testMembersChangedUpdatesRolesAndAnOldServerKeepsThem() throws {
        let new = try dec(ConversationEvent.self, #"{"type":"members.changed","conversationId":"g","eventSeq":3,"memberIds":["me"],"memberTags":{"me":"Compras"}}"#)
        XCTAssertEqual(new, .membersChanged(conversationId: "g", eventSeq: 3, memberIds: ["me"], memberTags: ["me": "Compras"]))
        let old = try dec(ConversationEvent.self, #"{"type":"members.changed","conversationId":"g","eventSeq":3,"memberIds":["me"]}"#)
        XCTAssertEqual(old, .membersChanged(conversationId: "g", eventSeq: 3, memberIds: ["me"]))
    }

    // MARK: Agenda

    private let now = ISODate.parse("2026-12-22T15:00:00.000Z")!
    private func event(_ id: String, _ from: Double, _ to: Double, conv: String = "g", by: String = "zoe", _ who: [String: String] = ["me": "yes", "bob": "yes"],
                       cancelled: Bool = false) throws -> CalendarEventDTO {
        let inv = who.sorted { $0.key < $1.key }.map { #"{"userId":"\#($0.key)","rsvp":"\#($0.value)"}"# }.joined(separator: ",")
        return try dec(CalendarEventDTO.self, """
        {"id":"\(id)","conversationId":"\(conv)","title":"\(id)","organizerId":"\(by)","timezone":"UTC","updatedAt":"",
         "startsAt":"\(ISODate.string(now.addingTimeInterval(from * 60)))","endsAt":"\(ISODate.string(now.addingTimeInterval(to * 60)))",
         "cancelledAt":\(cancelled ? "\"2026-12-20T00:00:00Z\"" : "null"),"invitees":[\(inv)]}
        """)
    }

    func testMomentsAndJoinWindow() throws {
        XCTAssertEqual(AgendaRules.moment(try event("a", -30, 30), now), .live)
        XCTAssertEqual(AgendaRules.moment(try event("a", 60, 90), now), .soon)
        XCTAssertEqual(AgendaRules.moment(try event("a", 61, 90), now), .ahead)
        XCTAssertEqual(AgendaRules.moment(try event("a", -60, 0), now), .past, "termina justo ahora")
        XCTAssertEqual(AgendaRules.moment(try event("a", -30, 30, cancelled: true), now), .cancelled)
        XCTAssertTrue(AgendaRules.canJoin(try event("a", 10, 40), now))
        XCTAssertFalse(AgendaRules.canJoin(try event("a", 11, 40), now))
        XCTAssertFalse(AgendaRules.canJoin(try event("a", -60, 0), now))
    }

    func testCountdownUsesTheUnitThatHelps() throws {
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "America/Bogota")! // 10:00 del 22
        let left = { (e: CalendarEventDTO) in AgendaRules.countdown(e, self.now, calendar: cal) }
        XCTAssertEqual(left(try event("a", -30, 12)), .now(minutesLeft: 12))
        XCTAssertEqual(left(try event("a", 20, 60)), .minutes(20))
        XCTAssertEqual(left(try event("a", 180, 240)), .hours(3))
        XCTAssertEqual(left(try event("a", 15 * 60, 16 * 60)), .days(1), "mañana a la 1 a. m. es mañana, no «en 15 h»")
        XCTAssertEqual(left(try event("a", 3 * 1440, 3 * 1440 + 30)), .days(3))
        XCTAssertNil(left(try event("a", -60, -30)))
    }

    func testNextUpPrefersWhatIsHappeningAndSkipsWhatIDeclined() throws {
        let live = try event("viva", -10, 20), soon = try event("pronto", 5, 30), no = try event("no", 1, 30, ["me": "no"])
        let all = try event("todo el día", -60, 1440), far = try event("lejos", 25 * 60, 26 * 60)
        XCTAssertEqual(AgendaRules.nextUp([soon, no, all, live, far], me: "me", now: now)?.id, "viva")
        XCTAssertEqual(AgendaRules.nextUp([far, soon, no], me: "me", now: now)?.id, "pronto")
        XCTAssertNil(AgendaRules.nextUp([far, no, all], me: "me", now: now), "a más de 24 horas no se anuncia")
    }

    func testChatStripOnlyShowsThisChatAndFromFortyFiveMinutesBefore() throws {
        let other = try event("otra", 5, 30, conv: "h"), early = try event("temprano", 46, 90), near = try event("cerca", 45, 90)
        XCTAssertNil(AgendaRules.strip([other, early], conversationId: "g", me: "me", now: now))
        XCTAssertEqual(AgendaRules.strip([other, early, near], conversationId: "g", me: "me", now: now)?.id, "cerca")
    }

    func testUnansweredAreTheOpenInvitationsByDate() throws {
        let list = [try event("b", 300, 330, ["me": "pending"]), try event("a", 30, 60, ["me": "pending"]), try event("ya", 10, 60),
                    try event("pasó", -60, -30, ["me": "pending"]), try event("cancelada", 30, 60, ["me": "pending"], cancelled: true)]
        XCTAssertEqual(AgendaRules.unanswered(list, me: "me", now: now).map(\.id), ["a", "b"])
    }

    func testMeetingsInCommon() throws {
        let list = [try event("próxima", 60, 90), try event("mañana", 1440, 1500), try event("ayer", -1500, -1440), try event("antier", -3000, -2900),
                    try event("sin Bob", 60, 90, ["me": "yes"]), try event("organiza Bob", 120, 150, by: "bob", ["me": "pending"]),
                    try event("faltó", -300, -240, ["me": "yes", "bob": "no"]), try event("dijo que no", 200, 230, ["me": "yes", "bob": "no"])]
        let m = AgendaRules.meetings(list, me: "me", with: "bob", now: now)
        XCTAssertEqual(m.next.map(\.id), ["próxima", "organiza Bob", "dijo que no", "mañana"])
        XCTAssertEqual(m.past.map(\.id), ["ayer", "antier"], "la más reciente primero y sin la que faltó")
    }

    func testTasksBetweenTwoPeople() throws {
        let issue = { (id: String, who: String, by: String, due: String?, status: String, conv: String?) in
            try dec(IssueDTO.self, """
            {"id":"\(id)","title":"\(id)","status":"\(status)","createdBy":"\(by)","ownerId":"\(who)","assigneeIds":["\(who)"],"createdAt":"","updatedAt":"2026-12-01","statusSince":"",
             "commentCount":0,"dueDate":\(due.map { "\"\($0)\"" } ?? "null"),"conversationId":\(conv.map { "\"\($0)\"" } ?? "null")}
            """)
        }
        let list = [try issue("sin fecha", "bob", "me", nil, "open", "g"), try issue("vence antes", "bob", "zoe", "2026-12-23", "open", "g"), try issue("cerrada", "bob", "me", nil, "done", "g"),
                    try issue("me la pidió", "me", "bob", nil, "open", "g"), try issue("mía de otra", "me", "zoe", nil, "open", "g"), try issue("personal", "me", "bob", nil, "open", nil)]
        let t = AgendaRules.tasks(list, me: "me", with: "bob")
        XCTAssertEqual(t.theirs.map(\.id), ["vence antes", "sin fecha"])
        XCTAssertEqual(t.mine.map(\.id), ["me la pidió"])
    }

    func testCommonGroupsSkipThreadsAndDirectsNewestFirst() throws {
        let d = try boot()
        XCTAssertEqual(AgendaRules.groups(d, with: "bob").map(\.id), ["h", "g"])
        XCTAssertEqual(AgendaRules.groups(d, with: "me").map(\.id), [])
    }

    func testAgendaCardsStartWithWhatIsNextAndDoNotRepeatIt() throws {
        let d = try boot()
        let list = [try event("sin responder", 200, 230, ["me": "pending"]), try event("en curso", -10, 20), try event("de otro grupo", 5, 30, conv: "ajeno", ["me": "pending"]),
                    try event("ya dije", 300, 330)]
        XCTAssertEqual(AgendaTop.cards(d, list, now: now).map(\.id), ["en curso", "sin responder"], "lo que sigue, luego lo que espera respuesta; nada de chats que no veo")
        let next = try event("la próxima", 30, 60, ["me": "pending"])
        XCTAssertEqual(AgendaTop.cards(d, [next], now: now).map(\.id), ["la próxima"], "si la que sigue también está sin responder sale una vez")
        XCTAssertEqual(AgendaTop.cards(d, [], now: now).count, 0)
    }

    // MARK: «Responder por mí»

    func testDraftsBelongToOneMessage() {
        let first = GgReplyState.Target(id: "m1", author: "Bob", text: "¿Vienes?"), second = GgReplyState.Target(id: "m2", author: "Bob", text: "¿Y el acta?")
        var r = GgReplyState()
        XCTAssertTrue(r.stale(for: first), "la primera vez se piden")
        r.busy = true; r.to = first
        XCTAssertFalse(r.stale(for: first), "ya se están pidiendo: no dos veces")
        r.busy = false; r.drafts = [GgDraft(style: "short", text: "Voy")]
        XCTAssertFalse(r.stale(for: first), "abrir y cerrar no los vuelve a pedir")
        XCTAssertFalse(r.isOld(first))
        XCTAssertTrue(r.isOld(second), "llegó otro mensaje: los que se ven son del anterior")
        XCTAssertTrue(r.stale(for: second))
        XCTAssertFalse(r.isOld(nil), "sin a quién responder no se tachan")
        r.error = "falló"
        XCTAssertTrue(r.stale(for: first), "después de un fallo se intenta de nuevo al abrir")
    }

    // MARK: Textos

    func testTreeStripNamesTheOnlyPendingThread() {
        for (n, k, chat) in [(2, 1, false), (2, 1, true), (5, 3, false), (5, 3, true)] {
            let t = TreeText.strip(n: n, k: k, chat: chat, name: "Escalera")
            XCTAssertFalse(t.contains("{"), "sin marcadores a la vista: \(t)")
            XCTAssertTrue(t.contains("\(n)"), t)
        }
        XCTAssertTrue(TreeText.strip(n: 2, k: 1, chat: false, name: "Escalera").contains("Escalera"))
    }

    func testChatsAndMessagesAreSpokenDifferently() {
        XCTAssertNotEqual(InboxCount.spoken(3), InboxCount.spokenMessages(3), "los globos cuentan chats; una fila, sus mensajes")
        for t in [InboxCount.spoken(1), InboxCount.spoken(3), InboxCount.spokenMessages(1), InboxCount.spokenMessages(3)] { XCTAssertFalse(t.contains("{"), t) }
    }

    func testChatStaysAtTheEndOnlyWhenNobodyIsScrolling() {
        // Una tarjeta termina de cargar (+90 pt) y estaba al final.
        XCTAssertTrue(ChatNav.keepsEnd(wasAtBottom: true, changed: 90, moved: 0, scrolling: false))
        XCTAssertFalse(ChatNav.keepsEnd(wasAtBottom: false, changed: 90, moved: 0, scrolling: false), "leyendo arriba no se mueve")
        XCTAssertFalse(ChatNav.keepsEnd(wasAtBottom: true, changed: 90, moved: 0, scrolling: true), "con el dedo encima no se pelea")
        XCTAssertFalse(ChatNav.keepsEnd(wasAtBottom: true, changed: 0.5, moved: 0, scrolling: false))
        XCTAssertFalse(ChatNav.keepsEnd(wasAtBottom: true, changed: -40, moved: 0, scrolling: false), "si encoge no hace falta")
        // iOS 17 no dice si hay un dedo: se sabe porque el comienzo del contenido no se movió.
        XCTAssertTrue(ChatNav.keepsEnd(wasAtBottom: true, changed: 90, moved: 0, scrolling: nil))
        XCTAssertFalse(ChatNav.keepsEnd(wasAtBottom: true, changed: 90, moved: 12, scrolling: nil))
    }

    func testPillPointsUpOnlyWhenWhatIsPendingIsAbove() {
        // Abierto en el primer no leído: 10 a 17 a la vista y ya leídos, lo demás sigue abajo.
        XCTAssertTrue(ChatNav.pendingIsBelow(visible: Set(10...17), lastRead: 17))
        // Saltó al final: ve 40 a 47 y quedó leído hasta 17.
        XCTAssertFalse(ChatNav.pendingIsBelow(visible: Set(40...47), lastRead: 17))
        XCTAssertFalse(ChatNav.pendingIsBelow(visible: [], lastRead: 17))
    }
}

/// CH130: las flechas de «sin leer» siempre llevan a algún lado.
final class CH130UnreadStepTests: XCTestCase {
    func testStepsOneByOneEvenWithTallMessages() {
        XCTAssertEqual(ChatNav.unreadStep(unread: [6, 7, 8], current: 6, visible: [], forward: true), 7)
        XCTAssertEqual(ChatNav.unreadStep(unread: [6, 7, 8], current: 7, visible: [7, 8], forward: false), 6)
    }
    func testWalkingBackFromTheEndLeavesTheScreen() {
        XCTAssertEqual(ChatNav.unreadStep(unread: Array(1...9), current: 9, visible: [5, 6, 7, 8, 9], forward: false), 5)
    }
    func testNoArrowIsEverDead() {
        XCTAssertEqual(ChatNav.unreadStep(unread: [6, 7, 8], current: 6, visible: [6], forward: false), 8)
        XCTAssertEqual(ChatNav.unreadStep(unread: [6, 7, 8], current: 8, visible: [8], forward: true, atEnd: true), 6)
    }
    func testAfterScrollingWhatIsOnScreenWins() {
        XCTAssertEqual(ChatNav.unreadStep(unread: [6, 20, 21], current: 6, visible: [20], forward: true), 21)
        XCTAssertNil(ChatNav.unreadStep(unread: [6, 7], current: 7, visible: [7], forward: true))
    }
}
