import XCTest
@testable import TieComs

/// CH125: en un grupo la gente puede escribir en anónimo. El servidor manda una sola cuenta para todas esas personas y, en cada
/// mensaje, el alias con el que firmó (docs de la web: apps/web/src/ui.tsx, authorOf · authorShort · sameAuthor · isNobody).
@MainActor
final class AliasTests: XCTestCase {
    private typealias J = [String: Any]
    private let wolf: J = ["key": "k1", "name": "Lobo coral", "nameEn": "Coral Wolf", "emoji": "🐺", "color": "#F2695C"]
    private let deer: J = ["key": "k2", "name": "Ciervo índigo", "nameEn": "Indigo Deer", "emoji": "🦌", "color": "#4F56D8"]
    private let account: J = ["id": AnonAliasDTO.userId, "name": "Anónimo", "kind": "agent", "orgId": NSNull()]

    private func message(_ id: String, _ alias: J?, author: String = AnonAliasDTO.userId, at: String = "2026-12-22T10:00:00Z", _ extra: J = [:]) throws -> MessageDTO {
        var j: J = ["id": id, "conversationId": "dudas", "seq": 1, "authorId": author, "kind": "text", "body": "¿Quién aprueba?", "createdAt": at]
        if let alias { j["anon"] = alias }
        return try JSONDecoder().decode(MessageDTO.self, from: try JSONSerialization.data(withJSONObject: j.merging(extra) { $1 }))
    }
    private func boot(last: J? = nil, kind: String = "group") throws -> BootstrapDTO {
        var c: J = ["id": "dudas", "workspaceId": "red", "kind": kind, "name": "Dudas técnicas", "memberIds": ["danny", "james"], "lastMessageSeq": 5, "lastReadSeq": 5, "unread": 0]
        if let last { c["lastHumanPreview"] = last }
        let j: J = [
            "contract": "x", "serverTime": "", "me": ["id": "danny", "name": "Danny Ochoa", "primaryOrgId": "x"],
            "organizations": [["id": "x", "name": "Xertify", "myRole": "owner"], ["id": "andes", "name": "Universidad de los Andes"]],
            "people": [["id": "danny", "name": "Danny Ochoa", "kind": "human", "orgId": "x"], ["id": "james", "name": "James Ruiz", "kind": "human", "orgId": "andes"], account],
            "workspaces": [J](), "conversations": [c],
        ]
        return try JSONDecoder().decode(BootstrapDTO.self, from: try JSONSerialization.data(withJSONObject: j))
    }
    private func inBoth(_ body: (_ english: Bool) throws -> Void) rethrows {
        let was = L10n.choice; defer { L10n.choice = was }
        for lang in [L10n.Choice.es, .en] { L10n.choice = lang; try body(lang == .en) }
    }

    func testTheAliasSignsInMyLanguage() throws {
        let d = try boot(), m = try message("m1", wolf), person = try message("m2", nil, author: "james")
        try inBoth { en in
            let name = en ? "Coral Wolf" : "Lobo coral", line = Naming.authorLine(d, m)
            XCTAssertEqual(Naming.author(d, m), name, "la cita, reenviar, responder y gg")
            XCTAssertEqual(line.name, name); XCTAssertNil(line.org, "un alias no dice de qué empresa es")
            XCTAssertEqual(m.anon?.signature, "🐺 " + name, "el aviso, como lo manda el servidor")
            var half = wolf; half["nameEn"] = nil
            XCTAssertEqual(try message("m3", half).anon?.shown, "Lobo coral", "sin traducción, el nombre que hay")
        }
        XCTAssertEqual(Naming.author(d, person), "James Ruiz")
        XCTAssertEqual(Naming.authorLine(d, person).org, "Universidad de los Andes")
        XCTAssertNil(Naming.author(d, try message("m4", nil, author: "ya-no-esta")))
    }

    func testTwoAliasesInARowAreNotOnePerson() throws {
        let first = try message("m1", wolf), same = try message("m2", wolf, at: "2026-12-22T10:01:00Z"), other = try message("m3", deer, at: "2026-12-22T10:01:30Z")
        XCTAssertFalse(ChatGrouping.startsRun(previous: first, current: same), "el mismo alias sigue su racha")
        XCTAssertTrue(ChatGrouping.startsRun(previous: same, current: other), "otro alias vuelve a decir quién es")
        XCTAssertTrue(ChatGrouping.startsRun(previous: other, current: try message("m4", nil, at: "2026-12-22T10:02:00Z")))
        XCTAssertFalse(ChatGrouping.startsRun(previous: try message("m5", nil, author: "james"), current: try message("m6", nil, author: "james", at: "2026-12-22T10:01:00Z")))
    }

