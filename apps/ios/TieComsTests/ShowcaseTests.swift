import XCTest
@testable import TieComs

/// CH125: con qué se presenta una empresa o una comunidad (apps/web/test/showcase.test.ts) y el directorio.
@MainActor
final class ShowcaseTests: XCTestCase {
    private typealias J = [String: Any]
    private let base = URL(string: "https://mock.chaggu.test")!

    override func setUp() { MockURLProtocol.routes = [:]; MockURLProtocol.requests = []; MockURLProtocol.httpRequests = [] }

    private func dec<T: Decodable>(_ t: T.Type, _ j: J) throws -> T { try JSONDecoder().decode(t, from: try JSONSerialization.data(withJSONObject: j)) }
    private func json(_ j: J) throws -> String { String(decoding: try JSONSerialization.data(withJSONObject: j), as: UTF8.self) }
    private func offer(_ name: String, _ desc: String = "", _ more: J = [:]) -> J { ["icon": "✨", "name": name, "desc": desc].merging(more) { $1 } }
    private func firm(_ name: String, _ more: J = [:]) throws -> CommunityCompanyDTO { try dec(CommunityCompanyDTO.self, ["id": name, "name": name, "people": 1].merging(more) { $1 }) }
    private func contact(_ topic: String) throws -> OrgContactDTO { try dec(OrgContactDTO.self, ["userId": topic, "name": topic, "topic": topic]) }
    private func paper(_ kind: String, _ on: String?, _ name: String = "x") throws -> OrgDocumentDTO { try dec(OrgDocumentDTO.self, ["id": "p", "kind": kind, "name": name, "type": "application/pdf", "size": 10, "issuedOn": on ?? NSNull()]) }
    private func day(_ y: Int, _ m: Int, _ d: Int) -> Date { Calendar(identifier: .gregorian).date(from: DateComponents(year: y, month: m, day: d, hour: 0, minute: 30))! }
    private func store(_ d: BootstrapDTO? = nil) -> AppStore {
        let s = AppStore(baseURL: base, secrets: MemorySecretStore(), outbox: OutboxStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
                         feedback: nil, session: MockURLProtocol.session())
        if let d { s.seedForTesting(d) }
        return s
    }
    private func boot(_ orgs: [J] = []) throws -> BootstrapDTO {
        try dec(BootstrapDTO.self, ["contract": "x", "serverTime": "", "me": ["id": "yo", "name": "yo", "primaryOrgId": "x"],
                                    "organizations": [["id": "x", "name": "Xertify", "myRole": "owner"], ["id": "andes", "name": "Los Andes"]] + orgs,
                                    "workspaces": [J](), "conversations": [J](), "people": [J]()])
    }
    private func spoken<T>(_ choice: L10n.Choice, _ body: () throws -> T) rethrows -> T { let was = L10n.choice; L10n.choice = choice; defer { L10n.choice = was }; return try body() }

    // MARK: El perfil

    /// Lleno, a medias, vacío y de un servidor que no manda nada de esto: siempre se puede pintar.
    func testAProfileCanBeFullHalfOrEmpty() throws {
        let photo: J = ["id": "f1", "url": "/api/v1/avatars/f1"]
        let full = try dec(OrgProfileDTO.self, ["id": "a", "name": "A", "cover": photo, "logoUrl": "/api/v1/avatars/l", "tagline": "t", "description": "d", "website": "empresa.com",
            "links": ["linkedin.com/company/a", " https://linkedin.com/company/a ", "javascript:alert(1)", "", "https://wa.me/57300"], "color": "#112233",
            "offers": [offer("Diplomas", "Con QR", ["photo": photo, "url": "empresa.com/d"]), ["icon": "sin nombre"]], "gallery": [photo.merging(["caption": "La sede"]) { $1 }, ["id": "sin dirección"]],
            "contacts": [["userId": "u", "name": "Ana", "topic": "Ventas"]], "documents": [["id": "d1", "kind": "rut", "name": "RUT", "type": "application/pdf", "size": 1]]])
        XCTAssertEqual(full.gaps, []); XCTAssertEqual(full.nets.map(\.net), [.linkedin, .whatsapp], "sin repetidos y sin lo que no es de internet")
        XCTAssertEqual(full.site?.label, "empresa.com"); XCTAssertEqual(full.offers.map(\.name), ["Diplomas"], "una mal escrita no daña las demás")
        XCTAssertEqual(full.gallery.map(\.caption), ["La sede"]); XCTAssertEqual(full.documents[0].kind, .rut)
        let half = try dec(OrgProfileDTO.self, ["id": "a", "name": "A", "tagline": "t", "description": "d", "website": "https://a.co", "offers": [offer("A")]])
        XCTAssertEqual(half.gaps, [.cover, .logo, .contacts, .papers], "de lo que más ayuda a lo que menos")
        let empty = try dec(OrgProfileDTO.self, ["id": "a", "name": "A"])
        XCTAssertEqual(empty.gaps, ShowGap.allCases); XCTAssertNil(empty.cover); XCTAssertEqual(empty.nets, []); XCTAssertEqual(empty.facts, "")
        XCTAssertEqual(try dec(OrgProfileDTO.self, ["id": "a", "name": "A", "documents": [["id": "d", "kind": "algo nuevo", "name": "x"]]]).documents[0].kind, .other)
    }

