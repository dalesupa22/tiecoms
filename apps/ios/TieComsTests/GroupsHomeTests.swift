import XCTest
@testable import TieComs

/// CH125: Grupos por empresa. Los mismos casos de la web (apps/web/test/groups-home.test.ts), más lo propio del teléfono: los
/// textos de cada tarjeta, lo que se pliega, la página de una comunidad y que se lea en claro y en oscuro.
@MainActor
final class GroupsHomeTests: XCTestCase {
    // MARK: Xertify con grupos propios, con Los Andes, entre varias empresas y en una comunidad
    private typealias J = [String: Any]

    private func chat(_ id: String, _ space: String, _ who: String, _ extra: J = [:]) -> J {
        var j: J = ["id": id, "workspaceId": space, "kind": "group", "name": id, "memberIds": who.split(separator: " ").map(String.init), "lastMessageSeq": 5, "lastReadSeq": 5, "unread": 0,
                    "lastMessageAt": "2026-12-20T10:00:00Z"]
        j.merge(extra) { $1 }
        return j
    }
    private func space(_ id: String, _ orgs: [String], _ extra: J = [:]) -> J {
        var j: J = ["id": id, "name": id, "owningOrgId": orgs[0], "organizationIds": orgs, "memberIds": [String](), "myRole": "member", "createdAt": ""]
        j.merge(extra) { $1 }
        return j
    }
    private func spaces(community: J = ["color": NSNull(), "announcementsId": NSNull()], people: [String] = []) -> [J] {
        [space("casa", ["x"], ["isOrgHome": true]), space("rel", ["x", "andes"]), space("rel-2", ["x", "andes"]), space("rel-ros", ["x", "ros"]), space("espera", ["x"], ["counterpartName": "Nestlé"]),
         space("red", ["x", "andes", "ros"], ["community": community, "memberIds": people])]
    }
    /// `me`: quién mira, y desde qué empresa.
    private func world(_ chats: [J], _ spaces: [J]? = nil, me: (id: String, org: String) = ("danny", "x")) throws -> BootstrapDTO {
        func org(_ id: String, _ name: String) -> J { ["id": id, "name": name, "colorBg": "#dcd0f2", "colorFg": "#3b2a5a"].merging(id == me.org ? ["myRole": "owner"] : [:]) { $1 } }
        func who(_ id: String, _ org: String) -> J { ["id": id, "name": id, "kind": "human", "orgId": org] }
        let j: J = [
            "contract": "x", "serverTime": "", "me": ["id": me.id, "name": me.id, "primaryOrgId": me.org],
            "organizations": [org("x", "Xertify"), org("andes", "Universidad de los Andes"), org("ros", "Universidad del Rosario"), org("kig", "Kiggu")],
            "people": [who("danny", "x"), who("ana", "x"), who("james", "andes"), who("vale", "andes"), who("camila", "ros"), who("moni", "kig")],
            "workspaces": spaces ?? self.spaces(), "conversations": chats,
        ]
        return try JSONDecoder().decode(BootstrapDTO.self, from: try JSONSerialization.data(withJSONObject: j))
    }
    private func build(_ d: BootstrapDTO) -> GroupsHome { GroupsHome.build(d, Naming.groupRows(d), people: GroupsHome.people(d)) }
    private func ids(_ rows: [GroupRow]?) -> String { (rows ?? []).map(\.id).joined(separator: ", ") }
    private func name(_ b: GroupBox) -> String { b.company?.name ?? "varias" }
    /// «empresa [sus grupos] +[los que comparte con otras]» de cada tarjeta, en orden.
    private func draw(_ d: BootstrapDTO, unreadOnly: Bool = false) -> [String] {
        build(d).cards(unreadOnly: unreadOnly).map { "\(name($0)) [\(ids($0.shown(unreadOnly: unreadOnly)))]" + ($0.also.isEmpty ? "" : " +[\(ids($0.also))]") }
    }
    private func rail(_ d: BootstrapDTO) -> [String] { let h = build(d); return (h.own.filter { $0.count > 0 } + h.companies + h.communities).map { "\(name($0)) \($0.news.chats)" } }
    private func inSpanish(_ body: () throws -> Void) rethrows { let was = L10n.choice; L10n.choice = .es; defer { L10n.choice = was }; try body() }