    func testTheListShowsTheWholeAlias() throws {
        let said: J = ["seq": 5, "authorId": AnonAliasDTO.userId, "anon": wolf, "body": "¿Quién aprueba?", "createdAt": "2026-12-22T10:00:00Z"]
        try inBoth { en in
            let d = try boot(last: said)
            XCTAssertEqual(Naming.rowPreview(d, d.conversations[0]), (en ? "Coral Wolf" : "Lobo coral") + ": ¿Quién aprueba?", "«Lobo» a secas no dice cuál")
        }
        let d = try boot(last: ["seq": 5, "authorId": "james", "body": "Listo"])
        XCTAssertEqual(Naming.rowPreview(d, d.conversations[0]), "James: Listo", "de una persona, su primer nombre")
        XCTAssertEqual(HumanPreview(try message("m1", wolf)).anon?.key, "k1", "el que acaba de llegar también")
    }

    func testThereIsNobodyBehindAnAlias() throws {
        let d = try boot(), c = d.conversations[0], m = try message("m1", wolf)
        XCTAssertTrue(m.isAnonymous); XCTAssertTrue(try message("m2", nil).isAnonymous, "lo guardado por una versión anterior llega sin alias")
        XCTAssertFalse(try message("m3", nil, author: "james").isAnonymous)
        XCTAssertFalse(MentionText.candidates(d, c, query: "", messages: [m]).contains { $0.id == AnonAliasDTO.userId })
        XCTAssertTrue(MentionText.outsiders(d, c, query: "anon").isEmpty)
        XCTAssertFalse(Naming.peopleByOrg(d, query: "").flatMap(\.people).contains { $0.id == AnonAliasDTO.userId }, "ni en «Mensaje nuevo»")
        XCTAssertTrue(QuickSearch.people(d, query: "Anónimo").isEmpty)
        XCTAssertFalse(SideLogic.suggestions(d, candidates: d.people.filter { $0.kind == "human" }, message: m).contains { $0.id == AnonAliasDTO.userId }, "ni en un sidechat")
        XCTAssertTrue(GroupsHome.people(d).values.joined().allSatisfy { $0.id != AnonAliasDTO.userId }, "ni en la gente de una empresa")
    }

    func testTheAliasSurvivesTheSavedCopy() throws {
        let m = try message("m1", wolf)
        XCTAssertEqual(try JSONDecoder().decode(MessageDTO.self, from: try JSONEncoder().encode(m)), m)
        let d = try boot(last: ["seq": 5, "authorId": AnonAliasDTO.userId, "anon": deer, "body": "Hola"])
        XCTAssertEqual(try JSONDecoder().decode(BootstrapDTO.self, from: try JSONEncoder().encode(d)).conversations[0].lastHumanPreview?.anon?.emoji, "🦌")
    }

    func testNoticesTellAliasesApart() {
        func id(_ name: String, _ author: String = AnonAliasDTO.userId) -> String? {
            let p = PushPayload(userInfo: ["aps": ["alert": ["title": "Dudas técnicas", "subtitle": name, "body": "Hola"]], "conversationId": "dudas", "authorId": author, "authorName": name])!
            return CommunicationNotification.intent(payload: p, authorId: author, image: nil).sender?.customIdentifier
        }
        XCTAssertEqual(PushPayload.anonymousId, AnonAliasDTO.userId)
        XCTAssertNotEqual(id("🐺 Lobo coral"), id("🦌 Ciervo índigo")); XCTAssertEqual(id("🐺 Lobo coral"), id("🐺 Lobo coral"))
        XCTAssertEqual(id("James Ruiz", "james"), "james")
    }

    /// Los doce colores que reparte el servidor (modules/anon-words.ts), sobre el fondo del chat, una hoja y una fila.
    func testEveryAliasNameReads() throws {
        for css in ["#3B82F6", "#22A06B", "#8B5CF6", "#14A89A", "#F07A1C", "#F2695C", "#4F56D8", "#B07BE8", "#2FA9E0", "#C93FBE", "#9A6A35", "#E55A96"] {
            let ink = try XCTUnwrap(Companies.ink(bg: css, fg: css))
            for bg: UInt32 in [0xFDFAF7, 0xFFFFFF, 0xF2F2F7] { XCTAssertGreaterThanOrEqual(Companies.contrast(ink.light, bg), 4.5, "\(css) en claro") }
            for bg: UInt32 in [0x141414, 0x1F1F1F, 0x1C1C1E] { XCTAssertGreaterThanOrEqual(Companies.contrast(ink.dark, bg), 4.5, "\(css) en oscuro") }
        }
    }
}

