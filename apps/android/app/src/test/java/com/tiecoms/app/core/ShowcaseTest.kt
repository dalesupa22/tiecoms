package com.tiecoms.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import java.time.LocalDate

/** CH125: con qué se presenta una empresa o una comunidad, y el directorio. Los mismos casos de la web (showcase.test.ts) y del iPhone (ShowcaseTests). */
class ShowcaseTest {
    @get:Rule val spanish = InSpanish()

    private fun profile(json: String) = TcJson.decodeFromString(OrgProfileDTO.serializer(), json)
    private fun offer(name: String, desc: String? = null) = OrgOfferDTO(icon = "✨", name = name, desc = desc)
    private fun firm(name: String, offers: List<OrgOfferDTO> = emptyList(), city: String? = null, industry: String? = null) = OrgProfileDTO(id = name, name = name, people = 1, offers = offers, city = city, industry = industry)
    private fun paper(kind: String, on: String?, name: String = "x") = OrgDocumentDTO(id = "p", kind = kind, name = name, type = "application/pdf", size = 10, issuedOn = on)
    private val today = LocalDate.of(2026, 12, 22)

    // ---------- El perfil ----------
    /** Lleno, a medias, vacío y de un servidor que no manda nada de esto: siempre se puede pintar. */
    @Test fun `un perfil puede venir lleno, a medias o vacio`() {
        val full = profile("""{"id":"a","name":"A","cover":{"id":"f1","url":"/api/v1/avatars/f1"},"logoUrl":"/api/v1/avatars/l","tagline":"t","description":"d","website":"empresa.com",
            "links":["linkedin.com/company/a"," https://linkedin.com/company/a ","javascript:alert(1)","","https://wa.me/57300"],"color":"#112233",
            "offers":[{"icon":"✨","name":"Diplomas","desc":"Con QR","photo":{"id":"f1","url":"/api/v1/avatars/f1"},"url":"empresa.com/d"},{"icon":"sin nombre"}],"gallery":[{"id":"f1","url":"/api/v1/avatars/f1","caption":"La sede"},{"id":"sin dirección"}],
            "contacts":[{"userId":"u","name":"Ana","topic":"Ventas"}],"documents":[{"id":"d1","kind":"rut","name":"RUT","type":"application/pdf","size":1}]}""")
        assertEquals(emptyList<Gap>(), Showcase.gapsOf(full)); assertEquals("sin repetidos y sin lo que no es de internet", listOf(SocialNet.LINKEDIN, SocialNet.WHATSAPP), full.nets.map { it.net })
        assertEquals("empresa.com", full.site?.label); assertEquals("una mal escrita no daña las demás", listOf("Diplomas"), full.offers.map { it.name }); assertEquals(listOf("La sede"), full.gallery.map { it.caption })
        val half = profile("""{"id":"a","name":"A","tagline":"t","description":"d","website":"https://a.co","offers":[{"icon":"✨","name":"A","desc":""}]}""")
        assertEquals("de lo que más ayuda a lo que menos", listOf(Gap.COVER, Gap.LOGO, Gap.CONTACTS, Gap.PAPERS), Showcase.gapsOf(half))
        val empty = profile("""{"id":"a","name":"A"}""")
        assertEquals(Gap.entries.toList(), Showcase.gapsOf(empty)); assertNull(empty.cover); assertTrue(empty.nets.isEmpty()); assertEquals("", empty.facts)
        assertEquals("con el lema solo no basta: falta contar qué hace", Gap.entries.toList(), Showcase.gapsOf(profile("""{"id":"a","name":"A","tagline":"x","description":null}""")))
        assertEquals("un papel de un tipo que no conozco es «otro»", Companies.labels.papers["other"], paper("algo nuevo", null).about(today))
    }

    @Test fun `lo que cuenta de si misma, sin huecos`() {
        val p = profile("""{"id":"andes","name":"Universidad de los Andes","tagline":" Educación superior desde 1948 ","website":"https://uniandes.edu.co/","industry":"Educación","city":"Bogotá","size":"","founded":1948,"description":"  ",
            "offers":[{"icon":"🎓","name":"Pregrado","desc":"","tag":"Abierto"},{"icon":"sin nombre"},{"name":"Maestrías"}]}""")
        assertEquals("lo vacío no deja huecos", "Educación · Bogotá · Desde 1948", p.facts)
        assertEquals("Educación superior desde 1948", p.tagline); assertNull(p.description); assertNull(p.size)
        assertEquals(listOf("Pregrado", "Maestrías"), p.offers.map { it.name }); assertNull(p.offers[0].desc); assertEquals("Abierto", p.offers[0].tag); assertEquals("•", p.offers[1].emoji)
    }

    /** Se guarda en español y se lee en el idioma de cada quien. */
    @Test fun `el tamano se lee en cada idioma`() {
        val sizes = listOf("1–10 personas", "11–50 personas", "51–200 personas", "201–1.000 personas", "Más de 1.000", "Unas 300")
        assertEquals(sizes, sizes.map { OrgProfileDTO.sizeText(it) })
        inEnglish { assertEquals(listOf("1–10 people", "11–50 people", "51–200 people", "201–1,000 people", "Over 1,000 people", "Unas 300"), sizes.map { OrgProfileDTO.sizeText(it) }) }
        assertNull(OrgProfileDTO.sizeText(null))
    }

