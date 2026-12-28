package com.tiecoms.app.core

import java.time.Instant
import java.time.LocalDate
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** CH102 Comunicados (docs/COMUNICADOS.md): elegir el que toca, frecuencia por id + revisión y parámetros de christmas. */
class AnnouncementsTest {
    private val today = LocalDate.of(2026, 12, 2)
    private fun ann(id: String, kind: String = "scene", scene: String? = "christmas", frequency: String = "daily", revision: Int = 1,
                    frameUrl: String? = null, startsAt: String = "2026-12-01T00:00:00Z", endsAt: String = "2027-01-07T00:00:00Z") =
        AnnouncementDTO(id = id, revision = revision, kind = kind, scene = scene, frequency = frequency, frameUrl = frameUrl, startsAt = startsAt, endsAt = endsAt)

    @Test fun `toma el primero que sabe mostrar y salta escenas desconocidas`() {
        val list = listOf(ann("new", scene = "newyear"), ann("bad", kind = "html", scene = null), ann("xmas"), ann("html", kind = "html", scene = null, frameUrl = "/api/v1/announcements/html/frame?r=1"))
        assertEquals("xmas", Announcements.pick(list, today, off = false, seen = { null })?.id)
        assertEquals("html", Announcements.pick(list.drop(2).reversed(), today, off = false, seen = { null })?.id)
        assertNull(Announcements.pick(listOf(ann("new", scene = "newyear")), today, off = false, seen = { null }))
        assertNull(Announcements.pick(emptyList(), today, off = false, seen = { null }))
    }

    @Test fun `frecuencias por id y revision`() {
        val seen = mutableMapOf<String, String>()
        val daily = ann("d")
        assertEquals("ann.d.1", Announcements.seenKey(daily))
        assertTrue(Announcements.due(daily, null, today))
        seen[Announcements.seenKey(daily)] = Announcements.seenValue(today)
        assertNull(Announcements.pick(listOf(daily), today, false, seen::get))
        assertEquals("d", Announcements.pick(listOf(daily), today.plusDays(1), false, seen::get)?.id)
        // «Volver a mostrarlo»: revisión nueva = clave nueva.
        assertEquals("d", Announcements.pick(listOf(daily.copy(revision = 2)), today, false, seen::get)?.id)

        val once = ann("o", frequency = "once")
        seen[Announcements.seenKey(once)] = "2026-11-01"
        assertFalse(Announcements.due(once, seen[Announcements.seenKey(once)], today.plusDays(30)))
        assertTrue(Announcements.due(once, null, today))

        val every = ann("e", frequency = "every_open")
        assertTrue(Announcements.due(every, Announcements.seenValue(today), today))
        // Si el primero ya se vio, toca el siguiente.
        assertEquals("e", Announcements.pick(listOf(daily, every), today, false, seen::get)?.id)
        // Frecuencia desconocida = diaria.
        assertFalse(Announcements.due(ann("x", frequency = "weekly"), Announcements.seenValue(today), today))
    }

    @Test fun `apagado y vista previa forzada`() {
        val list = listOf(ann("a"), ann("b"))
        assertNull(Announcements.pick(list, today, off = true, seen = { null }))
        // Forzado: aunque esté apagado o ya visto.
        assertEquals("b", Announcements.pick(list, today, off = true, seen = { Announcements.seenValue(today) }, forceId = "b")?.id)
        assertNull(Announcements.pick(list, today, off = false, seen = { null }, forceId = "zzz"))
    }

    @Test fun `respuesta guardada filtrada por fechas`() {
        val raw = """{"announcements":[
            {"id":"past","revision":1,"kind":"scene","scene":"christmas","params":{},"frameUrl":null,"frequency":"daily","startsAt":"2025-12-01T00:00:00Z","endsAt":"2026-01-07T00:00:00Z","priority":0,"signedOut":false},
            {"id":"now","revision":3,"kind":"scene","scene":"christmas","params":{},"frequency":"every_open","startsAt":"2026-12-01T00:00:00-05:00","endsAt":"2027-01-07T00:00:00-05:00","priority":0,"signedOut":true,"extra":1},
            {"id":"broken","kind":"scene","scene":"christmas","startsAt":"mañana","endsAt":"2027-01-07T00:00:00Z"}]}"""
        val now = Instant.parse("2026-12-02T15:00:00Z")
        assertEquals(3, Announcements.parse(raw).size)
        assertEquals(listOf("now"), Announcements.choose(null, raw, now).map { it.id })
        // La del servidor manda tal cual (ya viene filtrada); sin red ni guardada, nada.
        assertEquals(listOf("x"), Announcements.choose(listOf(ann("x")), raw, now).map { it.id })
        assertTrue(Announcements.choose(null, null, now).isEmpty())
        assertTrue(Announcements.parse("no es json").isEmpty())
    }

    private fun obj(s: String): JsonObject = TcJson.parseToJsonElement(s).jsonObject

    @Test fun `parametros de christmas con valores por defecto`() {
        assertEquals(ChristmasParams.DEFAULT, ChristmasParams.parse(null))
        assertEquals(ChristmasParams.DEFAULT, ChristmasParams.parse(obj("{}")))
        val d = ChristmasParams.DEFAULT
        assertEquals("Feliz Navidad", d.title.pick("es")); assertEquals("Merry Christmas", d.title.pick("en"))
        assertEquals(6200L, d.durationMs); assertEquals(listOf(0xFF1D3B6BL, 0xFF0F2347L, 0xFF08142BL), d.sky)
        assertEquals(46, d.stars); assertEquals(60, d.snow); assertEquals(3, d.penguins); assertTrue(d.moon && d.sleigh)

        val p = ChristmasParams.parse(obj("""{"title":{"es":"¡Felices fiestas!","en":""},"durationMs":9000,"sky":["#000000","#112233","#FFFFFF"],
            "stars":10,"snow":0,"moon":false,"sleigh":false,"penguins":1}"""))
        assertEquals("¡Felices fiestas!", p.title.pick("en")) // inglés vacío → español
        assertEquals(d.subtitle, p.subtitle)
        assertEquals(9000L, p.durationMs)
        assertEquals(listOf(0xFF000000L, 0xFF112233L, 0xFFFFFFFFL), p.sky)
        assertEquals(10, p.stars); assertEquals(0, p.snow); assertFalse(p.moon); assertFalse(p.sleigh); assertEquals(1, p.penguins)

        // Valores fuera de rango o de otro tipo: se acotan o toman el defecto.
        val q = ChristmasParams.parse(obj("""{"penguins":9,"durationMs":100,"stars":"muchas","sky":["#12"],"moon":"no","title":{"es":"  "}}"""))
        assertEquals(3, q.penguins); assertEquals(2500L, q.durationMs); assertEquals(46, q.stars); assertEquals(d.sky, q.sky); assertTrue(q.moon)
        assertEquals("Feliz Navidad", q.title.es)
    }

    @Test fun `fragmento de la pagina html`() {
        assertEquals("#lang=es&platform=android&theme=dark&reducedMotion=0", Announcements.frameFragment("es", dark = true, reducedMotion = false))
        assertEquals("#lang=en&platform=android&theme=light&reducedMotion=1", Announcements.frameFragment("en", dark = false, reducedMotion = true))
    }
}