    // MARK: Una tarjeta por empresa

    func testEachGroupGoesWithWhoIsReallyInsideAndMineGoesFirst() throws {
        let d = try world([chat("Marketing", "casa", "danny ana"), chat("Finanzas", "rel", "danny james"), chat("Soporte", "rel-2", "danny james"), chat("Diplomas", "rel-ros", "danny camila")])
        XCTAssertEqual(draw(d), ["Xertify [Marketing]", "Universidad de los Andes [Finanzas, Soporte]", "Universidad del Rosario [Diplomas]", "Nestlé []", "red []"])
    }

    func testMyCompanyWithoutGroupsDoesNotTakeTheFirstPlace() throws {
        XCTAssertEqual(draw(try world([chat("Finanzas", "rel", "danny james")])), ["Universidad de los Andes [Finanzas]", "Nestlé []", "red []", "Xertify []"])
    }

    func testSeveralCompaniesGoApartAndAreReachedFromEachOne() throws {
        let d = try world([chat("Comité", "rel", "danny james camila"), chat("Mesa", "rel", "danny james camila moni"), chat("Finanzas", "rel", "danny james")]), h = build(d)
        XCTAssertEqual(draw(d), ["Universidad de los Andes [Finanzas] +[Comité, Mesa]", "Nestlé []", "varias [Comité, Mesa]", "red []", "Xertify []"])
        // Con Rosario y con Kiggu solo coincido ahí: no gastan tarjeta, pero tocar su nombre abre su perfil y ahí están.
        XCTAssertEqual(h.companies.map { "\(name($0)) \($0.count)" }, ["Universidad de los Andes 3", "Universidad del Rosario 2", "Kiggu 1", "Nestlé 0"])
        XCTAssertEqual(ids(h.box("kig")?.also), "Mesa")
    }

    func testOneOfMyHouseWithSomeoneFromOutsideIsStillMine() throws {
        let h = build(try world([chat("Producto", "casa", "danny ana moni"), chat("Feria", "casa", "danny james moni")]))
        XCTAssertEqual([ids(h.own[0].rows), ids(h.own[0].also)], ["Producto", "Feria"])
        XCTAssertEqual(ids(h.box("kig")?.also), "Feria, Producto")
        XCTAssertEqual(ids(h.several?.rows), "Feria")
    }

    func testMyOwnChannelAboutACompanyGoesWithIt() throws {
        let h = build(try world([chat("Renovación", "rel", "danny ana", ["kind": "internal", "internalOrgId": "x"])]))
        XCTAssertEqual(ids(h.box("andes")?.rows), "Renovación")
        XCTAssertTrue(h.own[0].rows.isEmpty)
    }

    func testACommunityIsAnotherStory() throws {
        let h = build(try world([chat("Dudas", "red", "danny james camila moni")]))
        XCTAssertEqual(ids(h.communities[0].rows), "Dudas")
        XCTAssertNil(h.several)
        XCTAssertEqual(h.companies.map(name), ["Nestlé"])
    }

    func testACompanyThatHasNotJoinedYet() throws {
        let b = try XCTUnwrap(build(try world([chat("Piloto", "espera", "danny")])).box("pending:nestle"))
        XCTAssertEqual(b.company?.isPending, true); XCTAssertEqual(b.space?.id, "espera", "ahí se crea el siguiente grupo con ella"); XCTAssertEqual(ids(b.rows), "Piloto")
        XCTAssertTrue(b.canInvite)
    }

    // MARK: Cada lado ve a la otra empresa