    @Test fun `solo se abren direcciones de internet`() {
        assertEquals(listOf("https://empresa.com/", "http://a.co/x", null, null, null, null, null), listOf("empresa.com", "http://a.co/x", "javascript:alert(1)", "data:text/html,x", "mailto:a@b.co", "", null).map { WebLink.of(it)?.url })
        assertEquals("empresa.com/carreras", WebLink.of("https://www.empresa.com/carreras/")?.label); assertEquals("uniandes.edu.co", WebLink.of("https://uniandes.edu.co/")?.label); assertEquals("kiggu.co", WebLink.of("HTTP://kiggu.co")?.label)
        for (s in listOf("tel:123", "https://", " ", "intent://x#Intent;end", "file:///data/x")) assertNull(s, WebLink.of(s))
        assertEquals("por su dominio, no por parecerse", listOf(SocialNet.LINKEDIN, SocialNet.INSTAGRAM, SocialNet.FACEBOOK, SocialNet.X, SocialNet.YOUTUBE, SocialNet.TIKTOK, SocialNet.WHATSAPP, SocialNet.WEB, SocialNet.WEB),
            listOf("co.linkedin.com", "instagram.com", "m.facebook.com", "twitter.com", "youtu.be", "www.tiktok.com", "wa.me", "notlinkedin.com", "x.com.co").map { SocialNet.of(it) })
        assertEquals("LinkedIn de Los Andes", WebLink.of("linkedin.com/a")?.spoken("Los Andes")); assertEquals("empresa.com", WebLink.of("empresa.com")?.spoken("Los Andes"))
    }

    // ---------- Los papeles ----------
    /** Una cámara de comercio de más de 30 días se avisa; los demás papeles no vencen. */
    @Test fun `una camara de comercio vieja se avisa`() {
        assertEquals(listOf(0, 1, null, 0, null), listOf("2026-12-22", "2026-12-21", null, "2027-01-02", "ayer").map { paper("rut", it).days(today) })
        assertEquals(listOf(false, true, false, false), listOf(paper("existence", "2026-11-22"), paper("existence", "2026-11-21"), paper("rut", "2020-01-01"), paper("existence", null)).map { it.isOld(today) })
    }

    @Test fun `de cada papel se dice que es y de cuando`() {
        assertEquals("Certificación bancaria · De hace 19 días", paper("bank", "2026-12-03").about(today))
        assertEquals("el tipo sobra si el nombre ya lo dice", "De ayer", paper("bank", "2026-12-21", "Certificacion bancaria 2026").about(today))
        assertNull("y si nadie dijo de cuándo es, no queda nada que decir", paper("bank", null, "Certificación bancaria").about(today))
        assertEquals(listOf("De hoy", "De ayer", "De hace 59 días"), listOf(0, 1, 59).map { OrgDocumentDTO.age(it) })
        assertEquals("los meses se cuentan de verdad", listOf(2, 3, 12), listOf(60, 91, 365).map { Regex("\\d+").find(OrgDocumentDTO.age(it))!!.value.toInt() }); assertNull(Regex("\\d+ mes").find(OrgDocumentDTO.age(400)))
    }

    @Test fun `el nombre de un papel no lo saca de su carpeta`() =
        assertEquals(listOf("RUT 2026.pdf", "..-..-etc-x", "a-b.pdf", "documento", "documento", "documento"), listOf("RUT 2026.pdf", "../../etc/x", "a\\b.pdf", " ", "..", ".").map { OrgDocumentLinkDTO(name = it).fileName })

    // ---------- Me interesa ----------
    @Test fun `«Me interesa» le llega a quien vende`() {
        fun to(vararg topics: String) = Showcase.sellerOf(topics.map { OrgContactDTO(userId = it, name = it, topic = it) })?.topic
        assertEquals("Atención a Clientes", to("Pagos", "Atención a Clientes")); assertEquals("si nadie lo dice, al primero", "Pagos", to("Pagos", "Soporte")); assertNull(to())
        assertEquals("también en inglés y con tildes", listOf("Sales", "Área comercial", "NEGOCIOS"), listOf(to("Pagos", "Sales"), to("Soporte", "Área comercial"), to("Soporte", "NEGOCIOS")))
    }

    // ---------- El directorio ----------
    @Test fun `el directorio encuentra por lo que ofrecen`() {
        val all = listOf(firm("Zeta", listOf(offer("Impresión de diplomas", "En papel de seguridad"), offer("Sellos"))), firm("Impresión Andina"), firm("Beta", city = "Medellín", industry = "Eventos"))
        fun found(q: String) = Showcase.findFirms(all, q).map { it.company.name }
        assertEquals(listOf("Beta", "Impresión Andina", "Zeta"), found(""))
        assertEquals("quien lo ofrece va primero", listOf(listOf("Zeta", "Impresión de diplomas"), listOf("Impresión Andina")), Showcase.findFirms(all, "impresion").map { listOf(it.company.name) + it.hits.map { o -> o.name } })
        assertEquals(listOf("Zeta"), found("papel seguridad")); assertEquals(listOf("Beta"), found("medellin eventos")); assertEquals(emptyList<String>(), found("catering"))
    }

    /** Lo que guarda la app de una empresa se puede volver a leer igual. */
    @Test fun `ida y vuelta`() {
        val p = profile("""{"id":"a","name":"A","cover":{"id":"f1","url":"/api/v1/avatars/f1"},"offers":[{"name":"X"}],"contacts":[{"userId":"u","name":"Ana","topic":"Ventas"}],"founded":1948,"people":3}""")
        assertEquals(p, profile(TcJson.encodeToString(OrgProfileDTO.serializer(), p))); assertNotNull(p.org); assertEquals("A", p.org.name)
    }
}
