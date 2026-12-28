import XCTest
@testable import TieComs

/// CH102 (viralidad entre empresas, docs/VIRALIDAD-EMPRESAS.md): «Configura tu empresa» y las tarjetas de bienvenida.
/// Los mismos casos que apps/web/src/company-setup.test.ts.
final class CompanySetupTests: XCTestCase {
    // Xertify (host) invitó a Danna, de Acme, al grupo «Piloto». Danna quedó como admin del espacio.
    private func base() -> [String: Any] {
        [
            "contract": "2026-12-02.1", "serverTime": "2026-12-02T10:00:00Z",
            "me": ["id": "danna", "name": "Danna", "kind": "human", "primaryOrgId": "acme"],
            "organizations": [
                ["id": "acme", "name": "Acme", "myRole": "owner"],
                ["id": "xer", "name": "Xertify"],
            ],
            "people": [
                ["id": "danna", "name": "Danna", "orgId": "acme", "kind": "human"],
                ["id": "cesar", "name": "César", "orgId": "xer", "kind": "human"],
                ["id": "ana", "name": "Ana", "orgId": "acme", "kind": "human"],
            ],
            "workspaces": [
                ["id": "rel", "name": "Acme", "owningOrgId": "xer", "organizationIds": ["xer", "acme"], "memberIds": ["cesar", "danna"],
                 "myRole": "admin", "createdAt": "2026-12-01T00:00:00Z"],
            ],
            "conversations": [
                ["id": "piloto", "workspaceId": "rel", "kind": "group", "memberIds": ["cesar", "danna"], "createdBy": "cesar"],
            ],
        ]
    }

    private func decode(_ raw: [String: Any]) throws -> BootstrapDTO {
        try JSONDecoder().decode(BootstrapDTO.self, from: JSONSerialization.data(withJSONObject: raw))
    }

    private func edit(_ raw: inout [String: Any], _ key: String, _ index: Int, _ f: (inout [String: Any]) -> Void) {
        var list = raw[key] as! [[String: Any]]
        f(&list[index])
        raw[key] = list
    }

    private func append(_ raw: inout [String: Any], _ key: String, _ item: [String: Any]) {
        raw[key] = (raw[key] as! [[String: Any]]) + [item]
    }

    func testGuidesTheInvitedCompanyWithThreePendingStepsAndTheGroupItCameThrough() throws {
        let all = CompanySetups.all(try decode(base()))
        XCTAssertEqual(all.count, 1)
        let s = try XCTUnwrap(all.first)
        XCTAssertEqual(s.workspaceId, "rel")
        XCTAssertEqual(s.orgId, "acme")
        XCTAssertEqual(s.orgName, "Acme")
        XCTAssertEqual(s.hostOrgId, "xer")
        XCTAssertEqual(s.hostName, "Xertify")
        XCTAssertEqual(s.conversationId, "piloto")
        XCTAssertTrue(s.canRename)
        XCTAssertEqual(s.doneCount, 0)
        XCTAssertEqual(s.steps.map(\.key), [.team, .group, .company])
        XCTAssertEqual(s.next, .team)
    }

    func testNeverShowsForTheCompanyThatOpenedTheRelationForOrgHomesOrForGuests() throws {
        var host = base()
        host["me"] = ["id": "cesar", "name": "César", "kind": "human", "primaryOrgId": "xer"]
        host["organizations"] = [["id": "xer", "name": "Xertify", "myRole": "owner"], ["id": "acme", "name": "Acme"]]
        XCTAssertEqual(CompanySetups.all(try decode(host)), [])

        var guest = base()
        edit(&guest, "workspaces", 0) { $0["myRole"] = "guest" }
        XCTAssertEqual(CompanySetups.all(try decode(guest)), [])

        var home = base()
        edit(&home, "workspaces", 0) { $0["isOrgHome"] = true }
        XCTAssertEqual(CompanySetups.all(try decode(home)), [])
    }

    func testMarksEachStepFromWhatAlreadyHappenedAndDisappearsWhenAllAreDone() throws {
        var raw = base()
        edit(&raw, "workspaces", 0) { $0["memberIds"] = ["cesar", "danna", "ana"] } // llegó alguien de mi equipo
        append(&raw, "conversations", ["id": "g2", "workspaceId": "rel", "kind": "group", "memberIds": ["danna"], "createdBy": "danna"])
        let s = try XCTUnwrap(CompanySetups.all(try decode(raw)).first)
        XCTAssertEqual(s.steps.filter(\.done).map(\.key), [.team, .group])
        XCTAssertEqual(s.doneCount, 2)
        XCTAssertEqual(s.next, .company)

        append(&raw, "workspaces", ["id": "rel2", "name": "Beta", "owningOrgId": "acme", "organizationIds": ["acme"], "counterpartName": "Beta",
                                    "memberIds": ["danna"], "myRole": "lead", "createdAt": "2026-12-02T00:00:00Z"])
        XCTAssertEqual(CompanySetups.all(try decode(raw)), [])

        XCTAssertEqual(CompanySetups.all(try decode(base())).first?.doneCount, 0)
    }