    private var all: [J] {
        [chat("Marketing", "casa", "danny ana"), chat("Finanzas", "rel", "danny james", ["unread": 2]), chat("Renovación", "rel", "danny ana", ["kind": "internal", "internalOrgId": "x"]),
         chat("Comité", "rel", "danny james camila", ["unread": 1]), chat("Diplomas", "rel-ros", "danny camila"), chat("Dudas", "red", "danny james camila", ["unread": 4])]
    }
    /// Lo que el servidor le manda a cada quien: sus grupos y los espacios donde está.
    private func seen(by id: String, _ org: String) throws -> BootstrapDTO {
        let mine = all.filter { ($0["memberIds"] as! [String]).contains(id) }, places = Set(mine.map { $0["workspaceId"] as! String })
        return try world(mine, spaces().filter { places.contains($0["id"] as! String) }, me: (id, org))
    }
    private func said(_ d: BootstrapDTO, _ id: String, within: String? = nil) throws -> String? {
        let r = try XCTUnwrap(Naming.groupRows(d).first { $0.id == id })
        return r.who.line(title: Naming.title(d, r.conv), within: within).map { w in
            (w.lock ? "🔒 " : "") + (w.plus ? "+ " : "") + (w.parts.isEmpty ? w.text : w.parts.map { w.several ? Companies.brief($0.name) : Companies.short($0.name) }.joined(separator: " + "))
                + (w.lock ? " · " + L("co.inside") : "") + (w.more > 0 ? " + \(w.more)" : "")
        }
    }

    func testDannyFromXertify() throws {
        XCTAssertEqual(draw(try world(all)), ["Xertify [Marketing]", "Universidad de los Andes [Finanzas, Renovación] +[Comité]", "Universidad del Rosario [Diplomas] +[Comité]", "Nestlé []", "varias [Comité]", "red [Dudas]"])
    }

    func testJamesFromLosAndesSeesXertify() throws {
        let d = try seen(by: "james", "andes")
        XCTAssertEqual(draw(d), ["Xertify [Finanzas] +[Comité]", "varias [Comité]", "red [Dudas]", "Universidad de los Andes []"])
        XCTAssertEqual(try said(d, "Comité"), "Xertify + Rosario")
        XCTAssertEqual(build(d).box("x")?.kind, .company, "Xertify es de fuera para quien es de Los Andes")
        XCTAssertEqual(build(d).own.map(\.id), ["andes"])
    }

    func testCamilaFromRosarioSeesXertify() throws {
        let d = try seen(by: "camila", "ros")
        XCTAssertEqual(draw(d), ["Xertify [Diplomas] +[Comité]", "varias [Comité]", "red [Dudas]", "Universidad del Rosario []"])
        XCTAssertEqual(Naming.groupRows(d).first { $0.id == "Comité" }?.who.others.map(\.name).sorted(), ["Universidad de los Andes", "Xertify"])
    }

    func testTheNumberOnEachFaceIsWhatIsInside() throws {
        XCTAssertEqual(rail(try world(all)), ["Xertify 0", "Universidad de los Andes 2", "Universidad del Rosario 1", "Nestlé 0", "red 1"])
        XCTAssertEqual(rail(try seen(by: "james", "andes")), ["Xertify 2", "Universidad del Rosario 1", "red 1"])
    }

    // MARK: Nada salta de lugar

    func testANewMessageDoesNotMoveTheCompaniesPinningDoes() throws {
        func order(_ c: J = [:]) throws -> [String] { build(try world([chat("A", "rel", "danny james"), chat("B", "rel", "danny james"), chat("C", "rel-ros", "danny camila", c)])).companies.map(name) }
        XCTAssertEqual(try order(), ["Universidad de los Andes", "Universidad del Rosario", "Nestlé"])
        XCTAssertEqual(try order(["unread": 9, "unreadMentions": 2, "lastMessageAt": "2026-12-22T10:00:00Z"]), try order())
        XCTAssertEqual(try order(["pinnedAt": "2026-12-01T00:00:00Z"]).first, "Universidad del Rosario")
    }

