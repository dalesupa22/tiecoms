import Contacts
import XCTest
import UIKit
@testable import TieComs

@MainActor final class MessageContactTests: XCTestCase {
    private func values(_ text: String) -> [String] {
        Linkify.messageLinks(in: text).compactMap { MessageContact.from($0.url)?.value }
    }

    func testColombianAndInternationalNumbers() throws {
        let samples = [
            "+57 300 123 4567": "+573001234567",
            "(+57) 300 123 4567": "+573001234567",
            "+57 (300) 123-4567": "+573001234567",
            "(604) 123-4567": "+576041234567",
            "300-123-4567": "+573001234567",
            "573001234567": "+573001234567",
            "601 555 0123": "+576015550123",
            "+57 604 555 0123": "+576045550123",
            "+1 (202) 555-0142": "+12025550142",
            "00 44 20 7946 0301": "+442079460301",
            "+34\u{00a0}612 34 56 78": "+34612345678"
        ]
        for (text, normalized) in samples {
            let links = Linkify.messageLinks(in: "📞 \(text).")
            XCTAssertEqual(links.count, 1, text)
            let url = try XCTUnwrap(links.first?.url)
            let contact = try XCTUnwrap(MessageContact.from(url))
            XCTAssertEqual(contact.value, normalized)
            XCTAssertEqual(contact.primary.absoluteString, "tel:" + normalized)
            XCTAssertEqual(contact.whatsApp?.absoluteString, "https://wa.me/" + normalized.dropFirst())
            XCTAssertEqual(contact.sms?.absoluteString, "sms:" + normalized)
        }
    }

    func testEmailAndPhoneShareOneLineWithoutChangingText() throws {
        let text = "📨 Ana+Ventas@empresa.co, (+57 300 123 4567). Otro: a.b-c_2@example.test!"
        let targets = Linkify.messageLinks(in: text)
        XCTAssertEqual(targets.map { String(text[$0.range]) }, ["Ana+Ventas@empresa.co", "+57 300 123 4567", "a.b-c_2@example.test"])
        XCTAssertEqual(targets.first?.url.absoluteString, "mailto:Ana%2BVentas@empresa.co")
        XCTAssertEqual(Linkify.messageLinks(in: "ventas%0A@example.test").first?.url.absoluteString, "mailto:ventas%250A@example.test")
        XCTAssertEqual(values("300 123 4567 - 3012345678. 2 contactos"), ["+573001234567", "+573012345678"])
        XCTAssertEqual(MessageContact.from(URL(string: "mailto:Ana%2BVentas%40empresa.co")!), .email("Ana+Ventas@empresa.co"))
        XCTAssertEqual(MessageContact.from(URL(string: "tel:%2B573001234567")!), .phone("+573001234567"))
        let attributed = Linkify.cachedAttributed(text)
        XCTAssertEqual(String(attributed.characters), text)
        XCTAssertEqual(attributed.runs.compactMap(\.link), targets.map(\.url))
        XCTAssertEqual(values("3001234567-admin@example.test"), ["3001234567-admin@example.test"])
        XCTAssertEqual(values("ana@gg.com"), ["ana@gg.com"])
    }

    func testNoDatesMoneyIdentifiersAndMalformedContacts() {
        let notContacts = [
            "2026-12-14", "14/12/2026", "3.000.000.000", "COP 3001234567", "$3001234567", "ID: 3001234567",
            "3001234567 COP", "3001234567 pesos", "3001234567-1", "300 123 4567 EUR",
            "Factura 3001234567", "NIT 3001234567", "CC 3001234567", "#3001234567", "ABC-3001234567",
            "1001001001", "300123456789100", "3001234567a", "+57", "+57 300 123", "+57 400 123 4567",
            "+00000000000", "+1 888 000 0000 0", "ana..ventas@example.co", "ana@localhost", "foo@-example.co",
            "foo@@example.net", "@gg", "procesar +57\n3000\n123\n567", "correo@prueba.12"
        ]
        for text in notContacts { XCTAssertTrue(values(text).isEmpty, text) }
        for candidate in ["mailto:ana@example.co?bcc=x@example.co", "mailto:a@example.co%0Abcc:b@example.co", "tel:+573001234567,23", "tel:*123%23", "https://wa.me/573001234567"] {
            XCTAssertNil(MessageContact.from(URL(string: candidate)!), candidate)
        }
    }

    func testWebLinksLegacyLinksCodeAndMentionsKeepTheirOwnActions() throws {
        let text = "👩🏽‍💻 @Equipo 3001234567 https://example.test/?email=ana@example.co&phone=3001234567 tauri://localhost/c/a?m=2 `a+b@example.co`\n```\n+57 300 123 4567\n```\nMi correo: ana@example.co"
        let range = (text as NSString).range(of: "@Equipo 3001234567")
        let hits = Linkify.messageLinks(in: text, mentions: [Mention(userId: "qa", start: range.location, length: range.length)])
        XCTAssertEqual(hits.map { $0.url.absoluteString }, [
            "https://example.test/?email=ana@example.co&phone=3001234567",
            "https://app.chaggu.com/c/a?m=2", "mailto:ana@example.co"
        ])
    }

    func testFormattingMatchesAndDisabledLinkification() {
        let text = "📨 **ana+ventas@empresa.co** y _equipo@example.test_, teléfono +57 300 123 4567."
        for mine in [true, false] {
            let rich = RichText.bubble(text, mentions: [], mine: mine, linkify: true, highlight: "ventas")
            XCTAssertEqual(rich.string, "📨 ana+ventas@empresa.co y equipo@example.test, teléfono +57 300 123 4567.")
            for (value, target) in [("ana+ventas@empresa.co", "mailto:ana%2Bventas@empresa.co"), ("equipo@example.test", "mailto:equipo@example.test"), ("+57 300 123 4567", "tel:+573001234567")] {
                let ix = (rich.string as NSString).range(of: value).location
                XCTAssertEqual((rich.attribute(.link, at: ix, effectiveRange: nil) as? URL)?.absoluteString, target)
                XCTAssertNotNil(rich.attribute(.underlineStyle, at: ix, effectiveRange: nil))
            }
            let disabled = RichText.bubble(text, mentions: [], mine: mine, linkify: false)
            disabled.enumerateAttribute(.link, in: NSRange(location: 0, length: disabled.length)) { link, _, _ in XCTAssertNil(link) }
        }
    }

    func testVCardOnlyContainsTheSelectedContactDetail() throws {
        for contact in [MessageContact.phone("+12025550142"), .email("ana+ventas@example.test")] {
            let parsed = try CNContactVCardSerialization.contacts(with: contact.vCard())
            XCTAssertEqual(parsed.count, 1)
            let card = try XCTUnwrap(parsed.first)
            XCTAssertEqual(card.phoneNumbers.map(\.value.stringValue) + card.emailAddresses.map { String($0.value) }, [contact.value])
            if case .email = contact {
                XCTAssertNil(contact.sms)
                XCTAssertNil(contact.whatsApp)
            }
        }
    }
}