/// CH125 (75): el iPhone solo escribe con mi nombre; y lo que se revisó de grupos y empresas.
@MainActor
final class PhoneNameTests: XCTestCase {
    private typealias J = [String: Any]
    private let base = URL(string: "https://mock.chaggu.test")!

    override func setUp() { MockURLProtocol.routes = [:]; MockURLProtocol.requests = []; MockURLProtocol.httpRequests = [] }

    private func dec<T: Decodable>(_ t: T.Type, _ j: J) throws -> T { try JSONDecoder().decode(t, from: try JSONSerialization.data(withJSONObject: j)) }
    private func bootJSON(_ ids: [String] = ["dudas", "abierto"]) -> J {
        ["contract": "x", "serverTime": "", "me": ["id": "yo", "name": "Danny Ochoa", "primaryOrgId": "x"],
         "organizations": [["id": "x", "name": "Xertify", "myRole": "owner"]], "workspaces": [J](), "people": [J](),
         "conversations": ids.map { ["id": $0, "kind": "group", "name": $0, "canPost": true, "anonAllowed": $0 == "dudas", "memberIds": ["yo"]] as J }]
    }
    private func store(answer: Bool? = nil, asked: (() -> Void)? = nil) throws -> AppStore {
        let s = AppStore(baseURL: base, secrets: MemorySecretStore(), outbox: OutboxStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
                         feedback: nil, session: MockURLProtocol.session())
        s.seedForTesting(try dec(BootstrapDTO.self, bootJSON()))
        s.nameAlertShowing = { true }
        s.namePrompt = { _, _, done in asked?(); if let answer { done(answer) } }
        return s
    }
    private var posts: [String] { MockURLProtocol.httpRequests.filter { $0.httpMethod == "POST" }.compactMap { $0.url?.path } }

    func testNothingLeavesWithMyNameWithoutAsking() throws {
        var asked = 0
        let no = try store(answer: false) { asked += 1 }
        XCTAssertNil(no.send("dudas", body: "¿Quién aprueba?"))
        XCTAssertEqual(asked, 1); XCTAssertTrue(no.pending.isEmpty, "con «no», no queda ni en la cola")
        XCTAssertNotNil(no.send("abierto", body: "Hola"), "donde no hay anónimo no se pregunta")
        XCTAssertEqual(asked, 1)

        let yes = try store(answer: true) { asked += 1 }
        _ = yes.send("dudas", body: "uno")
        XCTAssertEqual(yes.pending.map(\.body), ["uno"])
        XCTAssertNotNil(yes.send("dudas", body: "dos"), "una vez dicho, sigue")
        XCTAssertEqual(asked, 2)
        yes.enteredBackground()
        XCTAssertTrue(yes.needsNameConsent("dudas"), "al volver a la app puede haber cambiado en la web")
    }

    func testAForwardOfTwoWaitsForOneAnswer() throws {
        var answer: ((Bool) -> Void)?
        let s = try store()
        s.namePrompt = { _, _, done in answer = done }
        _ = s.send("dudas", body: "comentario"); _ = s.send("dudas", body: "lo reenviado")
        XCTAssertTrue(s.pending.isEmpty)
        answer?(true)
        XCTAssertEqual(s.pending.map(\.body), ["comentario", "lo reenviado"])
    }

    func testHavingWrittenWithAnAliasAlsoAsks() throws {
        let s = try store(answer: false)
        XCTAssertFalse(s.needsNameConsent("abierto"))
        s.anonMine["abierto"] = ["k1"]
        XCTAssertTrue(s.needsNameConsent("abierto"), "se apagó el anónimo, pero yo venía escribiendo así")
    }

    func testARequestThatIsNotConfirmedIsNotMade() async throws {
        let s = try store(answer: false)
        do { _ = try await s.createIssue(conversationId: "dudas", title: "Revisar", ownerId: nil, dueDate: nil, originMessageId: nil); XCTFail("no debía salir") }
        catch let e as ApiRequestError { XCTAssertEqual(e.code, "anon_not_sent") }
        XCTAssertTrue(posts.isEmpty)
        do { try await s.requireName(target: "dudas"); XCTFail("gg tampoco") } catch {}
    }