    func testInsidePinnedAndUnreadGoFirst() throws {
        let d = try world([chat("viejo", "rel", "danny james", ["lastMessageAt": "2026-12-01T00:00:00Z"]), chat("nuevo", "rel", "danny james", ["lastMessageAt": "2026-12-21T00:00:00Z"]),
                           chat("sin leer", "rel", "danny james", ["unread": 1]), chat("fijado", "rel", "danny james", ["pinnedAt": "2026-12-02T00:00:00Z"])])
        XCTAssertEqual(ids(build(d).box("andes")?.rows), "fijado, sin leer, nuevo, viejo")
    }

    /// Lo que hace que un mensaje nuevo solo vuelva a pintar su tarjeta: las demás quedan iguales a como estaban.
    func testOnlyTheCompanyWithNewsChanges() throws {
        func home(_ unread: Int) throws -> GroupsHome { build(try world([chat("A", "rel", "danny james"), chat("B", "rel", "danny james"), chat("C", "rel-ros", "danny camila", ["unread": unread])])) }
        let first = try home(0), after = try home(1)
        XCTAssertEqual(first, try home(0))
        XCTAssertEqual(after.box("andes"), first.box("andes"))
        XCTAssertNotEqual(after.box("ros"), first.box("ros"))
        let desk = GroupsDesk(), names = GroupNames(d: try world([]), version: 1, day: .distantPast)
        func card(_ h: GroupsHome, _ id: String) -> GroupCard {
            let b = h.box(id)!
            return GroupCard(card: GroupCardData(box: b, lines: GroupLine.list(b.rows, issues: [:], folds: []), also: nil, folded: false, unreadOnly: false), names: names, desk: desk)
        }
        XCTAssertTrue(card(first, "andes") == card(after, "andes"), "su tarjeta no se vuelve a pintar")
        XCTAssertFalse(card(first, "ros") == card(after, "ros"))
    }

    func testUnreadOnlyLeavesWhatIsMissing() throws {
        let d = try world([chat("Marketing", "casa", "danny ana"), chat("Finanzas", "rel", "danny james", ["unread": 3]), chat("Soporte", "rel", "danny james"), chat("Diplomas", "rel-ros", "danny camila"),
                           chat("Comité", "rel", "danny james camila", ["unread": 1])])
        XCTAssertEqual(draw(d, unreadOnly: true), ["Universidad de los Andes [Finanzas] +[Comité]", "varias [Comité]"])
        inSpanish { XCTAssertEqual(build(d).cards(unreadOnly: true).first?.summary(d), "3 grupos · james, vale", "la tarjeta sigue diciendo cuántos son en total") }
    }

    func testAnnouncementsGoFirstEvenIfAnotherGroupHasNews() throws {
        let d = try world([chat("Dudas", "red", "danny james", ["unread": 5]), chat("Avisos", "red", "danny james")], spaces(community: ["announcementsId": "Avisos"]))
        XCTAssertEqual(ids(build(d).communities[0].rows), "Avisos, Dudas")
        let rows = build(d).communities[0].rows
        XCTAssertEqual(rows.map { $0.who.sign($0.conv) }, ["megaphone.fill", "number"])
    }

    // MARK: Lo que tengo con una empresa

    private func withAndes() throws -> BootstrapDTO {
        try world([chat("Finanzas", "rel", "danny james vale"), chat("Soporte", "rel", "danny james", ["unread": 1]), chat("Comité", "rel", "danny vale camila"),
                   chat("Renovación", "rel", "danny ana", ["kind": "internal", "internalOrgId": "x"]), chat("Dudas", "red", "danny james")])
    }

    func testItsProfileSplitsItsGroupsTheSharedOnesAndTheOnesItDoesNotSee() throws {
        let b = try XCTUnwrap(build(try withAndes()).box("andes"))
        XCTAssertEqual([ids(b.own), ids(b.also), ids(b.inside)], ["Soporte, Finanzas", "Comité", "Renovación"])
        XCTAssertEqual(b.people.map(\.id), ["james", "vale"], "primero con quien más grupos comparto")
        XCTAssertEqual(b.count, 4)
        XCTAssertEqual(b.inside.map { $0.who.sign($0.conv) }, ["lock.fill"])
    }

