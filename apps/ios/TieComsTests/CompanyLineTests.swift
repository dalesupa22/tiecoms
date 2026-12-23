import XCTest
@testable import TieComs

private func dec<T: Decodable>(_ t: T.Type, _ s: String) throws -> T { try JSONDecoder().decode(T.self, from: Data(s.utf8)) }

/// Con qué empresas es un chat de varias personas (CH125, web places.ts): las de los demás; la mía se da por hecha.
@MainActor
final class CompanyLineTests: XCTestCase {
    func testMultiChatCompaniesOfTheOthersPlusN() throws {
        let d = try dec(BootstrapDTO.self, #"""
        {"contract":"x","serverTime":"","me":{"id":"me","name":"Ana","primaryOrgId":"x"},
         "organizations":[{"id":"x","name":"Xertify","myRole":"member"},{"id":"u","name":"Uniandes"},{"id":"r","name":"Rosario"},{"id":"j","name":"Javeriana"}],
         "people":[{"id":"me","name":"Ana","orgId":"x"},{"id":"b","name":"Bruno","orgId":"u"},{"id":"c","name":"Carla","orgId":"u"},{"id":"e","name":"Eva","orgId":"r"},{"id":"g","name":"Gil","orgId":"j"}],
         "conversations":[
          {"id":"m2","kind":"multi","memberIds":["me","b","c"]},
          {"id":"m4","kind":"multi","memberIds":["me","b","e","g"]},
          {"id":"mine","kind":"multi","memberIds":["me"]},
          {"id":"side","kind":"multi","memberIds":["me","b"],"deriveKind":"side","parentId":"m2"}]}
        """#)
        let c = Dictionary(uniqueKeysWithValues: d.conversations.map { ($0.id, $0) })
        func line(_ id: String) -> String {
            Companies.who(d, c[id]!).line(title: "").map { w in w.parts.map { w.several ? Companies.brief($0.name) : Companies.short($0.name) }.joined(separator: " + ") + (w.more > 0 ? " + \(w.more)" : "") } ?? ""
        }
        func under(_ id: String) -> String { Naming.headerPieces(d, c[id]!).map(\.text).joined() }
        XCTAssertEqual(line("m2"), "Uniandes", "sin repetir, y sin la mía")
        XCTAssertEqual(line("m4"), "Javeriana + 2", "más de dos: «+ N»; con la misma gente, por orden alfabético")
        XCTAssertEqual(line("mine"), "")
        let was = L10n.choice; L10n.choice = .es; defer { L10n.choice = was }
        // Dentro del chat no se da nada por hecho: están todas, también la mía (como la 1.7.32).
        XCTAssertEqual(under("m2"), "Chat grupal · Xertify, Uniandes"); XCTAssertEqual(under("mine"), "Chat grupal · Xertify")
        XCTAssertEqual(under("side"), "Chat grupal · Xertify, Uniandes")
    }
}
