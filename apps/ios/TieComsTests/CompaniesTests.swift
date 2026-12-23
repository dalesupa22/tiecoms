import XCTest
@testable import TieComs

private func dec<T: Decodable>(_ t: T.Type, _ s: String) throws -> T { try JSONDecoder().decode(T.self, from: Data(s.utf8)) }

/// CH125: con qué empresa es cada grupo. Los mismos casos de la web (apps/web/test/companies.test.ts), más lo propio del
/// teléfono: qué dice la fila y que una comunidad no rompa nada. Dónde vive cada grupo: GroupsHomeTests.
final class CompaniesTests: XCTestCase {
    private func boot() throws -> BootstrapDTO {
        func org(_ id: String, _ name: String, _ extra: String = "") -> String { ##"{"id":"\##(id)","name":"\##(name)","colorBg":"#dcd0f2","colorFg":"#3b2a5a"\##(extra)}"## }
        func person(_ id: String, _ org: String?, _ kind: String = "human") -> String { #"{"id":"\#(id)","name":"\#(id)","kind":"\#(kind)","orgId":\#(org.map { "\"\($0)\"" } ?? "null")}"# }
        func space(_ id: String, _ orgs: [String], _ extra: String = "") -> String {
            #"{"id":"\#(id)","name":"\#(id)","owningOrgId":"\#(orgs[0])","organizationIds":[\#(orgs.map { "\"\($0)\"" }.joined(separator: ","))],"memberIds":["yo"],"myRole":"member","createdAt":""\#(extra)}"#
        }
        func chat(_ id: String, _ space: String, _ members: String, _ name: String, _ kind: String = "group", _ extra: String = "") -> String {
            #"{"id":"\#(id)","workspaceId":"\#(space)","kind":"\#(kind)","name":"\#(name)","memberIds":[\#(members.split(separator: " ").map { "\"\($0)\"" }.joined(separator: ","))]\#(extra)}"#
        }
        return try dec(BootstrapDTO.self, """
        {"contract":"x","serverTime":"","me":{"id":"yo","name":"Yo","primaryOrgId":"x"},
         "organizations":[\([org("x", "Xertify", #","myRole":"owner""#), org("andes", "Universidad de los Andes", #","logoUrl":"/api/v1/avatars/logo""#), org("ros", "Universidad del Rosario"), org("cons", "Consultora Uno S.A.S.")].joined(separator: ","))],
         "people":[\([person("yo", "x"), person("ana", "x"), person("a1", "andes"), person("a2", "andes"), person("r1", "ros"), person("r2", "ros"), person("r3", "ros"), person("c1", "cons"), person("bot", "ros", "agent"), person("suelto", nil)].joined(separator: ","))],
         "workspaces":[\([space("casa", ["x"], #","isOrgHome":true"#), space("rel", ["x", "andes"]), space("espera", ["x"], #","counterpartName":"Nestlé""#), space("ajena", ["andes"]).replacingOccurrences(of: #""myRole":"member""#, with: #""myRole":"guest""#),
            space("com", ["x", "andes", "ros"], #","community":{"joinMode":"open"}"#), space("tres", ["x", "andes", "ros"], #","community":null"#)].joined(separator: ","))],
         "conversations":[\([
            chat("dev", "casa", "yo ana", "Desarrollo"), chat("visita", "casa", "yo ana r1", "Piloto"),
            chat("fin", "rel", "yo ana a1", "Finanzas"), chat("vacio", "rel", "yo ana", "Arranque"), chat("dentro", "rel", "yo ana", "Notas", "internal", #","internalOrgId":"x""#),
            chat("comite", "rel", "yo a1 r1", "Comité"), chat("mesa", "rel", "yo a1 r1 r2 c1", "Mesa"), chat("ros1", "tres", "yo r1", "Admisiones"),
            chat("compras", "espera", "yo", "Compras"), chat("cohorte", "ajena", "yo", "Cohorte"), chat("general", "com", "yo a1 r1", "General"),
         ].joined(separator: ","))]}
        """)
    }
    private func conv(_ members: String, in space: String? = "rel", _ kind: String = "group") throws -> ConversationDTO {
        try dec(ConversationDTO.self, #"{"id":"c","kind":"\#(kind)","workspaceId":\#(space.map { "\"\($0)\"" } ?? "null"),"memberIds":[\#(members.split(separator: " ").map { "\"\($0)\"" }.joined(separator: ","))]}"#)
    }
    private func names(_ d: BootstrapDTO, _ c: ConversationDTO) -> [String] { Companies.who(d, c).others.map { "\($0.name):\($0.people)" } }
    private func inSpanish(_ body: () throws -> Void) rethrows { let was = L10n.choice; L10n.choice = .es; defer { L10n.choice = was }; try body() }

    // MARK: Con qué empresas es

    func testComesFromWhoIsInsideNotMineNorAgents() throws {
        let d = try boot()
        XCTAssertEqual(names(d, try conv("yo ana a1 a2")), ["Universidad de los Andes:2"])
        XCTAssertEqual(names(d, try conv("yo ana bot suelto", in: "casa")), [])
        XCTAssertEqual(names(d, try conv("yo c1 r1 r2 r3 a1")), ["Universidad de los Andes:1", "Universidad del Rosario:3", "Consultora Uno S.A.S.:1"], "la de la relación primero; luego por personas")
    }

    func testRelationCountsWhileNobodyFromItIsInside() throws {
        let d = try boot()
        XCTAssertEqual(names(d, try conv("yo ana")), ["Universidad de los Andes:0"])
        let waiting = try XCTUnwrap(Companies.who(d, try conv("yo", in: "espera")).others.first)
        XCTAssertEqual(waiting.name, "Nestlé"); XCTAssertNil(waiting.org); XCTAssertEqual(waiting.id, "pending:nestle", "la misma clave de su cabecera")
        XCTAssertEqual(names(d, try conv("yo", in: "ajena")), ["Universidad de los Andes:0"])
        XCTAssertEqual(names(d, try conv("yo c1")), ["Universidad de los Andes:0", "Consultora Uno S.A.S.:1"], "entró antes alguien de otra: sigue siendo con Los Andes")
        XCTAssertEqual(names(d, try conv("yo a1", in: "espera")), ["Universidad de los Andes:1"], "lo escrito a mano cede ante quien ya entró")
        XCTAssertEqual(names(d, try conv("yo r1", in: "tres")), ["Universidad del Rosario:1"])
    }

    func testMyHouseInternalDirectAndCommunity() throws {
        let d = try boot()
        XCTAssertEqual(names(d, try conv("yo ana r1", in: "casa")), ["Universidad del Rosario:1"])
        XCTAssertEqual(names(d, try conv("yo ana", in: "rel", "internal")), [])
        XCTAssertEqual(names(d, try conv("yo r1", in: nil, "direct")), ["Universidad del Rosario:1"])
        XCTAssertEqual(names(d, try conv("yo ana", in: nil, "direct")), [], "un colega: mi empresa se da por hecha")
        XCTAssertEqual(names(d, try conv("yo r1", in: "com")), ["Universidad del Rosario:1"])
        XCTAssertEqual(names(d, try conv("yo", in: "com")), [])
    }

    // MARK: Cómo se escribe

    func testShortAndBriefNames() {
        XCTAssertEqual(["Universidad de los Andes", "Pontificia Universidad Javeriana", "Consultora Uno S.A.S.", "Colsubsidio, S.A.", "Casa", "SAS", "Pepe E.S.P.", "Acme Ltda"].map(Companies.short),
                       ["U. de los Andes", "U. Javeriana", "Consultora Uno", "Colsubsidio", "Casa", "SAS", "Pepe", "Acme"])
        XCTAssertEqual(["Universidad de los Andes", "Universidad del Rosario", "Universidad de la Sabana", "Universidad de Antioquia", "Pontificia Universidad Javeriana", "Kiggu S.A.S.", "U. de K", "Casa"].map(Companies.brief),
                       ["Los Andes", "Rosario", "La Sabana", "Antioquia", "Javeriana", "Kiggu", "U. de K", "Casa"])
    }

    func testOneTwoOrMany() throws {
        let d = try boot()
        XCTAssertEqual(written(Companies.who(d, try conv("yo a1")).line(title: "")), "U. de los Andes")
        XCTAssertEqual(written(Companies.who(d, try conv("yo a1 c1")).line(title: "")), "Los Andes + Consultora Uno")
        XCTAssertEqual(written(Companies.who(d, try conv("yo a1 r1 c1")).line(title: "")), "Los Andes + 2")
        XCTAssertNil(Companies.who(d, try conv("yo ana", in: "casa")).line(title: ""))
    }

    func testInkReadsOnLightAndDark() throws {
        for (bg, fg) in [("#dcd0f2", "#3b2a5a"), ("#e8d5a8", "#4a3a14"), ("#c5d8ee", "#1f3a54"), ("#ecc3d2", "#4d2338"), ("#f0c6b4", "#5a2e1e"), ("#c9dcc9", "#263b29"), ("#1b1917", "#ffffff"), ("#ff0000", "#ff0000")] {
            let ink = try XCTUnwrap(Companies.ink(bg: bg, fg: fg))
            // Los fondos de la web y los de una lista de iOS, normales y presionados.
            for paper: UInt32 in [0xEBE6DC, 0xE0DACE, 0xFFFFFF, 0xF2F2F7] { XCTAssertGreaterThan(Companies.contrast(ink.light, paper), 4.5, "\(bg)/\(fg) en claro") }
            for paper: UInt32 in [0x1B1917, 0x2A2724, 0x000000, 0x1C1C1E] { XCTAssertGreaterThan(Companies.contrast(ink.dark, paper), 4.5, "\(bg)/\(fg) en oscuro") }
        }
        XCTAssertNil(Companies.ink(bg: "azul", fg: "#3b2a5a"), "un color mal escrito no inventa otro: queda el gris del texto")
    }

    // MARK: Lo que dice la fila

    /// Como lo escribe `WithWhoText`.
    private func written(_ line: WithWho?) -> String? {
        line.map { w in
            (w.lock ? "🔒 " : "") + (w.parts.isEmpty ? w.text : w.parts.map { w.several ? Companies.brief($0.name) : Companies.short($0.name) }.joined(separator: " + "))
                + (w.lock ? " · " + L("co.inside") : "") + (w.more > 0 ? " + \(w.more)" : "")
        }
    }
    private func line(_ d: BootstrapDTO, _ id: String, within: String? = nil) throws -> String? {
        let c = try XCTUnwrap(d.conversations.first { $0.id == id })
        return written(Companies.who(d, c).line(title: Naming.title(d, c), within: within))
    }

    func testRowSaysTheCompanyFirst() throws {
        let d = try boot()
        try inSpanish {
            XCTAssertNil(try line(d, "dev"), "de mi gente: nada que aclarar")
            XCTAssertEqual(try line(d, "visita"), "U. del Rosario", "de mi casa, con alguien de fuera")
            XCTAssertEqual(try line(d, "fin"), "U. de los Andes")
            XCTAssertEqual(try line(d, "vacio"), "U. de los Andes", "aunque aún no entre nadie")
            XCTAssertEqual(try line(d, "dentro"), "🔒 U. de los Andes · interno")
            XCTAssertEqual(try line(d, "comite"), "Los Andes + Rosario")
            XCTAssertEqual(try line(d, "mesa"), "Los Andes + 2")
            XCTAssertEqual(try line(d, "compras"), "Nestlé")
            XCTAssertEqual(try line(d, "general"), "com", "la comunidad por su nombre, aunque adentro haya varias empresas")
            // En la tarjeta de su empresa no se repite: solo quién más está. En uno propio basta con su candado.
            XCTAssertNil(try line(d, "fin", within: "andes"))
            XCTAssertNil(try line(d, "general", within: "community:com"))
            XCTAssertEqual(try line(d, "comite", within: "andes"), "U. del Rosario")
            XCTAssertNil(try line(d, "dentro", within: "andes"))
        }
    }

    func testRowDoesNotRepeatWhatTheNameSays() throws {
        let who = Companies.who(try boot(), try conv("yo a1"))
        XCTAssertNil(who.line(title: "Universidad de los Andes - Finanzas"))
        XCTAssertNil(who.line(title: "u. de los andes · pagos"), "tampoco si va con el nombre corto")
        XCTAssertNotNil(who.line(title: "Finanzas"))
    }

    func testVoiceOverSaysFullNamesInBothLanguages() throws {
        let d = try boot()
        func spoken(_ id: String) throws -> String? { Companies.who(d, try XCTUnwrap(d.conversations.first { $0.id == id })).spoken }
        try inSpanish {
            XCTAssertNil(try spoken("dev"))
            XCTAssertEqual(try spoken("fin"), "con Universidad de los Andes")
            XCTAssertEqual(try spoken("comite"), "con Universidad de los Andes y Universidad del Rosario")
            XCTAssertEqual(try spoken("mesa"), "con Universidad de los Andes, Universidad del Rosario y Consultora Uno S.A.S.", "por su nombre, no «+ 2»")
            XCTAssertEqual(try spoken("dentro"), "Universidad de los Andes · interno")
        }
        let was = L10n.choice; L10n.choice = .en; defer { L10n.choice = was }
        XCTAssertEqual(try spoken("comite"), "with Universidad de los Andes and Universidad del Rosario")
    }

    func testCompanyYieldsRoomOnlyWhenTheMessageNeedsIt() {
        func w(_ who: CGFloat, _ said: CGFloat, _ share: CGFloat = 0.54) -> [CGFloat] { let x = WhoLine.widths(304, who: who, said: said, share: share); return [x.who, x.said] }
        XCTAssertEqual(w(100, 50), [100, 50], "caben los dos")
        XCTAssertEqual(w(120, 400), [120, 180], "el mensaje se recorta, la empresa no")
        XCTAssertEqual(w(250, 400), [162, 138], "los dos largos: 54 % y el resto")
        XCTAssertEqual(w(250, 400, 0.76), [228, 72], "varias empresas llevan más")
        XCTAssertEqual(w(250, 60), [240, 60], "un mensaje corto le cede lo que le sobra")
        XCTAssertEqual(WithWho(lock: true).share, 0.9, "uno que ellos no ven lleva candado y «· interno»: que no se corte la empresa")
        XCTAssertEqual(WhoLine.widths(0, who: 50, said: 50, share: 0.54).who, 0)
    }

    // MARK: Bajo el nombre del chat abierto

    private func under(_ d: BootstrapDTO, _ id: String, wide: Bool = false) throws -> String {
        Naming.headerPieces(d, try XCTUnwrap(d.conversations.first { $0.id == id }), wide: wide).map(\.text).joined()
    }
    /// Las que se pueden tocar ahí.
    private func doors(_ d: BootstrapDTO, _ id: String, wide: Bool = false) throws -> [String] {
        Naming.headerPieces(d, try XCTUnwrap(d.conversations.first { $0.id == id }), wide: wide).compactMap { if case .company(let co, _) = $0 { co.id } else { nil } }
    }

    func testTheOpenChatSaysWithWhomAndEachNameOpensIts() throws {
        let d = try boot()
        try inSpanish {
            XCTAssertEqual(try under(d, "fin"), "Universidad de los Andes", "una sola: completa"); XCTAssertEqual(try doors(d, "fin"), ["andes"])
            XCTAssertEqual(try under(d, "dev"), "Xertify", "en uno de mi gente, mi empresa"); XCTAssertEqual(try doors(d, "dev"), ["x"])
            XCTAssertEqual(try under(d, "dentro"), "Universidad de los Andes · interno"); XCTAssertEqual(try doors(d, "dentro"), ["andes"])
            XCTAssertEqual(try under(d, "general"), "com"); XCTAssertEqual(try doors(d, "general"), ["community:com"], "la comunidad abre su página")
            XCTAssertEqual(try under(d, "compras"), "Nestlé"); XCTAssertEqual(try doors(d, "compras"), ["pending:nestle"], "también la que aún no entra")
            XCTAssertEqual(try under(d, "comite"), "Los Andes + Rosario"); XCTAssertEqual(try doors(d, "comite"), ["andes", "ros"], "cada nombre abre la suya")
            // Con tres: por su nombre si caben; si no, la primera y cuántas más.
            XCTAssertEqual(try under(d, "mesa"), "Los Andes + 2"); XCTAssertEqual(try doors(d, "mesa"), ["andes"])
            XCTAssertEqual(try under(d, "mesa", wide: true), "Los Andes + Rosario + Consultora Uno"); XCTAssertEqual(try doors(d, "mesa", wide: true), ["andes", "ros", "cons"])
        }
    }

    func testWhatCanBeOpenedFromAChat() throws {
        let d = try boot()
        func places(_ id: String) throws -> [String] { Companies.who(d, try XCTUnwrap(d.conversations.first { $0.id == id })).places.map(\.id) }
        XCTAssertEqual(try places("mesa"), ["andes", "ros", "cons"], "todas, aunque la fila diga «+ 2»")
        XCTAssertEqual(try places("general"), ["community:com"]); XCTAssertEqual(try places("dentro"), ["andes"]); XCTAssertEqual(try places("dev"), [])
        try inSpanish {
            XCTAssertEqual(Companies.who(d, try conv("yo a1")).places.map(\.viewLabel), ["Ver el perfil de U. de los Andes"])
            XCTAssertEqual(Companies.who(d, try conv("yo", in: "com")).places.map(\.viewLabel), ["Ver la comunidad com"])
        }
    }

    // MARK: Comunidades y logo

    func testCommunityIsNeverTakenForARelation() throws {
        let d = try boot()
        let com = try XCTUnwrap(d.workspaces.first { $0.id == "com" }), three = try XCTUnwrap(d.workspaces.first { $0.id == "tres" })
        XCTAssertTrue(com.isCommunity); XCTAssertFalse(three.isCommunity, "`community: null` no es una comunidad")
        XCTAssertEqual(Naming.placement(d, com), .community(id: "com", name: "com"))
        XCTAssertFalse(Naming.relations(d).contains { $0.workspaces.contains { $0.id == "com" } }, "«Nuevo grupo con Los Andes» no puede caer en ella")
        XCTAssertEqual(try under(d, "general"), "com")
    }

    func testLogoAndCommunitySurviveTheSavedCopy() throws {
        let back = try JSONDecoder().decode(BootstrapDTO.self, from: try JSONEncoder().encode(try boot()))
        XCTAssertEqual(back.organizations.first { $0.id == "andes" }?.logoUrl, "/api/v1/avatars/logo")
        XCTAssertNil(back.organizations.first { $0.id == "ros" }?.logoUrl)
        XCTAssertEqual(back.workspaces.filter(\.isCommunity).map(\.id), ["com"])
        XCTAssertEqual(Naming.groupRows(back), Naming.groupRows(try boot()))
    }
}