    func testAReplyFromTheNoticeStaysAsADraft() async throws {
        let s = try store(answer: true)
        MockURLProtocol.routes["/api/v1/bootstrap"] = (200, String(decoding: try JSONSerialization.data(withJSONObject: bootJSON()), as: UTF8.self))
        MockURLProtocol.routes["/api/v1/blocks"] = (200, #"{"userIds":[]}"#)
        let url = try XCTUnwrap(DraftStorage.url(server: base.absoluteString, account: "yo", conversation: "dudas"))
        try? FileManager.default.removeItem(at: url)
        defer { try? FileManager.default.removeItem(at: url) }
        s.enteredBackground()
        await s.replyFromNotification("dudas", text: "Yo apruebo")
        XCTAssertFalse(posts.contains { $0.hasSuffix("/messages") })
        XCTAssertEqual(DraftStorage.load(url)?.text, "Yo apruebo")
    }

    func testMyOwnAliasIsNotUnread() throws {
        let s = try store()
        s.anonMine["dudas"] = ["k1"]
        let mine = try dec(MessageDTO.self, ["id": "m", "conversationId": "dudas", "seq": 1, "authorId": AnonAliasDTO.userId, "kind": "text", "body": "x", "createdAt": "2026-12-23T10:00:00Z",
                                             "anon": ["key": "k1", "name": "Panda lila", "emoji": "🐼", "color": "#888888"]])
        XCTAssertTrue(s.isMine(mine))
        XCTAssertEqual(s.asMine([mine], in: "dudas").first?.authorId, "yo")
        s.onConversationEvent(.messageCreated(conversationId: "dudas", eventSeq: 1, message: mine), live: true)
        XCTAssertEqual(s.meta("dudas")?.unread, 0)
    }

    func testLosingAChatTakesItsTasksAndMeetingsAway() async throws {
        let s = try store()
        let issue = try dec(IssueDTO.self, ["id": "i1", "conversationId": "dudas", "title": "Secreta", "status": "open", "ownerId": "yo", "assigneeIds": ["yo"]])
        s.issues = [issue.id: issue]
        s.issuesPath = [.issue("i1")]
        MockURLProtocol.routes["/api/v1/bootstrap"] = (200, String(decoding: try JSONSerialization.data(withJSONObject: bootJSON(["abierto"])), as: UTF8.self))
        MockURLProtocol.routes["/api/v1/blocks"] = (200, #"{"userIds":[]}"#)
        let before = s.scopeRevision
        try await s.loadBootstrap()
        XCTAssertTrue(s.issues.isEmpty); XCTAssertEqual(s.myOpenIssues, 0); XCTAssertTrue(s.issuesPath.isEmpty)
        XCTAssertGreaterThan(s.scopeRevision, before)
    }

    func testAProfileIAmNoLongerAllowedToSeeIsForgotten() async throws {
        let s = try store()
        s.orgProfiles["andes"] = try dec(OrgProfileDTO.self, ["id": "andes", "name": "Los Andes"])
        MockURLProtocol.routes["/api/v1/organizations/andes/profile"] = (500, #"{"error":{"code":"x","message":"x"}}"#)
        await s.loadOrgProfile("andes")
        XCTAssertNotNil(s.orgProfiles["andes"], "un tropiezo no borra")
        MockURLProtocol.routes["/api/v1/organizations/andes/profile"] = (403, #"{"error":{"code":"forbidden","message":"no"}}"#)
        await s.loadOrgProfile("andes")
        XCTAssertNil(s.orgProfiles["andes"])
    }

    func testLinksAfterSigningUp() throws {
        XCTAssertEqual(AppStore.groupAfterSignup("/c/01a605cb-1"), "01a605cb-1")
        XCTAssertNil(AppStore.groupAfterSignup("/invite/abc"))
        XCTAssertNil(AppStore.groupAfterSignup("/c/../x"))
        XCTAssertNil(AppStore.groupAfterSignup(nil))
        let s = try store()
        s.handle(.signup(orgToken: "tok-1"))
        XCTAssertEqual(s.inviteToken, "tok-1", "con sesión, la invitación al equipo se abre")
    }

    func testAnInvitationSaysItIsACommunity() throws {
        let p = try dec(InvitationPreviewDTO.self, ["workspaceName": "Red", "valid": true, "community": ["description": "Registro", "memberCount": 8]])
        XCTAssertTrue(p.isCommunity); XCTAssertEqual(p.communityMembers, 8); XCTAssertEqual(p.community?.description, "Registro")
        XCTAssertFalse(try dec(InvitationPreviewDTO.self, ["workspaceName": "Red", "valid": true]).isCommunity)
    }

    func testLeftoverPapersAreErasedAndTheShareListKnowsAboutAliases() throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("papeles-prueba", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data("x".utf8).write(to: folder.appendingPathComponent("RUT.pdf"))
        AppStore.clearPapers()
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.path))
        let targets = ShareTargets.targets(try dec(BootstrapDTO.self, bootJSON()))
        XCTAssertEqual(try JSONDecoder().decode([ShareTargets.Target].self, from: try JSONEncoder().encode(targets)).map(\.anonAllowed), [true, false])
    }
}