    /// Se guarda en español y se lee en el idioma de cada quien.
    func testTheSizeIsReadInEachLanguage() throws {
        let sizes = ["1–10 personas", "11–50 personas", "51–200 personas", "201–1.000 personas", "Más de 1.000", "Unas 300"]
        XCTAssertEqual(spoken(.en) { sizes.map(OrgProfileDTO.sizeText) }, ["1–10 people", "11–50 people", "51–200 people", "201–1,000 people", "Over 1,000 people", "Unas 300"])
        XCTAssertEqual(spoken(.es) { sizes.map(OrgProfileDTO.sizeText) }, sizes)
    }

    func testOnlyWebAddressesOpen() {
        XCTAssertEqual(["empresa.com", "http://a.co/x", "javascript:alert(1)", "data:text/html,x", "mailto:a@b.co", "", nil].map { WebLink($0)?.url.absoluteString },
                       ["https://empresa.com", "http://a.co/x", nil, nil, nil, nil, nil])
        XCTAssertEqual(WebLink("https://www.empresa.com/carreras/")?.label, "empresa.com/carreras")
        XCTAssertEqual(["co.linkedin.com", "instagram.com", "m.facebook.com", "twitter.com", "youtu.be", "www.tiktok.com", "wa.me", "notlinkedin.com", "x.com.co"].map { SocialNet(host: $0) },
                       [.linkedin, .instagram, .facebook, .x, .youtube, .tiktok, .whatsapp, .web, .web], "por su dominio, no por parecerse")
        XCTAssertEqual(spoken(.es) { WebLink("linkedin.com/a")?.spoken(of: "Los Andes") }, "LinkedIn de Los Andes")
    }

    /// Una cámara de comercio de más de 30 días se avisa; los demás papeles no vencen.
    func testAnOldCertificateIsFlagged() throws {
        let now = day(2026, 12, 22)
        XCTAssertEqual(try ["2026-12-22", "2026-12-21", nil, "2027-01-02", "ayer"].map { try paper("rut", $0).days(now) }, [0, 1, nil, 0, nil])
        XCTAssertEqual(try [paper("existence", "2026-11-22"), paper("existence", "2026-11-21"), paper("rut", "2020-01-01"), paper("existence", nil)].map { $0.isOld(now) }, [false, true, false, false])
        try spoken(.es) {
            XCTAssertEqual(try paper("bank", "2026-12-03").about(now), "Certificación bancaria · De hace 19 días")
            XCTAssertEqual(try paper("bank", "2026-12-21", "Certificacion bancaria 2026").about(now), "De ayer", "el tipo sobra si el nombre ya lo dice")
        }
    }

    func testInterestGoesToWhoeverSells() throws {
        XCTAssertEqual(try [contact("Pagos"), contact("Atención a Clientes")].seller?.topic, "Atención a Clientes")
        XCTAssertEqual(try [contact("Pagos"), contact("Soporte")].seller?.topic, "Pagos"); XCTAssertNil([OrgContactDTO]().seller)
    }

    /// La foto se decodifica al tamaño en que se pinta, no al original.
    func testAPhotoIsDecodedAtTheSizeItIsPainted() async throws {
        let format = UIGraphicsImageRendererFormat(); format.scale = 1
        let big = UIGraphicsImageRenderer(size: CGSize(width: 2400, height: 800), format: format).jpegData(withCompressionQuality: 0.7) { c in UIColor.red.setFill(); c.fill(CGRect(x: 0, y: 0, width: 2400, height: 800)) }
        let small = try XCTUnwrap(ShowPhotos.fit(big, width: 390, height: 130))
        XCTAssertEqual(small.size.width * small.scale, 390, accuracy: 2); XCTAssertEqual(small.size.height * small.scale, 130, accuracy: 2)
        let tall = try XCTUnwrap(ShowPhotos.fit(big, width: 200, height: 200)), side = min(tall.size.width, tall.size.height) * tall.scale
        XCTAssertGreaterThanOrEqual(side, 199, "al recortarla no se ve borrosa"); XCTAssertLessThan(side, 260)
        XCTAssertNil(ShowPhotos.fit(Data("no es una foto".utf8), width: 10, height: 10))
    }