    func testInsideACompanyItsNameIsNotRepeated() throws {
        let d = try withAndes()
        try inSpanish {
            XCTAssertEqual([try said(d, "Finanzas"), try said(d, "Comité"), try said(d, "Dudas"), try said(d, "Renovación")], ["U. de los Andes", "Los Andes + Rosario", "red", "🔒 U. de los Andes · interno"])
            XCTAssertEqual([try said(d, "Finanzas", within: "andes"), try said(d, "Comité", within: "andes"), try said(d, "Comité", within: "ros"), try said(d, "Dudas", within: "community:red")],
                           [nil, "+ U. del Rosario", "+ U. de los Andes", nil])
        }
    }

    func testWhereIAmOnlyAGuestThereIsNothingToCreate() throws {
        let d = try world([chat("Entrega", "ajeno", "danny moni")], [space("casa", ["x"], ["isOrgHome": true]), space("ajeno", ["kig", "andes"], ["myRole": "guest"])])
        let b = try XCTUnwrap(build(d).box("kig"))
        XCTAssertTrue(b.guest); XCTAssertEqual(b.kind, .company); XCTAssertFalse(b.canCreate); XCTAssertFalse(b.canInvite)
        inSpanish { XCTAssertEqual(b.tag, "Invitado") }
    }

    func testNewGroupStartsWithTheRightCompany() throws {
        let h = build(try world([chat("Comité", "rel", "danny james camila moni"), chat("Marketing", "casa", "danny ana")])), desk = GroupsDesk()
        func opened(_ id: String) -> String? { desk.create(h.box(id)!); defer { desk.sheet = nil }; return desk.sheet?.id }
        XCTAssertEqual(opened("andes"), GroupsSheet.newGroup(.company("andes")).id)
        XCTAssertEqual(opened("ros"), GroupsSheet.newGroup(.company("ros")).id)
        XCTAssertEqual(opened("kig"), GroupsSheet.newGroup(.withCompany("Kiggu")).id, "aún no hay relación: el primer grupo la abre")
        XCTAssertEqual(opened("x"), GroupsSheet.newGroup(.org("x")).id)
        XCTAssertNil(opened("shared"))
    }

    // MARK: Comunidades

    func testWhatACommunityBringsBesidesItsChats() throws {
        let b = build(try world([], spaces(community: ["requests": 2, "more": 3, "anon": ["unread": 7, "rooms": [["id": "r1", "name": "Confesiones"]]], "boards": [["id": "b1"]], "store": ["items": 5, "due": 1]]))).communities[0]
        XCTAssertEqual([b.requests, b.more], [2, 3])
        XCTAssertEqual(b.count, 0, "los grupos anónimos, los tableros y la tienda no tienen pantalla aquí: ni una línea ni un número")
        XCTAssertEqual(b.news.chats, 0)
        let old = build(try world([])).communities[0]
        XCTAssertEqual([old.requests, old.more], [0, 0], "un servidor anterior no los manda")
    }

    func testAPrivateGroupIsRecognized() throws {
        let got = try ["private", "hidden", "closed", "open", "everyone", "announcements"].map { a in try XCTUnwrap(world([chat("g", "red", "danny", ["communityAccess": a])]).conversations.first).isPrivateHere }
        XCTAssertEqual(got, [true, true, true, false, false, false], "«closed» es como lo llamaba el servidor anterior")
    }

