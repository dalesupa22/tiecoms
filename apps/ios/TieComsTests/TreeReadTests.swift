import XCTest
@testable import TieComs

private func dec<T: Decodable>(_ t: T.Type, _ s: String) throws -> T { try JSONDecoder().decode(T.self, from: Data(s.utf8)) }

/// 1.6.6 · Pendientes del árbol y «Marcar como leído» (docs/TANDA-LECTURA-REUNIONES.md §1).
/// El caso de Danny: «Estudio Norte · General» leído (unread 0) con dos derivadas nunca abiertas que suman 11.
@MainActor
final class TreeReadTests: XCTestCase {
    private let json = #"""
    {"contract":"2026-09-28","serverTime":"","me":{"id":"me","name":"Danny","kind":"human","primaryOrgId":"oA"},
     "organizations":[{"id":"oA","name":"Xertify","myRole":"owner"},{"id":"oN","name":"Estudio Norte"}],
     "workspaces":[{"id":"wN","name":"Estudio Norte","owningOrgId":"oA","organizationIds":["oA","oN"],"memberIds":["me","bo"],"myRole":"lead","createdAt":"2026-09-01"}],
     "conversations":[
       {"id":"gen","workspaceId":"wN","kind":"group","name":"General","memberIds":["me","bo"],"lastMessageSeq":40,"lastReadSeq":40,"unread":0,"lastMessageAt":"2026-09-27T10:00:00Z"},
       {"id":"diag","workspaceId":"wN","kind":"internal","name":"Diagnóstico · notificaciones duplicadas","parentId":"gen","deriveKind":"internal","memberIds":["me"],"lastMessageSeq":5,"lastReadSeq":0,"unread":5,"lastMessageAt":"2026-09-26T10:00:00Z"},
       {"id":"dec","workspaceId":"wN","kind":"group","name":"Decisión · fecha de salida","parentId":"gen","deriveKind":"directive","memberIds":["me","bo"],"lastMessageSeq":6,"lastReadSeq":0,"unread":6,"unreadMentions":1,"lastMessageAt":"2026-09-25T10:00:00Z"},
       {"id":"old","workspaceId":"wN","kind":"group","name":"Hilo · leído","parentId":"gen","deriveKind":"same","memberIds":["me","bo"],"lastMessageSeq":3,"lastReadSeq":3,"unread":0},
       {"id":"side","workspaceId":"wN","kind":"multi","name":"Sidechat · ¿llega?","parentId":"gen","deriveKind":"side","memberIds":["me","bo"],"lastMessageSeq":3,"lastReadSeq":0,"unread":3},
       {"id":"otro","workspaceId":"wN","kind":"group","name":"Pagos","memberIds":["me","bo"],"lastMessageSeq":9,"lastReadSeq":9,"unread":0,"lastMessageAt":"2026-09-20T10:00:00Z"}],
     "people":[{"id":"me","name":"Danny","kind":"human","orgId":"oA"},{"id":"bo","name":"Bo","kind":"human","orgId":"oN"}]}
    """#

    private func boot() throws -> BootstrapDTO { try dec(BootstrapDTO.self, json) }

    func testDannysCaseCountsTheTreeEverywhere() throws {
        let d = try boot()
        let gen = try XCTUnwrap(d.conversations.first { $0.id == "gen" })
        let t = ReadTree.pending(d, gen)
        XCTAssertEqual(t.unread, 11, "5 + 6 de las derivadas; el sidechat (3) no cuenta: vive en DMs")
        XCTAssertEqual(t.mentions, 1)
        XCTAssertEqual(t.derivedCount, 2, "la derivada ya leída no cuenta")
        XCTAssertTrue(t.canMarkRead, "el menú ofrece «Marcar como leído», no «Marcar como no leído»")
        let news = GroupNews(Naming.groupRows(d))
        XCTAssertEqual(news.chats, 1, "el filtro «No leídos» deja de decir 0")
        XCTAssertEqual(news.mentions, 1, "la mención del árbol cuenta")
        XCTAssertEqual(InboxCount.totals(d), InboxCount(groups: 1, dms: 1), "globos: un grupo por leer (sus dos hilos son de él) y el sidechat")
        let rows = Naming.groupRows(d).filter(\.isPending)
        XCTAssertEqual(rows.map(\.id), ["gen"], "la sección y el filtro «No leídos» usan la misma regla")
        let row = try XCTUnwrap(rows.first?.chat)
        XCTAssertEqual(row.count, 11, "la fila lleva una sola cifra, con lo de sus hilos")
        XCTAssertEqual(row.level, .mention)
        XCTAssertEqual(row.lead.id, "dec", "la fila habla del hilo donde me mencionan, y al tocarla abre ahí")
        XCTAssertEqual(InboxBucket.split(Naming.groupRows(d), conv: \.chat.sum).first { $0.bucket == .unread }?.items.map(\.id), ["gen"])
    }

    func testReadTreeItemsUseKnownSeqAndSkipSidechatsAndReadOnes() throws {
        let d = try boot()
        let gen = try XCTUnwrap(d.conversations.first { $0.id == "gen" })
        let items = ReadTree.items(d, gen)
        XCTAssertEqual(items, [.init(conversationId: "gen", seq: 40), .init(conversationId: "dec", seq: 6), .init(conversationId: "diag", seq: 5)],
                       "el grupo siempre; luego la derivada con mención y la de más sin leer; nunca el sidechat ni la ya leída")
        XCTAssertEqual(items.map(\.json).first?["seq"] as? Int, 40)
    }

    func testMessageArrivingWhileMarkingStaysUnread() throws {
        var dec = try XCTUnwrap(try boot().conversations.first { $0.id == "dec" })
        let known = dec.lastMessageSeq            // 6: lo que el cliente conoce al tocar «Marcar como leído»
        dec.lastMessageSeq = 8; dec.unread = 8    // llegan dos mensajes nuevos antes de la respuesta
        ReadTree.applyRead(&dec, seq: known)
        XCTAssertEqual(dec.lastReadSeq, 6)
        XCTAssertEqual(dec.unread, 2, "lo que llegó después sigue sin leer (sin carrera)")
        XCTAssertEqual(dec.unreadMentions, 1, "sin llegar al final no se borra la mención")
        ReadTree.applyRead(&dec, seq: 5)
        XCTAssertEqual(dec.lastReadSeq, 6, "el cursor nunca retrocede")
        ReadTree.applyRead(&dec, seq: 8)
        XCTAssertEqual(dec.unread, 0); XCTAssertEqual(dec.unreadMentions, 0)
    }

    func testOldMentionInMutedThreadStillCounts() throws {
        var d = try boot()
        let i = try XCTUnwrap(d.conversations.firstIndex { $0.id == "dec" })
        d.conversations[i].mutedUntil = "2099-01-01T00:00:00Z"
        d.conversations[i].unread = 1
        if let j = d.conversations.firstIndex(where: { $0.id == "diag" }) { d.conversations[j].unread = 0 }
        let gen = try XCTUnwrap(d.conversations.first { $0.id == "gen" })
        let t = ReadTree.pending(d, gen)
        XCTAssertEqual(t.pending, 1, "silenciado, pero con mención: cuenta")
        XCTAssertTrue(t.isUnread)
        let news = GroupNews(Naming.groupRows(d))
        XCTAssertEqual(news.chats, 1)
        XCTAssertEqual(news.mentions, 1, "una mención antigua en un hilo sigue visible desde fuera")
    }

    func testMutedThreadWithoutMentionDoesNotCountButCanBeMarked() throws {
        var d = try boot()
        for id in ["dec", "diag"] {
            let i = try XCTUnwrap(d.conversations.firstIndex { $0.id == id })
            d.conversations[i].mutedUntil = "2099-01-01T00:00:00Z"; d.conversations[i].unreadMentions = 0
        }
        let gen = try XCTUnwrap(d.conversations.first { $0.id == "gen" })
        let t = ReadTree.pending(d, gen)
        XCTAssertEqual(t.pending, 0, "silenciadas sin mención: no suman en la bandeja ni en el globo")
        XCTAssertEqual(InboxCount.totals(d).groups, 0)
        XCTAssertTrue(t.canMarkRead, "pero se pueden marcar como leídas")
    }

    func testNothingPendingOffersMarkUnread() throws {
        let d = try boot()
        let otro = try XCTUnwrap(d.conversations.first { $0.id == "otro" })
        XCTAssertFalse(ReadTree.pending(d, otro).canMarkRead)
        XCTAssertEqual(ReadTree.items(d, otro), [.init(conversationId: "otro", seq: 9)])
    }

    func testChatThreadsCountInDMsRow() throws {
        let d = try dec(BootstrapDTO.self, #"""
        {"me":{"id":"me","name":"A","kind":"human"},"organizations":[],"workspaces":[],"people":[],
         "conversations":[{"id":"dm","kind":"direct","memberIds":["me","b"],"lastMessageSeq":4,"lastReadSeq":4},
                          {"id":"th","kind":"multi","parentId":"dm","deriveKind":"same","memberIds":["me","b"],"lastMessageSeq":3,"unread":3},
                          {"id":"sd","kind":"multi","parentId":"dm","deriveKind":"side","memberIds":["me","b"],"lastMessageSeq":2,"unread":2}]}
        """#)
        let rows = Naming.dmChats(d)
        XCTAssertEqual(Set(rows.map(\.id)), ["dm", "sd"])
        let dm = try XCTUnwrap(rows.first { $0.id == "dm" })
        XCTAssertEqual(dm.count, 3, "el hilo cuenta en la fila del directo; el sidechat tiene su propia fila")
        XCTAssertEqual(dm.lead.id, "th")
        XCTAssertEqual(InboxCount.totals(d), InboxCount(groups: 0, dms: 2))
    }

    // MARK: CH125 · chats por leer, la misma regla de la web (inbox.ts) y del servidor (badges)

    private func inbox(_ convs: String) throws -> BootstrapDTO {
        try dec(BootstrapDTO.self, #"{"me":{"id":"me","name":"A","kind":"human"},"organizations":[],"people":[],"workspaces":[{"id":"w","name":"W","owningOrgId":"o"},{"id":"w2","name":"W2","owningOrgId":"o"}],"conversations":[\#(convs)]}"#)
    }

    func testThreadsAtAnyDepthCountOnTheirGroup() throws {
        let d = try inbox(#"""
        {"id":"g","workspaceId":"w","kind":"group","name":"G","memberIds":["me"],"lastMessageSeq":1,"lastReadSeq":1,"lastMessageAt":"2026-12-01T10:00:00Z"},
        {"id":"h","workspaceId":"w","kind":"group","name":"H","parentId":"g","deriveKind":"same","memberIds":["me"],"lastMessageSeq":1,"lastReadSeq":1},
        {"id":"n","workspaceId":"w","kind":"group","name":"N","parentId":"h","deriveKind":"same","memberIds":["me"],"lastMessageSeq":4,"unread":4,"lastMessageAt":"2026-12-02T10:00:00Z"}
        """#)
        let list = Naming.groupRows(d)
        XCTAssertEqual(list.map(\.id), ["g"], "un hilo de un hilo tampoco tiene fila propia")
        XCTAssertEqual(list[0].chat.count, 4)
        XCTAssertEqual(list[0].chat.lead.id, "n")
        XCTAssertEqual(list[0].chat.sum.lastMessageAt, "2026-12-02T10:00:00Z", "se ordena por lo nuevo, no por el último mensaje del grupo")
        XCTAssertEqual(InboxCount.totals(d), InboxCount(groups: 1, dms: 0))
        XCTAssertEqual(ReadTree.items(d, d.conversations[0]).map(\.conversationId), ["g", "n"], "marcar como leído llega hasta el hilo del hilo")
    }

    func testThreadWithoutVisibleParentHasItsOwnRow() throws {
        let d = try inbox(#"""
        {"id":"x","workspaceId":"w","kind":"group","name":"Suelto","parentId":"no-lo-veo","deriveKind":"same","memberIds":["me"],"lastMessageSeq":2,"unread":2},
        {"id":"g","workspaceId":"w","kind":"group","name":"G","memberIds":["me"],"lastMessageSeq":1,"lastReadSeq":1},
        {"id":"y","workspaceId":"w2","kind":"group","name":"Otro espacio","parentId":"g","deriveKind":"same","memberIds":["me"],"lastMessageSeq":3,"unread":3}
        """#)
        XCTAssertEqual(Set(Naming.groupRows(d).map(\.id)), ["x", "g", "y"], "nada sin leer queda escondido")
        XCTAssertEqual(InboxCount.totals(d), InboxCount(groups: 2, dms: 0))
    }

    func testArchivedNeitherShowsNorCountsButIsFound() throws {
        let d = try inbox(#"""
        {"id":"g","workspaceId":"w","kind":"group","name":"Guardado","archived":true,"memberIds":["me"],"lastMessageSeq":2,"unread":2},
        {"id":"h","workspaceId":"w","kind":"group","name":"Hilo","parentId":"g","deriveKind":"same","memberIds":["me"],"lastMessageSeq":3,"unread":3},
        {"id":"d","kind":"direct","archived":true,"memberIds":["me","b"],"lastMessageSeq":1,"unread":1}
        """#)
        XCTAssertEqual(Naming.groupRows(d).map(\.id), ["h"], "el hilo de un grupo archivado se queda con fila propia")
        XCTAssertEqual(InboxCount.totals(d), InboxCount(groups: 1, dms: 0))
        XCTAssertTrue(Naming.dmChats(d).isEmpty)
        XCTAssertEqual(Naming.groupRows(d, Naming.groupRows(d, archived: true), matching: "guardado").map(\.id), ["g"], "al buscar sí se encuentra")
    }

    func testMutedGroupWithLoudThreadStillCalls() throws {
        let d = try inbox(#"""
        {"id":"g","workspaceId":"w","kind":"group","name":"G","mutedUntil":"2099-01-01T00:00:00Z","memberIds":["me"],"lastMessageSeq":9,"unread":9},
        {"id":"h","workspaceId":"w","kind":"group","name":"H","parentId":"g","deriveKind":"same","memberIds":["me"],"lastMessageSeq":2,"unread":2},
        {"id":"q","workspaceId":"w","kind":"group","name":"Q","mutedUntil":"2099-01-01T00:00:00Z","memberIds":["me"],"lastMessageSeq":5,"unread":5}
        """#)
        let g = try XCTUnwrap(Naming.groupRows(d).first { $0.id == "g" }).chat
        XCTAssertEqual(g.level, .unread, "un hilo que no está silenciado avisa aunque su grupo sí")
        XCTAssertEqual(g.count, 2, "solo lo que no está silenciado")
        XCTAssertEqual(g.lead.id, "h")
        let q = try XCTUnwrap(Naming.groupRows(d).first { $0.id == "q" }).chat
        XCTAssertEqual(q.level, .muted)
        XCTAssertEqual(q.count, 5, "en gris, para saber que hay algo")
        XCTAssertEqual(InboxCount.totals(d), InboxCount(groups: 1, dms: 0))
    }

    func testWhatsAppRowsCountLikeTheirList() throws {
        let d = try inbox(#"{"id":"d","kind":"direct","memberIds":["me","b"],"lastMessageSeq":7,"unread":7}"#)
        func wa(_ jid: String, _ place: String?, _ unread: Int, hidden: Bool = false, category: String = "cliente") throws -> WaChatDTO {
            try dec(WaChatDTO.self, #"{"accountId":"a","jid":"\#(jid)","name":"\#(jid)","unread":\#(unread),"hidden":\#(hidden),"category":"\#(category)"\#(place.map { #","inboxPlace":"\#($0)""# } ?? "")}"#)
        }
        let all = [try wa("1", "dms", 3), try wa("2", "groups", 1), try wa("3", "dms", 0), try wa("4", nil, 8), try wa("5", "dms", 2, hidden: true)]
        let n = InboxCount.totals(d, wa: all)
        XCTAssertEqual(n, InboxCount(groups: 1, dms: 2), "solo los que están en la lista, visibles y con algo por leer")
        XCTAssertEqual(n.all, 3, "el número del ícono es la suma de los dos globos")
    }

    // MARK: Cursor de lectura: solo lo visto

    private func message(_ conv: String, _ seq: Int, mention: Bool = false) throws -> MessageDTO {
        try dec(MessageDTO.self, #"{"id":"m\#(seq)","conversationId":"\#(conv)","seq":\#(seq),"authorId":"bo","kind":"text","body":"hola","createdAt":"2026-09-27T10:00:00.000Z"\#(mention ? #","mentions":[{"userId":"me","start":0,"length":4}]"# : "")}"#)
    }

    func testPartialReadOnlyAdvancesToWhatWasSeen() async throws {
        let s = try ControlledURLProtocol.store(user: "me")
        ControlledURLProtocol.handler = { $0.respond("{}") }
        var d = try boot()
        let i = try XCTUnwrap(d.conversations.firstIndex { $0.id == "gen" })
        // 70 mensajes, leídos hasta el 30, con una mención en el 55 (fuera de la primera pantalla).
        d.conversations[i].lastMessageSeq = 70; d.conversations[i].lastReadSeq = 30; d.conversations[i].unread = 40; d.conversations[i].unreadMentions = 1
        let msgs = try (21...70).map { try message("gen", $0, mention: $0 == 55) }
        s.seedForTesting(d, conversations: ["gen": ConversationState(messages: msgs, lastEventSeq: 70, hasMore: true, loaded: true)])
        s.markRead("gen", upTo: 38)
        XCTAssertEqual(s.meta("gen")?.lastReadSeq, 30, "not acknowledged yet")
        await s.waitForReadForTesting("gen")
        XCTAssertEqual(s.meta("gen")?.lastReadSeq, 38)
        XCTAssertEqual(s.meta("gen")?.unread, 32, "lo que no se vio sigue sin leer")
        XCTAssertEqual(s.meta("gen")?.unreadMentions, 1, "la mención del 55 no se vio")
        s.markRead("gen", upTo: 35)
        XCTAssertEqual(s.meta("gen")?.lastReadSeq, 38, "nunca retrocede")
        s.markRead("gen", upTo: 60)
        await s.waitForReadForTesting("gen")
        XCTAssertEqual(s.meta("gen")?.unreadMentions, 0, "ya pasó la mención")
        s.markRead("gen")
        await s.waitForReadForTesting("gen")
        XCTAssertEqual(s.meta("gen")?.unread, 0)
    }
}

extension TreeReadTests {
    func testVisibleCursorCannotSkipUnseenMessagesWhenJumpingToMentionOrBottom() throws {
        let messages = try (1...12).map { try message("gen", $0, mention: $0 == 10) }
        XCTAssertEqual(ChatNav.visibleReadCursor(messages, after: 1, seen: [10, 11, 12], me: "me"), 1)
        XCTAssertEqual(ChatNav.visibleReadCursor(messages, after: 1, seen: [2, 3, 4, 10, 11, 12], me: "me"), 4)
        XCTAssertEqual(ChatNav.visibleReadCursor(messages, after: 4, seen: Set(5...12), me: "me"), 12)
        XCTAssertFalse(ChatNav.isVisible(midY: -5, viewport: 800), "a row above the viewport was not seen")
        XCTAssertFalse(ChatNav.isVisible(midY: 850, viewport: 800))
        XCTAssertTrue(ChatNav.isVisible(midY: 400, viewport: 800))
    }

    func testFirstUnreadPaginatesBeyondThreePagesAndNeverMarksRead() async throws {
        let s = try ControlledURLProtocol.store(user: "me")
        var d = try boot(); d.conversations[0].lastReadSeq = 1; d.conversations[0].unread = 309; d.conversations[0].lastMessageSeq = 310
        s.seedForTesting(d, conversations: ["gen": ConversationState(messages: try (261...310).map { try message("gen", $0) }, lastEventSeq: 310, hasMore: true, loaded: true)])
        var pages = 0
        ControlledURLProtocol.handler = { req in
            Task { @MainActor in
                pages += 1
                let before = Int(URLComponents(url: req.request.url!, resolvingAgainstBaseURL: false)!.queryItems!.first { $0.name == "before" }!.value!)!
                let low = max(1, before - 50)
                let rows = (low..<before).map { #"{"id":"m\#($0)","conversationId":"gen","seq":\#($0),"authorId":"bo","kind":"text","body":"Synthetic"}"# }.joined(separator: ",")
                req.respond(#"{"messages":[\#(rows)],"hasMore":\#(low > 1),"lastEventSeq":310}"#)
            }
        }
        let first = try await s.firstUnreadMessage("gen", snapshot: .init(lastReadSeq: 1, unread: 309))
        XCTAssertEqual(first?.seq, 2)
        XCTAssertEqual(pages, 6)
        XCTAssertEqual(s.meta("gen")?.lastReadSeq, 1)
        XCTAssertEqual(s.meta("gen")?.unread, 309)
    }

    func testFailedRepeatedOrMissingHistoryFailsClosedAndCanRetry() async throws {
        for mode in ["network", "repeated", "gap"] {
            let s = try ControlledURLProtocol.store(user: "me")
            var d = try boot(); d.conversations[0].lastReadSeq = 1; d.conversations[0].unread = 49; d.conversations[0].lastMessageSeq = 50
            s.seedForTesting(d, conversations: ["gen": ConversationState(messages: try (41...50).map { try message("gen", $0) }, lastEventSeq: 50, hasMore: true, loaded: true)])
            ControlledURLProtocol.handler = { req in
                if mode == "network" { req.respond(503, #"{"error":{"code":"offline","message":"offline"}}"#) }
                else if mode == "repeated" { req.respond(#"{"messages":[{"id":"m41","seq":41}],"hasMore":true}"#) }
                else { req.respond(#"{"messages":[{"id":"m1","seq":1,"authorId":"bo"},{"id":"m3","seq":3,"authorId":"bo"}],"hasMore":false}"#) }
            }
            do { _ = try await s.firstUnreadMessage("gen", snapshot: .init(lastReadSeq: 1, unread: 49)); XCTFail(mode) } catch {}
            XCTAssertEqual(s.meta("gen")?.lastReadSeq, 1)
            XCTAssertEqual(s.meta("gen")?.unread, 49)
            XCTAssertFalse(s.conversations["gen"]!.loading)
        }
    }
}

extension TreeReadTests {
    func testReadFailurePreservesUnreadAndRetryOnlyAcknowledgesItsFixedCandidate() async throws {
        let s = try ControlledURLProtocol.store(user: "me")
        var d = try boot(); d.conversations[0].lastReadSeq = 30; d.conversations[0].lastMessageSeq = 70; d.conversations[0].unread = 40
        s.seedForTesting(d)
        ControlledURLProtocol.handler = { $0.respond(403, #"{"error":{"code":"forbidden","message":"denied"}}"#) }
        s.markRead("gen", upTo: 38)
        await s.waitForReadForTesting("gen")
        XCTAssertEqual(s.meta("gen")?.lastReadSeq, 30)
        XCTAssertEqual(s.meta("gen")?.unread, 40)
        XCTAssertTrue(s.readFailures.contains("gen"))
        var sentSeq: Int?
        ControlledURLProtocol.handler = { req in Task { @MainActor in sentSeq = req.json["seq"] as? Int; req.respond("{}") } }
        s.markRead("gen", upTo: 38)
        s.patchMeta("gen") { $0.lastMessageSeq = 71; $0.unread = 41 }
        await s.waitForReadForTesting("gen")
        XCTAssertEqual(sentSeq, 38)
        XCTAssertEqual(s.meta("gen")?.lastReadSeq, 38)
        XCTAssertEqual(s.meta("gen")?.unread, 33, "new arrivals remain unread")
        XCTAssertFalse(s.readFailures.contains("gen"))
    }

    func testOnlyOwnSystemAndDeletedHistoryCanFinishWithoutInventingAnUnreadRow() async throws {
        let s = try ControlledURLProtocol.store(user: "me")
        var d = try boot(); d.conversations[0].lastReadSeq = 0; d.conversations[0].lastMessageSeq = 3; d.conversations[0].unread = 3
        let messages = try [
            #"{"id":"m1","seq":1,"authorId":"me","kind":"text"}"#,
            #"{"id":"m2","seq":2,"authorId":"bo","kind":"system"}"#,
            #"{"id":"m3","seq":3,"authorId":"bo","kind":"text","deletedAt":"2026-09-28T00:00:00Z"}"#
        ].map { try dec(MessageDTO.self, $0) }
        s.seedForTesting(d, conversations: ["gen": ConversationState(messages: messages, lastEventSeq: 3, hasMore: false, loaded: true)])
        let first = try await s.firstUnreadMessage("gen", snapshot: .init(lastReadSeq: 0, unread: 3))
        XCTAssertNil(first)
        XCTAssertEqual(s.meta("gen")?.lastReadSeq, 0, "positioning never acknowledges by itself")
        XCTAssertEqual(ChatNav.visibleReadCursor(messages, after: 0, seen: [], me: "me"), 3)
    }

    func testLogoutCancelsHeldReadWithoutChangingNextAccount() async throws {
        let s = try ControlledURLProtocol.store(user: "me")
        var d = try boot(); d.conversations[0].lastReadSeq = 30; d.conversations[0].lastMessageSeq = 70; d.conversations[0].unread = 40
        s.seedForTesting(d)
        let started = expectation(description: "read retained")
        var held: ControlledURLProtocol?
        ControlledURLProtocol.handler = { req in Task { @MainActor in held = req; started.fulfill() } }
        s.markRead("gen", upTo: 38)
        await fulfillment(of: [started], timeout: 2)
        await s.signOutLocally()
        s.seedForTesting(try ControlledURLProtocol.boot("b"))
        // A cancelled URLSession task may already have accepted the server's result; neither result can touch B.
        held = nil
        XCTAssertNil(s.meta("gen"))
        XCTAssertTrue(s.readFailures.isEmpty)
    }
}

extension TreeReadTests {
    func testExplicitTreeReadOnlyAppliesConfirmedRowsOnOldServerPartialFailure() async throws {
        let s = try ControlledURLProtocol.store(user: "me")
        s.seedForTesting(try boot())
        ControlledURLProtocol.handler = { req in
            let path = req.request.url!.path
            if path.hasSuffix("read-tree") { req.respond(404, #"{"error":{"code":"not_found","message":"old server"}}"#) }
            else if path.contains("/diag/") { req.respond(403, #"{"error":{"code":"forbidden","message":"denied"}}"#) }
            else { req.respond("{}") }
        }
        do { try await s.markTreeRead("gen"); XCTFail() } catch {}
        XCTAssertEqual(s.meta("dec")?.lastReadSeq, 6)
        XCTAssertEqual(s.meta("diag")?.lastReadSeq, 0)
        XCTAssertEqual(s.meta("diag")?.unread, 5)
        XCTAssertEqual(s.meta("side")?.unread, 3, "sidechats are outside the explicit group action")
    }
}


extension TreeReadTests {
    func testUnreadTargetSkipsBlockedAndOtherTopicWithoutAcknowledging() async throws {
        let store = try ControlledURLProtocol.store(user: "me")
        var d = try boot(); d.conversations[0].lastReadSeq = 0; d.conversations[0].lastMessageSeq = 4; d.conversations[0].unread = 4
        let messages = try [
            #"{"id":"m1","seq":1,"authorId":"blocked","kind":"text","topicId":"wanted"}"#,
            #"{"id":"m2","seq":2,"authorId":"bo","kind":"text","topicId":"other"}"#,
            #"{"id":"m3","seq":3,"authorId":"me","kind":"text","topicId":"wanted"}"#,
            #"{"id":"m4","seq":4,"authorId":"bo","kind":"text","topicId":"wanted"}"#
        ].map { try dec(MessageDTO.self, $0) }
        store.seedForTesting(d, conversations: ["gen": ConversationState(messages: messages, lastEventSeq: 4, hasMore: false, loaded: true)])
        store.blockedUserIds = ["blocked"]
        let target = try await store.firstUnreadMessage("gen", snapshot: .init(lastReadSeq: 0, unread: 4), eligible: { $0.topicId == "wanted" })
        XCTAssertEqual(target?.id, "m4")
        XCTAssertEqual(store.meta("gen")?.lastReadSeq, 0)
        let missing = try await store.firstUnreadMessage("gen", snapshot: .init(lastReadSeq: 0, unread: 4), eligible: { $0.topicId == "absent" })
        XCTAssertNil(missing)
        XCTAssertEqual(store.meta("gen")?.unread, 4)
    }
}


extension TreeReadTests {
    func testDelayedHTTPReadAndTreeACKCannotUndoNewerUnreadRevision() async throws {
        for mode in ["visible", "explicit", "tree"] {
            let store = try ControlledURLProtocol.store(user: "me")
            var d = try boot(); d.conversations[0].lastReadSeq = 0; d.conversations[0].lastMessageSeq = 70; d.conversations[0].unread = 70; d.conversations[0].readRevision = 1
            store.seedForTesting(d)
            let started = expectation(description: mode)
            var held: ControlledURLProtocol?
            ControlledURLProtocol.handler = { request in Task { @MainActor in held = request; started.fulfill() } }
            let work = Task { @MainActor in
                if mode == "visible" { store.markRead("gen", upTo: 38); await store.waitForReadForTesting("gen") }
                else if mode == "explicit" { try await store.markConversationRead("gen") }
                else { try await store.markTreeRead("gen") }
            }
            await fulfillment(of: [started], timeout: 3)
            XCTAssertTrue(store.applyConfirmedRead("gen", seq: 4, revision: 3, legacyRevision: 1))
            if mode == "tree" { held?.respond(#"{"marked":[{"conversationId":"gen","lastReadSeq":70,"readRevision":2}]}"#) }
            else { held?.respond(#"{"lastReadSeq":38,"readRevision":2}"#) }
            try await work.value
            XCTAssertEqual(store.meta("gen")?.lastReadSeq, 4, mode)
            XCTAssertEqual(store.meta("gen")?.readRevision, 3, mode)
            XCTAssertEqual(store.meta("gen")?.unread, 66, mode)
        }
        ControlledURLProtocol.handler = nil
    }

    func testDelayedUnreadACKCannotUndoNewerReadRevision() async throws {
        let store = try ControlledURLProtocol.store(user: "me")
        var d = try boot(); d.conversations[0].lastReadSeq = 70; d.conversations[0].lastMessageSeq = 70; d.conversations[0].unread = 0; d.conversations[0].readRevision = 1
        store.seedForTesting(d)
        let started = expectation(description: "unread retained")
        var held: ControlledURLProtocol?
        ControlledURLProtocol.handler = { request in Task { @MainActor in held = request; started.fulfill() } }
        defer { ControlledURLProtocol.handler = nil }
        let work = Task { try await store.markUnread("gen", seq: 5) }
        await fulfillment(of: [started], timeout: 3)
        XCTAssertTrue(store.applyConfirmedRead("gen", seq: 70, revision: 3, legacyRevision: 1))
        held?.respond(#"{"lastReadSeq":4,"readRevision":2}"#)
        try await work.value
        XCTAssertEqual(store.meta("gen")?.lastReadSeq, 70)
        XCTAssertEqual(store.meta("gen")?.unread, 0)
        XCTAssertEqual(store.meta("gen")?.readRevision, 3)
    }

    func testRevisionedReadCanLowerAndLegacyStillAdvancesMonotonically() throws {
        let store = try ControlledURLProtocol.store(user: "me")
        var d = try boot(); d.conversations[0].lastReadSeq = 50; d.conversations[0].lastMessageSeq = 70; d.conversations[0].unread = 20
        store.seedForTesting(d)
        XCTAssertFalse(store.applyConfirmedRead("gen", seq: 4, revision: nil, legacyRevision: -1))
        XCTAssertEqual(store.meta("gen")?.lastReadSeq, 50)
        XCTAssertTrue(store.applyConfirmedRead("gen", seq: 60, revision: nil, legacyRevision: -1))
        XCTAssertTrue(store.applyConfirmedRead("gen", seq: 4, revision: 2, legacyRevision: -1))
        XCTAssertEqual(store.meta("gen")?.lastReadSeq, 4)
        XCTAssertFalse(store.applyConfirmedRead("gen", seq: 70, revision: 1, legacyRevision: 2))
        XCTAssertEqual(store.meta("gen")?.lastReadSeq, 4)
    }
}


extension TreeReadTests {
    func testOwnMessageAccountRevisionBeforeMessageEventRejectsDelayedReadACK() async throws {
        let store = try ControlledURLProtocol.store(user: "me")
        var d = try boot(); d.conversations[0].lastReadSeq = 50; d.conversations[0].lastMessageSeq = 70; d.conversations[0].unread = 20; d.conversations[0].readRevision = 10
        store.seedForTesting(d)
        let started = expectation(description: "older read retained")
        var held: ControlledURLProtocol?
        ControlledURLProtocol.handler = { request in Task { @MainActor in held = request; started.fulfill() } }
        defer { ControlledURLProtocol.handler = nil }
        store.markRead("gen", upTo: 60)
        await fulfillment(of: [started], timeout: 3)
        // The account event can arrive before message.created updates the last-message summary.
        store.socketEventForTesting("account.event", #"{"type":"read.updated","conversationId":"gen","seq":71,"readRevision":12}"#)
        XCTAssertEqual(store.meta("gen")?.lastReadSeq, 71)
        held?.respond(#"{"lastReadSeq":60,"readRevision":11}"#)
        await store.waitForReadForTesting("gen")
        XCTAssertEqual(store.meta("gen")?.lastReadSeq, 71)
        XCTAssertEqual(store.meta("gen")?.readRevision, 12)
        XCTAssertEqual(store.meta("gen")?.unread, 0)
    }
}

extension TreeReadTests {
    func testScrollingCoalescesNextRowsWithoutCancellingTheFirstRead() async throws {
        let store = try ControlledURLProtocol.store(user: "me")
        var d = try boot()
        d.conversations[0].lastReadSeq = 0
        d.conversations[0].unread = 40
        d.conversations[0].readRevision = 1
        store.seedForTesting(d)
        let started = expectation(description: "primer envío")
        var held: ControlledURLProtocol?
        var sent: [Int] = []
        ControlledURLProtocol.handler = { request in Task { @MainActor in
            let seq = request.json["seq"] as? Int ?? -1
            sent.append(seq)
            if sent.count == 1 { held = request; started.fulfill() }
            else { request.respond(#"{"lastReadSeq":\#(seq),"readRevision":3,"unreadMentions":0}"#) }
        } }
        defer { ControlledURLProtocol.handler = nil }
        store.markRead("gen", upTo: 3)
        store.markRead("gen", upTo: 6)
        await fulfillment(of: [started], timeout: 2)
        for seq in 7...20 { store.markRead("gen", upTo: seq) }
        XCTAssertEqual(store.meta("gen")?.unread, 40, "falta la confirmación")
        held?.respond(#"{"lastReadSeq":6,"readRevision":2,"unreadMentions":1}"#)
        await store.waitForReadForTesting("gen")
        XCTAssertEqual(sent, [6, 20])
        XCTAssertEqual(store.meta("gen")?.unread, 20)
        XCTAssertEqual(store.meta("gen")?.unreadMentions, 0)
    }

    func testContinuousScrollingCommitsBeforeScrollStops() async throws {
        let store = try ControlledURLProtocol.store(user: "me")
        var d = try boot()
        d.conversations[0].lastReadSeq = 0
        d.conversations[0].unread = 40
        store.seedForTesting(d)
        ControlledURLProtocol.handler = { $0.respond("{}") }
        defer { ControlledURLProtocol.handler = nil }
        for seq in 1...10 {
            store.markRead("gen", upTo: seq)
            try await Task.sleep(nanoseconds: 70_000_000)
        }
        XCTAssertGreaterThan(store.meta("gen")?.lastReadSeq ?? 0, 0)
        await store.waitForReadForTesting("gen")
        XCTAssertEqual(store.meta("gen")?.unread, 30)
    }

    func testOtherDeviceReadUpdatesMentionsAndRejectsStaleOrDuplicateCursor() throws {
        let store = try ControlledURLProtocol.store(user: "me")
        var d = try boot()
        d.conversations[0].lastReadSeq = 0
        d.conversations[0].unread = 40
        d.conversations[0].unreadMentions = 3
        d.conversations[0].readRevision = 1
        store.seedForTesting(d)
        store.socketEventForTesting("account.event", #"{"type":"read.updated","conversationId":"gen","seq":25,"readRevision":2,"unreadMentions":1}"#)
        XCTAssertEqual(store.meta("gen")?.unreadMentions, 1)
        store.socketEventForTesting("account.event", #"{"type":"read.updated","conversationId":"gen","seq":15,"readRevision":2,"unreadMentions":2}"#)
        XCTAssertEqual(store.meta("gen")?.unread, 15)
        XCTAssertEqual(store.meta("gen")?.unreadMentions, 1)
        store.socketEventForTesting("account.event", #"{"type":"read.updated","conversationId":"gen","seq":15,"readRevision":3}"#)
        XCTAssertEqual(store.meta("gen")?.unread, 25, "marcar como no leído exige una revisión posterior")
    }

    func testVisibleCursorSkipsBlockedRowsButNotMissingOrUnseenMessages() throws {
        let messages = try [
            #"{"id":"m1","seq":1,"authorId":"blocked","kind":"text"}"#,
            #"{"id":"m2","seq":2,"authorId":"bo","kind":"text"}"#,
            #"{"id":"m3","seq":3,"authorId":"bo","kind":"text"}"#,
            #"{"id":"m5","seq":5,"authorId":"bo","kind":"text"}"#
        ].map { try dec(MessageDTO.self, $0) }
        XCTAssertEqual(ChatNav.visibleReadCursor(messages, after: 0, seen: [2, 5], me: "me", blocked: ["blocked"]), 2)
        XCTAssertEqual(ChatNav.visibleReadCursor(messages, after: 1, seen: [2, 3, 5], me: "me"), 3)
    }

    func testBootstrapCannotLowerCursorAtTheSameRevision() async throws {
        let store = try ControlledURLProtocol.store(user: "me")
        var snapshot = try boot()
        snapshot.conversations[0].readRevision = 5
        store.seedForTesting(snapshot)
        snapshot.conversations[0].lastReadSeq = 10
        snapshot.conversations[0].unread = 30
        let stale = String(decoding: try JSONEncoder().encode(snapshot), as: UTF8.self)
        ControlledURLProtocol.handler = { request in
            request.respond(request.request.url?.path.hasSuffix("/bootstrap") == true ? stale : #"{"userIds":[]}"#)
        }
        defer { ControlledURLProtocol.handler = nil }
        try await store.loadBootstrap()
        XCTAssertEqual(store.meta("gen")?.lastReadSeq, 40)
        XCTAssertEqual(store.meta("gen")?.unread, 0)
    }

    func testLateReadDoesNotClearAnIncomingMention() throws {
        let store = try ControlledURLProtocol.store(user: "me")
        var d = try boot()
        d.conversations[0].lastReadSeq = 35
        d.conversations[0].unread = 5
        d.conversations[0].unreadMentions = 2
        let messages = try (36...40).map { try message("gen", $0, mention: $0 == 37 || $0 == 40) }
        store.seedForTesting(d, conversations: ["gen": ConversationState(messages: messages, loaded: true)])
        XCTAssertTrue(store.applyConfirmedRead("gen", seq: 39, revision: 2, legacyRevision: -1, unreadMentions: 0))
        XCTAssertEqual(store.meta("gen")?.unread, 1)
        XCTAssertEqual(store.meta("gen")?.unreadMentions, 1)
    }
}