    // MARK: El directorio

    func testTheDirectoryFindsByWhatTheyOffer() throws {
        let all = try [firm("Zeta", ["offers": [offer("Impresión de diplomas", "En papel de seguridad"), offer("Sellos")]]), firm("Impresión Andina"), firm("Beta", ["city": "Medellín", "industry": "Eventos"])]
        func found(_ q: String) -> [String] { Firm.find(all, q).map(\.company.profile.name) }
        XCTAssertEqual(found(""), ["Beta", "Impresión Andina", "Zeta"])
        XCTAssertEqual(Firm.find(all, "impresion").map { [$0.company.profile.name] + $0.hits.map(\.name) }, [["Zeta", "Impresión de diplomas"], ["Impresión Andina"]], "quien lo ofrece va primero")
        XCTAssertEqual(found("papel seguridad"), ["Zeta"]); XCTAssertEqual(found("medellin eventos"), ["Beta"]); XCTAssertEqual(found("catering"), [])
    }

    /// De paso queda lo que cada una cuenta de sí misma, menos la mía: aquí llega incompleta.
    func testTheDirectoryFillsTheProfiles() async throws {
        MockURLProtocol.routes["/api/v1/communities/red/companies"] = (200, try json(["companies": [["id": "andes", "name": "Los Andes", "people": 3, "tagline": "Hola"], ["id": "x", "name": "Xertify", "people": 2], ["sin": "id"]]]))
        let s = store(try boot())
        try await s.loadDirectory("red")
        XCTAssertEqual(s.directories["red"]?.map(\.people), [3, 2]); XCTAssertEqual(s.orgProfiles["andes"]?.tagline, "Hola"); XCTAssertNil(s.orgProfiles["x"])
        do { try await s.loadDirectory("vieja"); XCTFail("404") } catch let e as ApiRequestError { XCTAssertEqual(e.status, 404) }
    }

    // MARK: Pedir algo y abrir un papel

    /// «Me interesa» deja el mensaje escrito, después de lo que ya hubiera, y una sola vez.
    func testTheMessageWaitsInItsChat() throws {
        let s = store(try boot())
        s.prefills = ["c": "Hola, me interesa «Diplomas»."]
        XCTAssertNil(s.takePrefill("otro", after: "")); XCTAssertEqual(s.takePrefill("c", after: " Buenas \n"), "Buenas\nHola, me interesa «Diplomas»."); XCTAssertNil(s.takePrefill("c", after: ""))
        s.prefills = ["c": "Hola"]; XCTAssertEqual(s.takePrefill("c", after: "  \n"), "Hola")
    }

    /// Si el servidor dice que no, se avisa.
    func testAPaperThatIsNotMineDoesNotOpen() async throws {
        MockURLProtocol.routes["/api/v1/organizations/andes/documents/p"] = (403, #"{"error":{"code":"forbidden","message":"Solo para quien tiene un grupo con ellos."}}"#)
        let s = store(try boot()), doc = try paper("rut", nil)
        do { _ = try await s.openPaper(doc, of: "andes"); XCTFail("403") } catch let e as ApiRequestError { XCTAssertEqual(e.status, 403) }
    }

    /// Una comunidad: su vitrina llega con su página; con un servidor anterior no llega y la página sigue igual.
    func testACommunityMayBringItsShowcase() throws {
        let show: J = ["cover": ["id": "f", "url": "/api/v1/avatars/f"], "website": "red.org", "links": ["x.com/red"], "offers": [offer("Encuentro anual")], "gallery": [J]()]
        let with = try dec(CommunityDTO.self, ["id": "red", "name": "Red", "groups": [J](), "show": show, "adminIds": ["ana"]]), old = try dec(CommunityDTO.self, ["id": "red", "name": "Red", "groups": [J]()])
        XCTAssertEqual(with.show?.offers.map(\.name), ["Encuentro anual"]); XCTAssertEqual(with.show?.nets.map(\.net), [.x]); XCTAssertEqual(with.adminIds, ["ana"])
        XCTAssertNil(old.show); XCTAssertEqual(old.adminIds, [])
    }
}
