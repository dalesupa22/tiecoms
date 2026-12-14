package com.tiecoms.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MessageContactsTest {
    private fun values(text: String) = MessageContacts.find(text).map { it.value }

    @Test fun mixedMessagePreservesFormattingPunctuationAndUtf16Offsets() {
        val body = "👋 Para *Ana+Ventas@equipo.co*, llama al +57 300 123 4567. O al _601 234 5678_."
        val contacts = MessageContacts.find(body)
        assertEquals(listOf("Ana+Ventas@equipo.co", "+573001234567", "+576012345678"), contacts.map { it.value })
        assertEquals(listOf("Ana+Ventas@equipo.co", "+57 300 123 4567", "601 234 5678"), contacts.map { body.substring(it.range) })
        assertEquals(MessageContacts.Kind.EMAIL, contacts[0].kind)
        assertEquals(MessageContacts.Kind.PHONE, contacts[1].kind)
    }

    @Test fun colombianNumbersAndInternationalPrefixes() {
        listOf("3001234567", "300-123-4567", "(300) 123 4567", "573001234567", "57 300 123 4567",
            "+57 (300) 123-4567", "0057 300 123 4567").forEach {
            assertEquals(it, listOf("+573001234567"), values(it))
        }
        assertEquals(listOf("+12025550142", "+34600123456", "+442079460123"),
            values("Línea +1 (202) 555-0142, España 0034 600 123 456; UK +44 20 7946 0123."))
        assertEquals(listOf("+576012345678", "+576082345678"), values("6012345678 o 608-234-5678"))
    }

    @Test fun preservesEmailCaseAndPlusTag() {
        val text = "Ventas <a.b+pedidos@sub.dominio.com.co>, _Laura_Equipo@ejemplo.co y **ejemplo@gg.com**."
        assertEquals(listOf("a.b+pedidos@sub.dominio.com.co", "_Laura_Equipo@ejemplo.co", "ejemplo@gg.com"), values(text))
        assertEquals(listOf("a_b@equipo.test", "ventas@equipo.co"), values("a_b@equipo.test; ventas@equipo.co."))
    }

    @Test fun skipsCodeAndLinksIncludingQueryStringsAndTauri() {
        for (text in listOf("`a@equipo.test`", "`300 123 4567`", "```kt\n+573001234567 o ana@equipo.co\n```",
            "https://ejemplo.co/?dest=ventas@equipo.com", "https://wa.me/573001234567", "tauri://localhost/c/3001234567",
            "www.example.test/path?phone=+12025550142")) {
            assertTrue(text, MessageContacts.find(text).isEmpty())
        }
    }

    @Test fun skipsDatesAmountsCodesAndMalformedValues() {
        for (text in listOf("14/12/2026", "2026-12-14", "12:23:45", "300 123", "NIT: 3001234567",
            "CC 3001234567", "ID: 3001234567", "Factura #3001234567", "ABC-3001234567", "3001234567x", "@3001234567",
            "$3.000.000.000", "COP 3001234567", "3001234567 COP", "Documento 3001234567", "+0034600123456", "3.000.000.000", "9999999999", "2025550142", "1234567890123456",
            "+1234567890123456", "+57 1234 5678", "+57 800 111 2222", "+000123456789", "300-12)34567", "3001234567,00",
            "@all", "@gg", "a@b", "a..b@example.com", ".a@equipo.co", "mal@equipo-.com", "x@@a.co", "x@.com")) {
            assertTrue("$text -> ${values(text)}", MessageContacts.find(text).isEmpty())
        }
    }

    @Test fun consecutiveSentencesKeepSeparateDestinations() {
        assertEquals(listOf("+573001234567", "+573112345678", "+573167654321"),
            values("300.123.4567. 311 234 5678, +57 316-765-4321."))
    }

    @Test fun longNumericStringDoesNotLinkSuffixes() {
        assertEquals(listOf("ana@equipo.co"), values("3".repeat(40_000) + "\nana@equipo.co"))
        assertTrue(values("a@" + "a.".repeat(10_000) + "test").isEmpty())
    }
}
