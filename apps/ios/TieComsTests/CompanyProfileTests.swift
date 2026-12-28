import SwiftUI
import XCTest
@testable import TieComs

/// CH125: el perfil de una empresa (docs/GRUPOS.md; apps/web/src/screens/Company.tsx), tocar su nombre en una fila
/// (apps/web/test/name-tap.test.ts) y escribir en anónimo en un grupo cualquiera.
@MainActor
final class CompanyProfileTests: XCTestCase {
    private typealias J = [String: Any]

    override func setUp() { MockURLProtocol.routes = [:]; MockURLProtocol.httpRequests = [] }

    private func dec<T: Decodable>(_ t: T.Type, _ j: J) throws -> T { try JSONDecoder().decode(t, from: try JSONSerialization.data(withJSONObject: j)) }
    private func inSpanish(_ body: () throws -> Void) rethrows { let was = L10n.choice; L10n.choice = .es; defer { L10n.choice = was }; try body() }

    /// Xertify (la mía) con Los Andes, Rosario y Nestlé, que aún no entra. Con Moni, de Kiggu, solo hay una comunidad y un directo.
    private func boot(_ chats: [J] = []) throws -> BootstrapDTO {
        func org(_ id: String, _ name: String) -> J { ["id": id, "name": name].merging(id == "x" ? ["myRole": "owner"] : [:]) { $1 } }
        func who(_ id: String, _ org: String) -> J { ["id": id, "name": id, "kind": "human", "orgId": org] }
        func space(_ id: String, _ orgs: [String], _ extra: J = [:]) -> J {
            ["id": id, "name": id, "owningOrgId": orgs[0], "organizationIds": orgs, "memberIds": ["danny"], "myRole": "member", "createdAt": ""].merging(extra) { $1 }
        }
        func chat(_ id: String, _ space: String?, _ people: String, _ extra: J = [:]) -> J {
            ["id": id, "workspaceId": space ?? NSNull(), "kind": "group", "name": id, "memberIds": people.split(separator: " ").map(String.init), "unread": 0].merging(extra) { $1 }
        }
        return try dec(BootstrapDTO.self, [
            "contract": "x", "serverTime": "", "me": ["id": "danny", "name": "danny", "primaryOrgId": "x"],
            "organizations": [org("x", "Xertify"), org("andes", "Universidad de los Andes"), org("ros", "Universidad del Rosario"), org("kig", "Kiggu S.A.S.")],
            "people": [who("danny", "x"), who("ana", "x"), who("james", "andes"), who("vale", "andes"), who("camila", "ros"), who("moni", "kig")],
            "workspaces": [
                space("casa", ["x"], ["isOrgHome": true]), space("rel", ["x", "andes"]), space("espera", ["x"], ["counterpartName": "Nestlé"]), space("ajena", ["andes"], ["myRole": "guest"]),
                space("Red", ["x"], ["community": ["color": NSNull()], "memberIds": ["danny", "ana", "james", "vale", "moni"]]),
                space("Lectura", ["andes"], ["community": ["color": NSNull()], "memberIds": ["danny", "james"]]),
            ],
            "conversations": [
                chat("Marketing", "casa", "danny ana"), chat("Producto", "casa", "danny ana moni"), chat("Finanzas", "rel", "danny james"), chat("hilo", "rel", "danny james", ["parentId": "Finanzas", "deriveKind": "same"]),
                chat("Avisos", "rel", "danny james", ["canPost": false]), chat("Renovación", "rel", "danny ana", ["kind": "internal", "internalOrgId": "x"]), chat("Comité", "rel", "danny james camila"),
                chat("Cohorte", "ajena", "danny vale"), chat("Piloto", "espera", "danny"), chat("Dudas", "Red", "danny james moni"), chat("moni", nil, "danny moni", ["kind": "direct"]),
            ] + chats,
        ])
    }
    private func home(_ d: BootstrapDTO) -> GroupsHome { GroupsHome.build(d, Naming.groupRows(d), people: GroupsHome.people(d)) }
    private func box(_ d: BootstrapDTO, _ id: String) -> TieComs.GroupBox? { home(d).company(id, d, people: GroupsHome.people(d)) }
    private func store(_ d: BootstrapDTO? = nil) -> AppStore {
        let s = AppStore(baseURL: URL(string: "https://mock.chaggu.test")!, secrets: MemorySecretStore(),
                         outbox: OutboxStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)), feedback: nil, session: MockURLProtocol.session())
        if let d { s.seedForTesting(d) }
        return s
    }

    // MARK: Tocar el nombre en una fila

    /// Las letras: 90 × 20. Los mismos puntos de la web, contados desde su esquina.
    func testOnlyAShortStillTouchOnTheLettersOpensTheCompany() {
        let letters = CGSize(width: 90, height: 20)
        func opens(x: CGFloat = 40, y: CGFloat = 12, s: TimeInterval = 0.09, moved: CGFloat = 0) -> Bool {
            NameTap.opens(.init(seconds: s, moved: moved), at: CGPoint(x: x, y: y), of: letters)
        }
        XCTAssertTrue(opens()); XCTAssertTrue(opens(s: 0.39, moved: 7.9)); XCTAssertTrue(opens(y: 6.1))
        XCTAssertFalse(opens(x: 91), "al lado"); XCTAssertFalse(opens(x: -1)); XCTAssertFalse(opens(y: 21)); XCTAssertFalse(opens(y: -1))
        XCTAssertFalse(opens(y: 5), "pegado al título: el 30 % de arriba es del chat")
        XCTAssertFalse(opens(s: 0.4), "un dedo que se queda"); XCTAssertFalse(opens(moved: 8), "uno que se mueve"); XCTAssertFalse(opens(s: -1))
        XCTAssertFalse(NameTap.opens(nil, at: CGPoint(x: 40, y: 12), of: letters), "sin saber cómo fue el toque, el chat")
        XCTAssertFalse(NameTap.opens(.init(seconds: 0.09, moved: 0), at: CGPoint(x: 40, y: 12), of: .zero), "ni sin saber dónde están las letras")
        XCTAssertEqual(NameTap.zone(CGRect(x: 60, y: 40, width: 90, height: 20)), CGRect(x: 60, y: 46, width: 90, height: 14), "no se agranda hacia ningún lado")
    }

    /// Con VoiceOver, Control por voz o un teclado: activar la fila abre el chat, y cada empresa es una acción aparte.
    func testActivatingTheRowOpensTheChatAndEachCompanyIsAnAction() async throws {
        let was = L10n.choice; L10n.choice = .es; defer { L10n.choice = was }
        // SwiftUI solo arma su árbol de accesibilidad si alguien lo va a leer: como en una prueba de interfaz.
        let lib = dlopen((ProcessInfo.processInfo.environment["IPHONE_SIMULATOR_ROOT"] ?? "") + "/usr/lib/libAccessibility.dylib", RTLD_NOW)
        guard let get = dlsym(lib, "_AXSAutomationEnabled"), let set = dlsym(lib, "_AXSSetAutomationEnabled") else { throw XCTSkip("sin el lector de accesibilidad") }
        let reading = unsafeBitCast(set, to: (@convention(c) (Int32) -> Void).self), before = unsafeBitCast(get, to: (@convention(c) () -> Int32).self)()
        reading(1); defer { reading(before) }
        let d = try boot(), s = store(d), row = try XCTUnwrap(Naming.groupRows(d).first { $0.conv.id == "Comité" })
        final class Log { var opened: [String] = [] }
        let log = Log()
        let view = Button { log.opened.append("chat") } label: {
            HierarchyConvRow(d: d, chat: row.chat, names: RowNames(open: { log.opened.append($0.id) }, chat: { log.opened.append("chat") })) {}.contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityIdentifier("fila").frame(width: 360).environment(s)
        let window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
        window.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        window.rootViewController = UIHostingController(rootView: view); window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await Task.sleep(nanoseconds: 300_000_000)

        func all(_ o: NSObject, _ depth: Int = 0) -> [NSObject] {
            guard depth < 24 else { return [] }
            let inner = (o.accessibilityElements as? [NSObject]) ?? (0..<min(200, max(0, o.accessibilityElementCount() == NSNotFound ? 0 : o.accessibilityElementCount()))).compactMap { o.accessibilityElement(at: $0) as? NSObject }
            return [o] + (inner + ((o as? UIView)?.subviews ?? [])).flatMap { all($0, depth + 1) }
        }
        let id = Selector(("accessibilityIdentifier"))
        let element = try XCTUnwrap(all(window).first { $0.responds(to: id) && $0.value(forKey: "accessibilityIdentifier") as? String == "fila" })
        XCTAssertTrue(element.accessibilityLabel?.contains("con Universidad de los Andes y Universidad del Rosario") == true, element.accessibilityLabel ?? "sin nombre")
        XCTAssertTrue(element.accessibilityActivate()); XCTAssertEqual(log.opened, ["chat"])
        let frame = element.accessibilityFrame, point = element.accessibilityActivationPoint
        XCTAssertLessThan(point.x - frame.minX, 42, "el dedo prestado cae en la foto"); XCTAssertEqual(point.y, frame.midY, accuracy: 2)
        let actions = (element.accessibilityCustomActions ?? []).filter { $0.name.hasPrefix("Ver el perfil") }
        XCTAssertEqual(Set(actions.map(\.name)), ["Ver el perfil de U. de los Andes", "Ver el perfil de U. del Rosario"])
        for a in actions {
            log.opened = []; _ = a.actionHandler?(a)
            XCTAssertEqual(log.opened, [a.name.hasSuffix("Andes") ? "andes" : "ros"], a.name)
        }
    }

    // MARK: Lo que cuenta de sí misma

    func testWhatTheCompanyTellsAboutItself() throws {
        let p = try dec(OrgProfileDTO.self, ["id": "andes", "name": "Universidad de los Andes", "tagline": " Educación superior desde 1948 ", "website": "https://uniandes.edu.co/", "industry": "Educación", "city": "Bogotá",
                                             "size": "", "founded": 1948, "description": "  ", "offers": [["icon": "🎓", "name": "Pregrado", "desc": "", "tag": "Abierto"], ["icon": "sin nombre"], ["name": "Maestrías"]]])
        try inSpanish {
            XCTAssertEqual(p.facts, "Educación · Bogotá · Desde 1948", "lo vacío no deja huecos")
        }
        XCTAssertEqual(p.tagline, "Educación superior desde 1948"); XCTAssertNil(p.description); XCTAssertNil(p.size)
        XCTAssertEqual(p.offers.map(\.name), ["Pregrado", "Maestrías"], "una oferta mal escrita no daña las demás")
        XCTAssertNil(p.offers[0].desc); XCTAssertEqual(p.offers[0].tag, "Abierto"); XCTAssertEqual(p.offers[1].icon, "•")
    }

    func testItsPageIsAlwaysAWebPage() throws {
        func site(_ s: String) throws -> [String]? { try dec(OrgProfileDTO.self, ["id": "x", "website": s]).site.map { [$0.label, $0.url.absoluteString] } }
        XCTAssertEqual(try site("https://uniandes.edu.co/"), ["uniandes.edu.co", "https://uniandes.edu.co/"])
        XCTAssertEqual(try site("uniandes.edu.co/admisiones"), ["uniandes.edu.co/admisiones", "https://uniandes.edu.co/admisiones"])
        XCTAssertEqual(try site("HTTP://kiggu.co"), ["kiggu.co", "HTTP://kiggu.co"])
        for s in ["javascript:alert(1)", "tel:123", "https://", " "] {
            let url = try dec(OrgProfileDTO.self, ["id": "x", "website": s]).site?.url
            XCTAssertTrue(url == nil || ["http", "https"].contains(url!.scheme?.lowercased()), s)
        }
    }

    func testAnOlderServerLeavesWhatIsAlreadyKnownWithoutAnError() async throws {
        let s = store(try boot())
        await s.loadOrgProfile("andes")
        XCTAssertNil(s.orgProfiles["andes"]); XCTAssertNil(s.toast, "404: no se dice nada")
        MockURLProtocol.routes["/api/v1/organizations/andes/profile"] = (200, #"{"id":"andes","tagline":"Desde 1948"}"#)
        await s.loadOrgProfile("andes")
        XCTAssertEqual(s.orgProfiles["andes"]?.tagline, "Desde 1948")
        MockURLProtocol.routes = [:]
        await s.loadOrgProfile("andes")
        XCTAssertEqual(s.orgProfiles["andes"]?.tagline, "Desde 1948", "sin red queda lo último")
    }

    // MARK: Lo que tengo con ella

    func testTheProfileHasItsGroupsSharedOnesAndTheOnesTheyDoNotSee() throws {
        let b = try XCTUnwrap(box(try boot(), "andes"))
        XCTAssertEqual(Set(b.own.map(\.id)), ["Finanzas", "Avisos", "Cohorte"]); XCTAssertEqual(b.also.map(\.id), ["Comité"]); XCTAssertEqual(b.inside.map(\.id), ["Renovación"])
        XCTAssertEqual(b.people.map(\.id), ["james", "vale"], "primero con quien más grupos tengo")
    }

    func testEveryCompanyIKnowHasAProfile() throws {
        let d = try boot()
        XCTAssertEqual(box(d, "x")?.kind, .own)
        XCTAssertEqual(box(d, "pending:nestle")?.rows.map(\.id), ["Piloto"], "la que aún no entra, con lo que haya")
        let kiggu = try XCTUnwrap(box(d, "kig"))
        XCTAssertEqual(kiggu.also.map(\.id), ["Producto"]); XCTAssertEqual(kiggu.people.map(\.id), ["moni"])
        XCTAssertNil(box(d, "nadie"), "«Ya no compartes nada con esta empresa»")
        XCTAssertNil(box(d, "community:Red"), "una comunidad tiene su página, no un perfil")
        XCTAssertNil(box(d, GroupsHome.shared))
        // Sin ningún grupo con ella: solo su gente.
        let alone = try dec(BootstrapDTO.self, ["contract": "x", "serverTime": "", "me": ["id": "danny", "name": "danny", "primaryOrgId": "x"], "organizations": [["id": "kig", "name": "Kiggu"]],
                                                "people": [["id": "moni", "name": "moni", "kind": "human", "orgId": "kig"]], "workspaces": [J](), "conversations": [J]()])
        let b = try XCTUnwrap(box(alone, "kig"))
        XCTAssertEqual(b.count, 0); XCTAssertEqual(b.people.map(\.id), ["moni"]); XCTAssertFalse(b.canInvite)
    }

    func testMeetingsAndTasksAreAskedForWhereICanWrite() throws {
        let d = try boot()
        XCTAssertEqual(Set(try XCTUnwrap(box(d, "andes")).places(d).map(\.id)), ["Finanzas", "Comité"], "ni donde no escribo ni donde soy invitado; tampoco en uno que ellos no ven")
        XCTAssertEqual(try XCTUnwrap(box(d, "pending:nestle")).places(d).map(\.id), ["Piloto"])
    }

    func testMeetingsAndTasksOfTheCompany() throws {
        let d = try boot(), now = Date()
        func meeting(_ id: String, _ chat: String, by: String = "ana", _ people: [String] = ["ana"], hours: Double = 2) throws -> CalendarEventDTO {
            let at = { (h: Double) in now.addingTimeInterval(h * 3600).ISO8601Format() }
            return try dec(CalendarEventDTO.self, ["id": id, "conversationId": chat, "title": id, "organizerId": by, "startsAt": at(hours), "endsAt": at(hours + 1), "status": "scheduled", "createdAt": "", "updatedAt": "",
                                                   "invitees": people.map { ["userId": $0, "rsvp": "yes"] }])
        }
        let events = [try meeting("en su grupo", "Finanzas"), try meeting("en el hilo", "hilo", hours: 3), try meeting("con James en otro", "Dudas", ["james"], hours: 4), try meeting("la organiza Vale", "Comité", by: "vale", hours: 5),
                      try meeting("sin ellos en Comité", "Comité"), try meeting("de mi equipo", "Marketing"), try meeting("la semana pasada", "Finanzas", hours: -170)]
        let andes = try XCTUnwrap(box(d, "andes")), mine = try XCTUnwrap(box(d, "x"))
        let m = AgendaRules.meetings(events, reach: andes.reach(d), now: now)
        XCTAssertEqual(m.next.map(\.id), ["en su grupo", "en el hilo", "con James en otro", "la organiza Vale"]); XCTAssertEqual(m.past.map(\.id), ["la semana pasada"])
        XCTAssertEqual(AgendaRules.meetings(events, reach: mine.reach(d), now: now).next.map(\.id), ["de mi equipo"], "de la mía, solo las de sus grupos")

        func task(_ id: String, _ chat: String?, _ who: String?, by: String = "ana", parent: String? = nil, status: String = "open") throws -> IssueDTO {
            try dec(IssueDTO.self, ["id": id, "title": id, "status": status, "createdBy": by, "assigneeIds": who.map { [$0] } ?? [], "ownerId": who ?? NSNull(), "createdAt": "", "updatedAt": "2026-12-01", "statusSince": "", "commentCount": 0,
                                    "conversationId": chat ?? NSNull(), "parentIssueId": parent ?? NSNull()])
        }
        let tasks = [try task("mía", "Finanzas", "danny"), try task("de James", "Finanzas", "james"), try task("sin nadie", "Finanzas", nil), try task("parte", "Finanzas", "james", parent: "de James"), try task("la que ellos no ven", "Renovación", "ana"),
                     try task("cerrada", "Finanzas", "james", status: "done"), try task("de mi equipo", "Marketing", "ana"), try task("personal", nil, "danny", by: "james")]
        let t = AgendaRules.tasks(tasks, me: "danny", reach: andes.reach(d, tasks: true))
        XCTAssertEqual(t.mine.map(\.id), ["mía"]); XCTAssertEqual(t.theirs.map(\.id), ["de James"], "una parte va con su tarea"); XCTAssertEqual(t.rest.map(\.id), ["sin nadie", "la que ellos no ven"])
    }

    func testCommunitiesInCommon() throws {
        let d = try boot(), andes = try XCTUnwrap(box(d, "andes")), mine = try XCTUnwrap(box(d, "x"))
        XCTAssertEqual(andes.communities(d).map(\.name), ["Red", "Lectura"]); XCTAssertEqual(mine.communities(d).map(\.name), ["Red"], "de la mía, las que organiza")
        XCTAssertEqual(try XCTUnwrap(box(d, "ros")).communities(d).map(\.name), [])
        try inSpanish {
            XCTAssertEqual(andes.communities(d).map(andes.role(in:)), ["2 personas de allá", "La organiza"])
            XCTAssertEqual(mine.communities(d).map(mine.role(in:)), ["5 personas"])
        }
    }

    // MARK: Encontrarla y abrirla

    func testSearchFindsCompaniesFromTwoLetters() throws {
        let d = try boot()
        func found(_ q: String) -> [String] { QuickSearch.companies(d, query: q).map(\.id) }
        XCTAssertEqual(found("u"), [], "con una letra saldría casi cualquiera"); XCTAssertEqual(found("  k "), [])
        XCTAssertEqual(found("nestl"), ["pending:nestle"], "también la que no ha entrado"); XCTAssertEqual(found("NESTLÉ"), ["pending:nestle"])
        XCTAssertEqual(found("universidad"), ["andes", "ros"]); XCTAssertEqual(found("andes"), ["andes"])
        XCTAssertEqual(found("er"), ["andes", "ros", "x"], "la mía, al final")
        XCTAssertEqual(found("red"), [], "una comunidad no es una empresa")
        XCTAssertFalse(QuickSearch.run(d, query: "kiggu").isEmpty)
    }

    func testAnyNameLeadsToTheRightPlace() throws {
        let s = store(try boot()), desk = CompanyDesk()
        s.tab = .home; s.homePath = [.conversation("Finanzas")]
        desk.open("andes", from: "Finanzas", s)
        XCTAssertEqual(desk.card, .init(id: "andes", from: "Finanzas")); XCTAssertEqual(s.homePath, [.conversation("Finanzas")], "es una hoja: no cambia dónde estoy")
        desk.card = nil
        desk.open("community:Red", s)
        XCTAssertNil(desk.card); XCTAssertEqual(s.homePath.last, .community("Red"))
        // James está encima del perfil de Los Andes: su empresa lo trae de vuelta, no abre otro.
        var returned = 0
        desk.below = "company:andes"; desk.back = { returned += 1 }
        desk.open("andes", s)
        XCTAssertNil(desk.card); XCTAssertEqual(returned, 1)
        desk.open("ros", s)
        XCTAssertEqual(desk.card?.id, "ros")
    }

    func testGoingToAChatFromACardDoesNotOpenItTwice() throws {
        let s = store(try boot())
        s.tab = .home; s.homePath = [.conversation("Finanzas"), .details("Finanzas")]
        let before = s.cardsLeft
        s.openChat("Finanzas")
        XCTAssertEqual(s.homePath, [.conversation("Finanzas")], "vuelve al que ya estaba")
        s.openChat("Comité")
        XCTAssertEqual(s.homePath, [.conversation("Finanzas"), .conversation("Comité")])
        s.openChat("Comité")
        XCTAssertEqual(s.homePath.count, 2)
        XCTAssertEqual(s.cardsLeft, before + 3, "cada vez se cierran las fichas, aunque la pila no cambie")
    }

    // MARK: En anónimo, en un grupo cualquiera

    private func said(_ key: String, in chat: String = "Marketing") throws -> MessageDTO {
        try dec(MessageDTO.self, ["id": "m-" + key, "conversationId": chat, "seq": 1, "authorId": AnonAliasDTO.userId, "kind": "text", "body": "Hola", "createdAt": "2026-12-22T10:00:00Z",
                                  "anon": ["key": key, "name": "Lobo coral", "emoji": "🐺", "color": "#F2695C"]])
    }

    func testMyOwnAliasesAreMineAndNeverTouchTheDisk() async throws {
        let s = store(try boot()), path = "/api/v1/anon/conversations/Marketing/me"
        let mine = try said("k1"), other = try said("k2"), elsewhere = try said("k1", in: "Finanzas")
        XCTAssertFalse(s.isOwnAlias(mine), "sin saberlo, de nadie")
        await s.loadAnonMine("Marketing")
        XCTAssertFalse(s.isOwnAlias(mine)); XCTAssertNil(s.toast, "un servidor anterior no es un error")
        // El alias cambia cada día: llegan las claves de varios.
        MockURLProtocol.routes[path] = (200, #"{"alias":{"key":"k1"},"mine":["k0","k1"],"missing":[],"mutedUntil":null}"#)
        await s.loadAnonMine("Marketing")
        XCTAssertTrue(s.isOwnAlias(mine)); XCTAssertFalse(s.isOwnAlias(other)); XCTAssertFalse(s.isOwnAlias(elsewhere), "en cada chat, el suyo")
        XCTAssertFalse(s.isOwnAlias(try dec(MessageDTO.self, ["id": "p", "conversationId": "Marketing", "seq": 2, "authorId": "ana", "kind": "text", "body": "Hola", "createdAt": "2026-12-22T10:00:00Z"])))
        let request = try XCTUnwrap(MockURLProtocol.httpRequests.last { $0.url?.path == path })
        XCTAssertEqual(request.cachePolicy, .reloadIgnoringLocalCacheData, "ni la caché de red guarda quién escribió qué")
        await s.logout()
        XCTAssertTrue(s.anonMine.isEmpty); XCTAssertTrue(s.orgProfiles.isEmpty)
    }

    func testNobodyIsShownTypingWhereAnyoneCanBeAnonymous() throws {
        let chat = { (id: String, on: Bool) -> J in ["id": id, "workspaceId": "casa", "kind": "group", "name": id, "memberIds": ["danny", "ana"], "unread": 0, "anonAllowed": on] }
        let d = try boot([chat("Todos", true), chat("Ventas", false)]), s = store(d)
        XCTAssertTrue(try XCTUnwrap(d.conversation(id: "Todos")).anonAllowed); XCTAssertFalse(try XCTUnwrap(d.conversation(id: "Marketing")).anonAllowed, "un servidor anterior no lo manda")
        for id in ["Todos", "Ventas"] { s.socketEventForTesting("typing", #"{"conversationId":"\#(id)","userId":"ana"}"#) }
        XCTAssertEqual(s.typingNames("Ventas"), ["ana"]); XCTAssertEqual(s.typingNames("Todos"), [])
        XCTAssertTrue(try JSONDecoder().decode(BootstrapDTO.self, from: try JSONEncoder().encode(d)).conversations.first { $0.id == "Todos" }!.anonAllowed, "la copia guardada lo recuerda")
    }

    func testTheNoticesAreReadInMyLanguage() {
        let on = "Ahora aquí puedes escoger si escribes con tu nombre o en anónimo.", off = "Aquí ya no se puede escribir en anónimo."
        let was = L10n.choice; defer { L10n.choice = was }
        L10n.choice = .es
        XCTAssertEqual([on, off].map(L10n.systemText), [on, off])
        L10n.choice = .en
        XCTAssertEqual([on, off].map(L10n.systemText), ["From now on you can choose to write here with your name or anonymously.", "Writing anonymously is no longer possible here."])
        XCTAssertEqual(L10n.systemText("Otra cosa"), "Otra cosa")
    }
}