    private func page(_ groups: [J], more: J = [:]) throws -> CommunityDTO {
        let j: J = ["id": "red", "name": "Red", "description": "Para todos", "icon": "🎓", "color": "#0A7C87", "canManage": false, "adminIds": ["ana"], "memberIds": ["danny", "james", "camila", "vale"],
                    "groups": groups.enumerated().map { i, g in ["conversationId": "g\(i)", "name": "g\(i)", "description": "", "access": "open", "memberCount": 3, "joined": false, "lastMessageAt": NSNull(), "avatarUrl": NSNull()].merging(g) { $1 } }]
        return try JSONDecoder().decode(CommunityDTO.self, from: try JSONSerialization.data(withJSONObject: j.merging(more) { $1 }))
    }

    func testCommunityPagePutsEachGroupInItsPlace() throws {
        let c = try page([["access": "announcements", "joined": true], ["joined": true], ["access": "private", "joined": true], ["access": "open"], ["access": "everyone"], ["access": "private", "requested": true], ["access": "hidden"], ["access": "algo nuevo"]])
        func ids(_ g: [CommunityGroupDTO]) -> [String] { g.map(\.id) }
        XCTAssertEqual([ids(c.news), ids(c.yours), ids(c.open), ids(c.closed)], [["g0"], ["g1", "g2"], ["g3", "g4"], ["g5", "g6", "g7"]], "lo que no se conoce no se abre sin permiso")
        XCTAssertEqual(c.info.icon, "🎓"); XCTAssertEqual(c.info.color, "#0A7C87")
    }

    func testAPublicGroupThatRemovedMeMustBeAskedFor() throws {
        let c = try page([["access": "open"], ["access": "open", "mustAsk": true], ["access": "everyone", "mustAsk": false], ["access": "private"], ["access": "open", "mustAsk": true, "requested": true]])
        XCTAssertEqual(c.groups.map(\.mustAsk), [false, true, false, false, true], "un servidor anterior no lo manda")
        XCTAssertEqual(c.groups.map(\.asksToEnter), [false, true, false, true, true], "sin permiso solo se entra a uno público del que no me sacaron")
        XCTAssertEqual(c.open.map(\.id), ["g0", "g1", "g2", "g4"], "sigue entre los públicos, como en la web"); XCTAssertEqual(c.closed.map(\.id), ["g3"])
        XCTAssertTrue(c.groups[4].requested, "ya pedida se puede retirar")
    }

    func testCommunityGroupSaysWhoIsInOrWhoDecides() throws {
        let d = try world([])
        let c = try page([["access": "announcements"], ["memberCount": 1, "description": "Dudas"], ["access": "private", "hosts": ["ana", "vale"]], ["access": "private", "hosts": ["ana"], "joined": true], ["access": "private", "hosts": ["nadie"]]])
        inSpanish {
            XCTAssertEqual(c.groups.map { $0.about(d) }, ["Lo leen todas las personas. Escribe quien administra.", "Dudas · 1 persona", "administra ana y vale", "3 personas", "3 personas"])
            XCTAssertEqual(c.groups[1].title(nil), "g1")
        }
        let news = try page([["access": "announcements", "name": "Avisos"], ["access": "announcements", "name": "Noticias"], ["name": "Avisos"]])
        let was = L10n.choice; L10n.choice = .en; defer { L10n.choice = was }
        XCTAssertEqual(news.groups.map { $0.title(nil) }, ["Announcements", "Noticias", "Avisos"], "solo se traduce el nombre que puso el servidor")
    }

    func testWhoWaitsLongestGoesFirstAndAcceptanceIsNoticed() throws {
        let c = try page([["requests": [["userId": "vale", "at": "2026-12-21T10:00:00Z"]]], ["requests": [["userId": "james", "at": "2026-12-20T10:00:00Z"], ["at": "sin persona"]]]])
        XCTAssertEqual(c.waiting.map(\.id), ["g1|james", "g0|vale"])
        let before = try page([["access": "private", "requested": true], ["access": "private", "requested": true], ["joined": true]]), after = try page([["access": "private", "joined": true], ["access": "private", "requested": true], ["joined": true]])
        XCTAssertEqual(after.accepted(since: before).map(\.id), ["g0"])
        XCTAssertTrue(after.accepted(since: nil).isEmpty, "al abrir la página no se avisa de lo que ya era mío")
    }