    func testAGroupCreatedByTheHostCompanyDoesNotCountAsMineAndRenamingNeedsOrgAdmin() throws {
        var raw = base()
        edit(&raw, "organizations", 0) { $0["myRole"] = "member" }
        let s = try XCTUnwrap(CompanySetups.all(try decode(raw)).first)
        XCTAssertEqual(s.steps.first { $0.key == .group }?.done, false)
        XCTAssertFalse(s.canRename)
    }

    func testSetupForAWorkspaceAndHidingPerDevice() throws {
        let d = try decode(base())
        XCTAssertEqual(CompanySetups.setup(d, workspaceId: "rel")?.orgId, "acme")
        XCTAssertNil(CompanySetups.setup(d, workspaceId: "otro"))
        XCTAssertNil(CompanySetups.setup(d, workspaceId: nil))

        let defaults = try XCTUnwrap(UserDefaults(suiteName: "CompanySetupTests"))
        defaults.removePersistentDomain(forName: "CompanySetupTests")
        XCTAssertEqual(CompanySetups.hidden(defaults), [])
        CompanySetups.hide("rel", defaults: defaults)
        CompanySetups.hide("rel", defaults: defaults)
        XCTAssertEqual(CompanySetups.hidden(defaults), ["rel"])
        XCTAssertEqual(defaults.stringArray(forKey: CompanySetups.hiddenKey), ["rel"])
        defaults.removePersistentDomain(forName: "CompanySetupTests")
    }

    func testWelcomeCardsOnlyWithTheNewFields() {
        // Avisos de siempre (sin los campos nuevos): siguen siendo la línea de texto.
        XCTAssertNil(WelcomeCards.company(["k": "member.joined", "name": "Danna"]))
        XCTAssertNil(WelcomeCards.company(["k": "member.joined", "name": "Danna", "company": "  "]))
        XCTAssertNil(WelcomeCards.group(["k": "group.created", "name": "Piloto"]))
        XCTAssertNil(WelcomeCards.group(["k": "group.created", "name": "Piloto", "with": ""]))
        XCTAssertNil(WelcomeCards.company(["k": "group.created", "company": "Acme"]))

        XCTAssertEqual(WelcomeCards.company(["k": "member.joined", "name": "Danna Ruiz", "company": "Acme", "companyId": "acme", "host": "Xertify"]),
                       .init(name: "Danna Ruiz", company: "Acme", companyId: "acme", host: "Xertify"))
        XCTAssertEqual(WelcomeCards.group(["k": "group.created", "name": "Piloto", "with": "Acme"]), .init(name: "Piloto", with: "Acme"))
        XCTAssertEqual(WelcomeCards.firstName("Danna Ruiz"), "Danna")
        XCTAssertEqual(WelcomeCards.firstName(""), "")
    }

    func testWelcomeCardFromASystemMessage() {
        var m = MessageDTO(id: "m1", conversationId: "piloto", seq: 3, authorId: "danna", clientMessageId: nil, kind: "system",
                           body: #"{"k":"member.joined","name":"Danna","company":"Acme","companyId":"acme","host":"Xertify"}"#,
                           createdAt: "2026-12-02T10:00:00.000Z")
        XCTAssertEqual(WelcomeCards.company(m)?.company, "Acme")
        XCTAssertNil(WelcomeCards.group(m))
        m.kind = "text"
        XCTAssertNil(WelcomeCards.company(m))
    }

    // MARK: Renombrar grupo y ficha de persona

    func testGroupNameIsCleanedLikeTheServer() {
        XCTAssertEqual(AppStore.cleanGroupName("  Piloto   Acme \n"), "Piloto Acme")
        XCTAssertNil(AppStore.cleanGroupName(" a "), "mínimo 2 letras")
        XCTAssertEqual(AppStore.cleanGroupName(String(repeating: "x", count: 130))?.count, 120)
    }

    @MainActor
    func testRenamedNoticeReadsInBothLanguages() {
        let saved = L10n.choice
        defer { L10n.choice = saved }
        let body = #"{"k":"group.renamed","name":"Piloto 2","from":"Piloto"}"#
        L10n.choice = .es
        XCTAssertEqual(L10n.systemText(body), "El grupo ahora se llama «Piloto 2».")
        L10n.choice = .en
        XCTAssertEqual(L10n.systemText(body), "The group is now called “Piloto 2”.")
    }

