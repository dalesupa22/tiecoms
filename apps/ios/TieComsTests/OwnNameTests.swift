import XCTest
@testable import TieComs

/// CH125 (docs/REGISTRO.md): entrar desde un enlace, también con un correo personal, y quien está a su nombre no es una empresa.
@MainActor
final class OwnNameTests: XCTestCase {
    private typealias J = [String: Any]
    private let base = URL(string: "https://mock.chaggu.test")!
    private let session = #"{"accessToken":"a","accessExpiresAt":"2099-01-01T00:00:00.000Z","refreshToken":"r","sessionId":"s","user":{"id":"laura","name":"Laura","kind":"human","primaryOrgId":"solo"}}"#

    override func setUp() async throws {
        MockURLProtocol.routes = [:]; MockURLProtocol.requests = []; MockURLProtocol.httpRequests = []
        for path in ["/login", "/signup", "/sso/exchange", "/apple/complete"] { MockURLProtocol.routes[AuthRoutes.base + path] = (200, session) }
        MockURLProtocol.routes[AuthRoutes.base + "/apple/challenge"] = (200, #"{"challengeId":"challenge-1","nonce":"n","expiresAt":"2099-01-01T00:00:00.000Z"}"#)
        MockURLProtocol.routes[AuthRoutes.base + "/apple/link/challenge"] = (200, #"{"challengeId":"challenge-1","nonce":"n","expiresAt":"2099-01-01T00:00:00.000Z"}"#)
        MockURLProtocol.routes[AuthRoutes.base + "/apple/link/complete"] = (200, #"{"linked":true}"#)
        MockURLProtocol.routes["/api/v1/bootstrap"] = (200, try json(laura([group("Soporte", "ajena")])))
        MockURLProtocol.routes["/api/v1/blocks"] = (200, #"{"userIds":[]}"#)
        MockURLProtocol.routes["/api/v1/invitations/ABC/accept"] = (200, #"{"workspaceId":"ajena","conversationIds":["Soporte"]}"#)
    }

    private func dec<T: Decodable>(_ t: T.Type, _ j: J) throws -> T { try JSONDecoder().decode(t, from: try JSONSerialization.data(withJSONObject: j)) }
    private func json(_ j: J) throws -> String { String(decoding: try JSONSerialization.data(withJSONObject: j), as: UTF8.self) }
    private func store(_ d: BootstrapDTO? = nil) -> AppStore {
        let s = AppStore(baseURL: base, secrets: MemorySecretStore(), outbox: OutboxStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)),
                         feedback: nil, session: MockURLProtocol.session(), appleIdentitySecrets: MemorySecretStore(), appleCredentialChecker: FakeAppleCredentialChecker())
        if let d { s.seedForTesting(d) }
        return s
    }
    private func body(_ path: String) -> J { MockURLProtocol.requests.last { $0.path == path }?.body ?? [:] }
    private func inSpanish(_ body: () throws -> Void) rethrows { let was = L10n.choice; L10n.choice = .es; defer { L10n.choice = was }; try body() }

    private func group(_ id: String, _ space: String, _ people: [String] = ["laura", "danny"]) -> J { ["id": id, "workspaceId": space, "kind": "group", "name": id, "memberIds": people, "unread": 0] }
    /// Laura entró con su correo personal: «solo» es suyo, y en Xertify es invitada.
    private func laura(_ chats: [J], me: String = "laura") -> J {
        func org(_ id: String, _ name: String, _ more: J = [:]) -> J { ["id": id, "name": name].merging(more) { $1 } }
        func space(_ id: String, _ orgs: [String], _ role: String, _ more: J = [:]) -> J {
            ["id": id, "name": id, "owningOrgId": orgs[0], "organizationIds": orgs, "memberIds": ["laura", "danny"], "myRole": role, "createdAt": ""].merging(more) { $1 }
        }
        let mine = me == "laura"
        return ["contract": "x", "serverTime": "", "me": ["id": me, "name": mine ? "Laura Pineda" : "Danny", "kind": "human", "primaryOrgId": mine ? "solo" : "x"],
                "organizations": [org("solo", "Laura Pineda", ["personId": "laura"].merging(mine ? ["myRole": "owner"] : [:]) { $1 }), org("x", "Xertify", mine ? [:] : ["myRole": "owner"])],
                "people": [["id": "laura", "name": "Laura Pineda", "kind": "human", "orgId": NSNull(), "guest": mine], ["id": "danny", "name": "Danny", "kind": "human", "orgId": "x"]],
                "workspaces": [space("ajena", ["x"], mine ? "guest" : "member"), space("suyo", mine ? ["solo"] : ["solo", "x"], "member", mine ? ["isOrgHome": true] : [:])], "conversations": chats]
    }
    private func boxes(_ d: BootstrapDTO) -> [String] {
        let h = GroupsHome.build(d, Naming.groupRows(d), people: GroupsHome.people(d))
        return (h.own + h.companies).map { "\($0.name) \($0.rows.map(\.conv.id)) \($0.tag ?? "-")" }
    }

    // MARK: No es una empresa

    /// Los mismos casos de la web (groups-home.test.ts): sin grupos propios no hay tarjeta mía; con ellos, «Mis grupos».
    func testWhoEntersOnTheirOwnHasNoCompany() throws {
        try inSpanish {
            let d = try dec(BootstrapDTO.self, laura([group("Soporte", "ajena")]))
            XCTAssertEqual(boxes(d), ["Xertify [\"Soporte\"] Invitado"])
            let own = try dec(BootstrapDTO.self, laura([group("Soporte", "ajena"), group("Bocetos", "suyo", ["laura"])]))
            XCTAssertEqual(boxes(own), ["Mis grupos [\"Bocetos\"] -", "Xertify [\"Soporte\"] Invitado"])
            let box = try XCTUnwrap(GroupsHome.build(own, Naming.groupRows(own), people: [:]).own.first)
            XCTAssertNil(box.viewLabel, "no hay perfil que abrir: su nombre pliega"); XCTAssertFalse(box.canInviteHere, "no hay equipo"); XCTAssertTrue(box.canCreate)
            XCTAssertNil(Naming.org(d, "solo")); XCTAssertNil(SelfSearch.mePerson(d).orgId)
            XCTAssertEqual(QuickSearch.companies(d, query: "laura").map(\.name), []); XCTAssertEqual(QuickSearch.companies(d, query: "xert").map(\.name), ["Xertify"])
            XCTAssertEqual(Naming.notificationTitle(own, try XCTUnwrap(own.conversations.last)), "Bocetos", "ni en los avisos")
        }
    }

    /// Visto por quien trabaja con ella: una persona, no una tarjeta de empresa con perfil.
    func testOthersSeeAPerson() throws {
        try inSpanish {
            let d = try dec(BootstrapDTO.self, laura([group("Soporte", "ajena"), group("Bocetos", "suyo")], me: "danny"))
            let row = try XCTUnwrap(Naming.groupRows(d).first { $0.conv.id == "Bocetos" }), who = try XCTUnwrap(row.who.others.first)
            XCTAssertEqual(who.personId, "laura"); XCTAssertEqual(who.people, 1); XCTAssertEqual(who.name, "Laura Pineda"); XCTAssertEqual(who.icon, "person")
            let desk = CompanyDesk(), s = store(d)
            desk.open("solo", s); XCTAssertEqual(desk.card?.person, "laura", "tocarla abre su ficha"); desk.open("x", s); XCTAssertNil(desk.card?.person)
            var back = 0; desk.card = nil; desk.below = "person:laura"; desk.back = { back += 1 }
            desk.open("solo", s); XCTAssertNil(desk.card); XCTAssertEqual(back, 1, "si su ficha es la de abajo, se vuelve a ella")
            XCTAssertEqual(Naming.peopleByOrg(d, query: "").map(\.name), ["A su nombre, sin empresa"]); XCTAssertEqual(AddInvite.personLine(d, d.people[0]), "Sin empresa")
            XCTAssertEqual(QuickSearch.companies(d, query: "laura").map(\.name), [])
        }
    }

    /// Ni «Configura tu empresa» ni invitar a su equipo.
    func testNothingAsksForACompanyThatIsNotThere() throws {
        var j = laura([group("Taller", "rel")])
        j["workspaces"] = [["id": "rel", "name": "rel", "owningOrgId": "x", "organizationIds": ["x", "solo"], "memberIds": ["laura", "danny"], "myRole": "member", "createdAt": ""]]
        let d = try dec(BootstrapDTO.self, j), chat = try XCTUnwrap(d.conversations.first)
        XCTAssertEqual(CompanySetups.all(d).count, 0)
        XCTAssertFalse(AddInvite.chips(d, chat).contains { if case .myOrg = $0.kind { true } else { false } })
        // La misma persona con una empresa sí los tiene.
        j["organizations"] = [["id": "solo", "name": "Pineda SAS", "myRole": "owner"], ["id": "x", "name": "Xertify"]]
        let firm = try dec(BootstrapDTO.self, j)
        XCTAssertEqual(CompanySetups.all(firm).count, 1); XCTAssertTrue(AddInvite.chips(firm, chat).contains { if case .myOrg = $0.kind { true } else { false } })
    }

    // MARK: Crear la cuenta desde un enlace

    func testWhatEachServerAllows() throws {
        func doors(_ o: J?, _ way: SignupWay? = nil) throws -> SignupDoors { SignupDoors(try o.map { try dec(SignupOptionsDTO.self, $0) }, way) }
        let old = try doors(nil); XCTAssertTrue(old.form && old.google && old.microsoft && !old.closed, "un servidor anterior: todo como antes")
        XCTAssertEqual(try doors(["mode": "invite", "mail": true, "google": true]).closed, true)
        for way in [SignupWay.team, .me, .many] {
            let guest = try doors(["mode": "invite", "google": true], way); XCTAssertTrue(guest.form && guest.google && !guest.microsoft && !guest.closed)
        }
        // Lo que alguien hizo a su nombre: con un enlace hace falta confirmar un correo de empresa; a un correo personal no le abre cuenta.
        let work = try doors(["mode": "corporate", "google": true], .work); XCTAssertTrue(!work.form && work.google && !work.closed)
        XCTAssertTrue(try doors(["mode": "corporate", "mail": true], .work).form)
        XCTAssertTrue(try doors(["mode": "open", "mail": true, "google": true], .account).closed); XCTAssertTrue(try doors(nil, .account).closed)
        let noMail = try doors(["mode": "corporate", "google": true, "microsoft": true]); XCTAssertTrue(!noMail.form && noMail.google && !noMail.closed, "sin correo que salga, solo con Google o Microsoft")
        XCTAssertTrue(try doors(["mode": "corporate"]).closed); XCTAssertTrue(try doors(["mode": "corporate", "mail": true]).form)
    }

    /// Contraseña, Google o Microsoft y Apple: el servidor sabe de qué invitación viene. Vincular Apple a mi cuenta no viene de ninguna.
    func testTheServerKnowsWhichLinkTheyCameFrom() async throws {
        let s = store()
        s.rememberAfterLogin(.invite("AB C/1"))
        try await s.signup(name: "Laura", email: " laura@gmail.com ", password: "x", orgName: nil, orgInviteToken: nil, title: nil)
        XCTAssertEqual(body("/api/v1/auth/signup")["next"] as? String, "/invite/AB%20C%2F1"); XCTAssertNil(body("/api/v1/auth/signup")["orgName"])

        let team = store()
        _ = try await team.loginWithApple(orgInviteToken: "EQ-1", authorizer: FakeAppleAuthorizer())
        XCTAssertEqual(body("/api/v1/auth/apple/challenge")["next"] as? String, "/signup?org=EQ-1")
        let apple = store(); apple.rememberAfterLogin(.invite("ABC"))
        _ = try await apple.loginWithApple(authorizer: FakeAppleAuthorizer())
        XCTAssertEqual(body("/api/v1/auth/apple/challenge")["next"] as? String, "/invite/ABC")
        apple.rememberAfterLogin(.invite("ABC"))
        _ = try await apple.loginWithApple(linking: true, authorizer: FakeAppleAuthorizer())
        XCTAssertNil(body("/api/v1/auth/apple/link/challenge")["next"])

        let pkce = PKCE.generate(), url = SSOAuthenticator.startURL(base: base, provider: .google, deviceId: "d", pkce: pkce, next: "/invite/ABC")
        XCTAssertEqual(URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "next" }?.value, "/invite/ABC")
        XCTAssertNil(URLComponents(url: SSOAuthenticator.startURL(base: base, provider: .google, deviceId: "d", pkce: pkce), resolvingAgainstBaseURL: false)?.queryItems?.first { $0.name == "next" })
        let alone = store()
        try await alone.signup(name: "Ana", email: "ana@e.co", password: "x", orgName: "E", orgInviteToken: nil, title: nil)
        XCTAssertNil(body("/api/v1/auth/signup")["next"], "por su lado no dice nada")
    }

    /// Crear la cuenta desde la invitación es aceptarla: cae en el grupo. Quien ya tenía cuenta la ve y decide.
    func testCreatingTheAccountLandsInTheGroup() async throws {
        func entered(_ s: AppStore) async { for _ in 0..<200 where s.inviteToken == nil && s.homePath.isEmpty { try? await Task.sleep(nanoseconds: 10_000_000) } }
        let new = store(); new.rememberAfterLogin(.invite("ABC")); new.joinOnEntry = "ABC"
        try await new.signup(name: "Laura", email: "laura@gmail.com", password: "x", orgName: nil, orgInviteToken: nil, title: nil)
        await entered(new)
        XCTAssertEqual(new.homePath, [.conversation("Soporte")]); XCTAssertNil(new.inviteToken)

        let known = store(); known.rememberAfterLogin(.invite("ABC"))
        try await known.login(email: "laura@gmail.com", password: "x")
        await entered(known)
        XCTAssertEqual(known.inviteToken, "ABC"); XCTAssertEqual(known.homePath, [])

        // La invitación se venció mientras tanto: la cuenta queda y su pantalla dice qué pasó.
        MockURLProtocol.routes["/api/v1/invitations/ABC/accept"] = (409, #"{"error":{"code":"conflict","message":"Ya se usó"}}"#)
        let late = store(); late.rememberAfterLogin(.invite("ABC")); late.joinOnEntry = "ABC"
        try await late.signup(name: "Laura", email: "laura@gmail.com", password: "x", orgName: nil, orgInviteToken: nil, title: nil)
        await entered(late)
        XCTAssertEqual(late.status, .ready); XCTAssertEqual(late.inviteToken, "ABC")
    }

    func testTheInvitationSaysWhereTheyAreGoing() throws {
        let groups = try dec(InvitationPreviewDTO.self, ["workspaceName": "Relación", "groupNames": ["Soporte", "Pagos"], "valid": true])
        XCTAssertEqual(groups.target, "Soporte, Pagos"); XCTAssertFalse(groups.isTeam)
        let red = try dec(InvitationPreviewDTO.self, ["workspaceName": "Red de Registro", "groupNames": ["Avisos"], "community": ["color": NSNull()], "valid": true])
        XCTAssertEqual(red.target, "Red de Registro"); XCTAssertTrue(red.isCommunity)
        let team = try dec(InvitationPreviewDTO.self, ["orgName": "Xertify", "kind": "org", "valid": true])
        XCTAssertEqual(team.target, "Xertify"); XCTAssertTrue(team.isTeam)
        // Con qué llega decide qué correo sirve.
        func way(_ j: J) throws -> SignupWay { try dec(InvitationPreviewDTO.self, j).way }
        XCTAssertEqual([groups.way, team.way], [.many, .team]); XCTAssertEqual(try way(["email": "ana@e.co"]), .me); XCTAssertEqual(try way(["email": NSNull()]), .many)
        XCTAssertEqual(try way(["workEmailOnly": true]), .work); XCTAssertEqual(try way(["workEmailOnly": true, "email": "ana@gmail.com"]), .account)
        // Quién invita, comprobado o no. Sin el dato, o si invita a su nombre, no se dice nada.
        XCTAssertNil(groups.proof); XCTAssertNil(try dec(InvitationPreviewDTO.self, ["invitedByOrg": "", "invitedByDomain": NSNull()]).proof)
        let fake = try dec(InvitationPreviewDTO.self, ["invitedByOrg": "Banco @banco.com", "invitedByDomain": NSNull()]).proof
        XCTAssertEqual(fake?.org, "Banco @banco.com"); XCTAssertNil(fake?.domain)
        XCTAssertEqual(try dec(InvitationPreviewDTO.self, ["invitedByOrg": "Xertify", "invitedByDomain": "xertify.co"]).proof?.domain, "xertify.co")
        let colleague = try dec(OrgInvitationPreviewDTO.self, ["orgName": "Xertify", "orgDomain": "xertify.co", "groupNames": ["Finanzas"], "valid": true])
        XCTAssertEqual(colleague.proof?.org, "Xertify"); XCTAssertEqual(colleague.groupNames, ["Finanzas"])
        XCTAssertEqual(DeepLink.parse(URL(string: "https://app.chaggu.com/signup?next=%2Finvite%2FK7QM-4XPA")!), .invite("K7QM-4XPA"))
        XCTAssertEqual(DeepLink.parse(URL(string: "https://app.chaggu.com/signup?next=%2Fagenda")!), .signup(orgToken: nil))
        XCTAssertEqual(DeepLink.parse(URL(string: "https://app.chaggu.com/signup?org=EQ&next=%2Finvite%2FX")!), .signup(orgToken: "EQ"))
    }

    /// `mail` decide si aparece «¿Olvidaste tu contraseña?». Se pide una vez; sin respuesta, la pantalla queda como antes.
    func testTheEntryAsksWhatTheServerCanDo() async throws {
        let s = store()
        await s.loadSignupOptions(); XCTAssertNil(s.signupOptions, "un servidor anterior: 404")
        MockURLProtocol.routes[AuthRoutes.signupOptions] = (200, #"{"mode":"corporate","mail":true,"google":true,"microsoft":false}"#)
        await s.loadSignupOptions(); await s.loadSignupOptions()
        XCTAssertEqual(s.signupOptions, SignupOptionsDTO(mode: "corporate", mail: true, google: true, microsoft: false))
        // La frase nombra solo las cuentas con las que este servidor deja entrar.
        XCTAssertEqual(SignupOptionsDTO(google: true).ssoNames, "Google")
        XCTAssertEqual(SignupOptionsDTO(microsoft: true).ssoNames, "Microsoft")
        XCTAssertEqual(SignupOptionsDTO(google: true, microsoft: true).ssoNames, L("pw.or"))
        XCTAssertFalse(L("signup.aloneSso", ["how": "Google"]).contains("Microsoft"))
        XCTAssertEqual(MockURLProtocol.requests.filter { $0.path == AuthRoutes.signupOptions }.count, 2)
        // La clave no era: se dice con las palabras del servidor, que ya sugiere Google o Microsoft.
        MockURLProtocol.routes[AuthRoutes.base + "/login"] = (401, #"{"error":{"code":"unauthorized","message":"Esa no es la contraseña. ¿Entras con Google?"}}"#)
        do { try await s.login(email: "a@b.co", password: "x"); XCTFail("401") }
        catch { inSpanish { XCTAssertEqual(L10n.errorText(error), "Esa no es la contraseña. ¿Entras con Google?") } }
        // El servidor escribe en español: en inglés, su motivo; si no se conoce, su código; y si tampoco, lo que mandó.
        let L = L10n.choice; L10n.choice = .en; defer { L10n.choice = L }
        func said(_ json: String) -> String { L10n.errorText(APIClient.parseError(Data(json.utf8), status: 403)) }
        XCTAssertEqual(said(#"{"error":{"code":"unauthorized","message":"No","details":{"reason":"wrong_login"}}}"#), "Wrong email or password. If you signed in with Google or Microsoft, use that button.")
        XCTAssertTrue(said(#"{"error":{"code":"invite_needs_work_email","message":"No","details":{"reason":"nuevo"}}}"#).hasPrefix("Someone made this link under their own name"))
        XCTAssertEqual(said(#"{"error":{"code":"nuevo","message":"Algo nuevo"}}"#), "Algo nuevo")
        MockURLProtocol.routes[AuthRoutes.base + "/signup"] = (409, #"{"error":{"code":"email_confirm_sent","message":"Te enviamos un correo","details":{"email":"a@b.co","orgName":"Xertify"}}}"#)
        do { try await s.signup(name: "Ana", email: "a@b.co", password: "x", orgName: nil, orgInviteToken: nil, title: nil); XCTFail("409") }
        catch let e as ApiRequestError { XCTAssertEqual(e.code, "email_confirm_sent"); XCTAssertEqual(e.orgName, "Xertify"); XCTAssertNil(e.joinOrg) }
        XCTAssertEqual(APIClient.parseError(Data(#"{"error":{"code":"email_confirm_sent","details":{"join":{"orgName":"Los Andes","domain":"uniandes.edu.co"}}}}"#.utf8), status: 409).joinOrg, "Los Andes")
    }
}