    func testMyCompanyGoesFirstInACommunity() throws {
        let d = try world([])
        XCTAssertEqual(CommunityDTO.companies(d, ["camila", "james", "vale", "danny", "nadie"]).map(\.id), ["x", "andes", "ros"])
    }

    // MARK: Lo que dice cada tarjeta

    func testSummaryAndTags() throws {
        try inSpanish {
            let h = build(try world(all, spaces(people: ["danny", "james", "camila"])))
            let d = try world(all, spaces(people: ["danny", "james", "camila"]))
            XCTAssertEqual(h.box("x")?.summary(d), "1 grupo · ana"); XCTAssertEqual(h.box("x")?.tag, "Tu empresa")
            XCTAssertEqual(h.box("andes")?.summary(d), "3 grupos · james, vale", "cuenta también los que comparte con otras")
            XCTAssertNil(h.box("andes")?.tag)
            XCTAssertEqual(h.several?.summary(d), "1 grupo · Los Andes, Rosario"); XCTAssertEqual(h.several?.name, "Entre varias empresas")
            XCTAssertEqual(h.communities[0].summary(d), "1 grupo · 3 personas de 3 empresas"); XCTAssertEqual(h.communities[0].tag, "Comunidad")
            XCTAssertEqual(h.box("pending:nestle")?.summary(d), "aún no entra"); XCTAssertEqual(h.box("pending:nestle")?.tag, "Pendiente")
            XCTAssertEqual(h.box("andes")?.name, "U. de los Andes")
            XCTAssertEqual(h.box("andes")?.spoken(["3 grupos"], news: h.box("andes")!.news), "Universidad de los Andes, 3 grupos, 2 chats sin leer", "VoiceOver lee el nombre completo")
        }
    }

    func testSearchFindsByCompanyPersonAndSpace() throws {
        let d = try world(all), rows = Naming.groupRows(d)
        func found(_ q: String) -> Set<String> { Set(Naming.groupRows(d, rows, matching: q).map(\.id)) }
        XCTAssertEqual(found("renovacion"), ["Renovación"], "sin tildes ni mayúsculas")
        XCTAssertEqual(found("CAMILA"), ["Comité", "Diplomas", "Dudas"])
        XCTAssertEqual(found("rosario"), ["Diplomas", "Comité", "Dudas"], "también los que comparte con otras")
        XCTAssertEqual(found("  "), Set(rows.map(\.id)))
        XCTAssertTrue(found("zzz").isEmpty)
    }

    // MARK: Plegar

    func testFoldingCardsAndTasksIsIndependent() {
        var s: Set<String> = [HomeCollapse.issuesKey("Finanzas"), HomeCollapse.alsoKey("andes")]
        HomeCollapse.fold(&s, ["x", "andes"])
        XCTAssertTrue(s.isSuperset(of: ["org:x", "org:andes"])); XCTAssertTrue(HomeCollapse.issuesOpen(s, "Finanzas"), "plegar las tarjetas no toca las tareas")
        HomeCollapse.unfold(&s)
        XCTAssertEqual(s, ["iss:Finanzas"], "y al desplegar quedan como al empezar")
    }