    func testCommonGroupsAndLocalTimeForThePersonCard() throws {
        var raw = base()
        raw["conversations"] = (raw["conversations"] as! [[String: Any]]) + [
            ["id": "int", "workspaceId": "rel", "kind": "internal", "memberIds": ["cesar", "danna"]],
            ["id": "dm", "kind": "direct", "memberIds": ["cesar", "danna"]],
            ["id": "otro", "workspaceId": "rel", "kind": "group", "memberIds": ["cesar"]],
        ]
        edit(&raw, "people", 1) {
            $0["sleep"] = ["start": "22:00", "end": "07:00", "tz": "America/Bogota"]
            $0["phone"] = "+57 300"; $0["bio"] = "Hola"; $0["company"] = "Xertify SAS"
        }
        let d = try decode(raw)
        XCTAssertEqual(PersonProfile.commonGroups(d, personId: "cesar").map(\.id), ["piloto", "int"], "solo grupos e internos con los dos")
        XCTAssertEqual(PersonProfile.commonGroups(d, personId: "danna"), [], "conmigo no hay grupos en común")
        let cesar = try XCTUnwrap(d.people.first { $0.id == "cesar" })
        XCTAssertEqual(cesar.phone, "+57 300")
        XCTAssertEqual(cesar.bio, "Hola")
        XCTAssertEqual(cesar.company, "Xertify SAS")
        let noon = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-02T17:00:00Z"))
        let local = try XCTUnwrap(PersonProfile.localTime(cesar, now: noon, locale: Locale(identifier: "en_US")))
        XCTAssertTrue(local.hasPrefix("12:00"), "17:00 UTC son las 12:00 en Bogotá: \(local)")
        XCTAssertNil(PersonProfile.localTime(try XCTUnwrap(d.people.first { $0.id == "ana" })), "sin zona horaria no se muestra")
    }

    // MARK: Cerrar la sesión de una persona (admins)

    func testSignOutOnlyForOtherHumansOfACompanyIAdminister() throws {
        var raw = base()
        raw["people"] = (raw["people"] as! [[String: Any]]) + [
            ["id": "bot", "name": "Bot", "orgId": "acme", "kind": "agent"],
            ["id": "inv", "name": "Invitada", "orgId": "acme", "kind": "human", "guest": true],
        ]
        let d = try decode(raw)
        func person(_ id: String) throws -> PersonDTO { try XCTUnwrap(d.people.first { $0.id == id }) }
        XCTAssertEqual(PersonProfile.signOutOrg(d, try person("ana")), "acme", "soy owner de Acme")
        XCTAssertNil(PersonProfile.signOutOrg(d, try person("danna")), "a mí no")
        XCTAssertNil(PersonProfile.signOutOrg(d, try person("cesar")), "otra empresa (no soy admin de Xertify)")
        XCTAssertNil(PersonProfile.signOutOrg(d, try person("bot")), "bots no")
        XCTAssertNil(PersonProfile.signOutOrg(d, try person("inv")), "invitados no")
        edit(&raw, "organizations", 0) { $0["myRole"] = "member" }
        XCTAssertNil(PersonProfile.signOutOrg(try decode(raw), try person("ana")), "miembro sin rol de admin")
        edit(&raw, "organizations", 0) { $0["myRole"] = "admin" }
        XCTAssertEqual(PersonProfile.signOutOrg(try decode(raw), try person("ana")), "acme")
    }

    @MainActor
    func testSignOutMemberPostsTheReasonAndReturnsSessions() async throws {
        let store = try ControlledURLProtocol.store()
        defer { ControlledURLProtocol.handler = nil }
        var seen: (method: String?, path: String?, body: [String: Any])?
        ControlledURLProtocol.handler = { req in Task { @MainActor in
            seen = (req.request.httpMethod, req.request.url?.path, req.json)
            req.respond(#"{"sessions":3}"#)
        } }
        let n = try await store.signOutMember(orgId: "acme", userId: "ana", reason: "  equipo perdido  ")
        XCTAssertEqual(n, 3)
        XCTAssertEqual(seen?.method, "POST")
        XCTAssertEqual(seen?.path, "/api/v1/organizations/acme/members/ana/sign-out")
        XCTAssertEqual(seen?.body["reason"] as? String, "equipo perdido")

        ControlledURLProtocol.handler = { req in Task { @MainActor in seen = (nil, nil, req.json); req.respond(#"{"sessions":0}"#) } }
        _ = try await store.signOutMember(orgId: "acme", userId: "ana", reason: "   ")
        XCTAssertTrue(seen?.body["reason"] is NSNull, "sin motivo va null")
        _ = try await store.signOutMember(orgId: "acme", userId: "ana", reason: String(repeating: "x", count: 400))
        XCTAssertEqual((seen?.body["reason"] as? String)?.count, 300)

        ControlledURLProtocol.handler = { req in Task { @MainActor in req.respond(403, #"{"error":{"code":"forbidden","message":"No puedes"}}"#) } }
        do { _ = try await store.signOutMember(orgId: "acme", userId: "ana", reason: nil); XCTFail("403") }
        catch let e as ApiRequestError { XCTAssertEqual(e.status, 403) }
    }
}