    /// Bajo cada grupo van hasta tres tareas y «+N»; al buscar se abre solo el que tiene una que coincide.
    func testTasksUnderEachGroup() throws {
        func issue(_ id: String) throws -> IssueDTO {
            try JSONDecoder().decode(IssueDTO.self, from: try JSONSerialization.data(withJSONObject: ["id": id, "conversationId": "Finanzas", "title": id, "status": "open", "createdAt": "2026-12-20T10:00:00Z"] as J))
        }
        let rows = Naming.groupRows(try world([chat("Finanzas", "rel", "danny james"), chat("Soporte", "rel-2", "danny james")])), ids = ["Factura", "Pago", "Contrato", "Póliza", "Acta"]
        let issues = ["Finanzas": try ids.map(issue)], open: Set<String> = [HomeCollapse.issuesKey("Finanzas")]
        XCTAssertEqual(GroupLine.list(rows, issues: issues, folds: []).map(\.id), ["Finanzas", "Soporte"], "plegadas, solo el chip")
        guard case .group(_, let chip?, let opened) = GroupLine.list(rows, issues: issues, folds: [])[0] else { return XCTFail("sin chip") }
        XCTAssertEqual(chip.count, 5); XCTAssertFalse(chip.expanded); XCTAssertFalse(opened)
        let lines = GroupLine.list(rows, issues: issues, folds: open)
        XCTAssertEqual(lines.map(\.id), ["Finanzas", "iss-Factura", "iss-Pago", "iss-Contrato", "more-Finanzas", "Soporte"])
        XCTAssertEqual(lines[3], .issue(issues["Finanzas"]![2], last: false), "la guía sigue hasta «+2 tareas»"); XCTAssertEqual(lines[4], .moreIssues("Finanzas", 2))
        XCTAssertEqual(GroupLine.list(rows, issues: issues, folds: [], query: "poliza").map(\.id), ["Finanzas", "iss-Póliza", "Soporte"])
        guard case .group(_, let none, _) = lines[5] else { return XCTFail("sin fila") }
        XCTAssertNil(none, "sin tareas no hay chip")
    }

    /// Lo que se ve al abrir sin red es la copia guardada: nada de la comunidad se puede perder ahí.
    func testTheCommunitySurvivesTheSavedCopy() throws {
        let d = try world([chat("Avisos", "red", "danny james", ["communityAccess": "announcements"]), chat("Junta", "red", "danny james", ["communityAccess": "private"])],
                          spaces(community: ["description": "Registro", "icon": "🎓", "color": "#0A7C87", "announcementsId": "Avisos", "requests": 2, "more": 3], people: ["danny", "james"]))
        let back = try JSONDecoder().decode(BootstrapDTO.self, from: try JSONEncoder().encode(d))
        XCTAssertEqual(back, d); XCTAssertEqual(build(back).communities, build(d).communities)
        let red = try XCTUnwrap(back.workspaces.first { $0.id == "red" }?.community)
        XCTAssertEqual([red.icon, red.color, red.announcementsId], ["🎓", "#0A7C87", "Avisos"]); XCTAssertEqual([red.requests, red.more], [2, 3])
        XCTAssertEqual(back.conversations.map(\.communityAccess), ["announcements", "private"])
    }

    // MARK: Que se lea

    func testBothTextsReadOnEveryTint() throws {
        let brands = [("#dcd0f2", "#3b2a5a"), ("#e8d5a8", "#4a3a14"), ("#c5d8ee", "#1f3a54"), ("#ecc3d2", "#4d2338"), ("#f0c6b4", "#5a2e1e"), ("#c9dcc9", "#263b29"), ("#1b1917", "#ffffff"), ("#ff0000", "#ffffff"), ("#ffff00", "#000000"), ("#0000ff", "#ffffff")]
        for (bg, fg) in brands + Companies.communityColors.map({ ($0, $0) }) {
            let tint = try XCTUnwrap(Companies.tint(bg: bg, fg: fg))
            for ink: UInt32 in [0x1F1F1F, 0x6B645B] { XCTAssertGreaterThanOrEqual(Companies.contrast(ink, tint.light), 4.5, "\(bg)/\(fg) en claro") }
            for ink: UInt32 in [0xF4F1EA, 0xA8A29A] { XCTAssertGreaterThanOrEqual(Companies.contrast(ink, tint.dark), 4.5, "\(bg)/\(fg) en oscuro") }
        }
        for css in Companies.communityColors { XCTAssertTrue(Companies.lightInk(on: css), "la letra blanca se lee en \(css)") }
        XCTAssertFalse(Companies.lightInk(on: "#ffff00"))
    }
}
