package com.tiecoms.app.core

import com.tiecoms.app.core.AgendaRules.Left
import com.tiecoms.app.core.AgendaRules.Moment
import com.tiecoms.app.core.AgendaRules.Scale
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.ZoneId

/** CH125 · Qué sigue, qué espera mi respuesta y qué tengo en común con alguien: las reglas de la web (apps/web/src/agenda.ts). */
class AgendaRulesTest {
    private val zone = ZoneId.of("America/Bogota")
    private val now = Instant.parse("2026-12-21T15:00:00Z").toEpochMilli() // 10:00 en Bogotá
    private fun at(min: Int) = Instant.ofEpochMilli(now + min * 60_000L).toString()
    private fun ev(id: String, from: Int, to: Int, vararg rsvp: Pair<String, String>, conv: String = "c1", by: String = "ana", cancelled: Boolean = false) =
        CalendarEventDTO(id = id, conversationId = conv, title = id, startsAt = at(from), endsAt = at(to), organizerId = by,
            invitees = rsvp.map { Invitee(it.first, it.second) }, cancelledAt = if (cancelled) at(-5) else null)

    @Test fun `en que momento esta una reunion`() {
        assertEquals(Moment.LIVE, AgendaRules.momentOf(ev("a", -10, 20), now))
        assertEquals("empieza justo ahora", Moment.LIVE, AgendaRules.momentOf(ev("a", 0, 20), now))
        assertEquals("termina justo ahora", Moment.PAST, AgendaRules.momentOf(ev("a", -20, 0), now))
        assertEquals(Moment.SOON, AgendaRules.momentOf(ev("a", 60, 90), now)); assertEquals(Moment.AHEAD, AgendaRules.momentOf(ev("a", 61, 90), now))
        assertEquals(Moment.CANCELLED, AgendaRules.momentOf(ev("a", -10, 20, cancelled = true), now))
        assertTrue(AgendaRules.canJoin(ev("a", 10, 40), now)); assertFalse(AgendaRules.canJoin(ev("a", 11, 40), now)); assertTrue(AgendaRules.canJoin(ev("a", -39, 1), now))
        assertFalse(AgendaRules.canJoin(ev("a", -40, 0), now)); assertFalse(AgendaRules.canJoin(ev("a", 0, 40, cancelled = true), now))
    }

    @Test fun `cuanto falta`() {
        assertEquals(Left(Scale.NOW, 20), AgendaRules.countdown(ev("a", -10, 20), now, zone))
        assertEquals(Left(Scale.MIN, 45), AgendaRules.countdown(ev("a", 45, 90), now, zone))
        assertEquals(Left(Scale.HOUR, 3), AgendaRules.countdown(ev("a", 170, 200), now, zone))
        // Mañana a las 9: es otro día de calendario, aunque falten 23 horas.
        assertEquals(Left(Scale.DAY, 1), AgendaRules.countdown(ev("a", 23 * 60, 24 * 60), now, zone))
        assertNull(AgendaRules.countdown(ev("a", -20, 0), now, zone)); assertNull(AgendaRules.countdown(ev("a", 5, 10, cancelled = true), now, zone))
    }

    @Test fun `lo que sigue - primero la que esta pasando`() {
        val live = ev("viva", -30, 30, "yo" to "yes"); val near = ev("cerca", 5, 30, "yo" to "yes"); val far = ev("lejos", 23 * 60, 24 * 60, "yo" to "yes")
        assertEquals("viva", AgendaRules.nextUp(listOf(near, far, live), "yo", now)?.id)
        assertEquals("cerca", AgendaRules.nextUp(listOf(far, near), "yo", now)?.id)
        assertEquals("lejos", AgendaRules.nextUp(listOf(far), "yo", now)?.id)
        assertNull("más de 24 horas", AgendaRules.nextUp(listOf(ev("x", 25 * 60, 26 * 60, "yo" to "yes")), "yo", now))
        assertNull("dije que no", AgendaRules.nextUp(listOf(ev("x", -5, 30, "yo" to "no")), "yo", now))
        assertNull("todo el día", AgendaRules.nextUp(listOf(ev("x", -60, 24 * 60, "yo" to "yes")), "yo", now))
        assertNull(AgendaRules.nextUp(emptyList(), "yo", now))
    }

    @Test fun `la que va arriba del chat - en curso o a 45 minutos`() {
        assertEquals("a", AgendaRules.strip(listOf(ev("a", 45, 90)), "c1", "yo", now)?.id)
        assertNull(AgendaRules.strip(listOf(ev("a", 46, 90)), "c1", "yo", now))
        assertEquals("a", AgendaRules.strip(listOf(ev("a", -45, 5), ev("b", 10, 20)), "c1", "yo", now)?.id)
        assertNull("de otro chat", AgendaRules.strip(listOf(ev("a", -5, 5, conv = "c2")), "c1", "yo", now))
        assertNull("ya terminó", AgendaRules.strip(listOf(ev("a", -45, 0)), "c1", "yo", now))
    }

    @Test fun `por responder - solo lo que sigue abierto y no he contestado`() {
        val list = listOf(ev("tarde", 300, 330, "yo" to "pending"), ev("pronto", 20, 50, "yo" to "pending"), ev("dije", 20, 50, "yo" to "yes"), ev("ajena", 20, 50, "ana" to "pending"),
            ev("paso", -60, -5, "yo" to "pending"), ev("cancelada", 20, 50, "yo" to "pending", cancelled = true), ev("viva", -5, 50, "yo" to "pending"))
        assertEquals(listOf("viva", "pronto", "tarde"), AgendaRules.unanswered(list, "yo", now).map { it.id })
    }

    @Test fun `reuniones en comun`() {
        val list = listOf(
            ev("las dos", 60, 90, "yo" to "yes", "beto" to "pending"),
            ev("la organiza", 10, 20, "yo" to "yes", by = "beto"),
            ev("solo yo", 30, 40, "yo" to "yes", "ana" to "yes"),
            ev("cancelada", 30, 40, "yo" to "yes", "beto" to "yes", cancelled = true),
            ev("dijo que no y falta", 200, 230, "yo" to "yes", "beto" to "no"),
            ev("dijo que no y pasó", -200, -170, "yo" to "yes", "beto" to "no"),
            ev("ayer", -1500, -1400, "yo" to "yes", "beto" to "yes"), ev("hace poco", -90, -30, "yo" to "maybe", "beto" to "yes"),
        )
        val m = AgendaRules.meetingsWith(list, "yo", "beto", now)
        assertEquals(listOf("la organiza", "las dos", "dijo que no y falta"), m.next.map { it.id })
        assertEquals("de la más reciente hacia atrás", listOf("hace poco", "ayer"), m.past.map { it.id })
    }

    @Test fun `tareas en comun`() {
        fun t(id: String, who: List<String>, by: String = "otro", asked: String? = null, status: String = "open", due: String? = null, conv: String? = "c1", owner: String? = who.firstOrNull()) =
            IssueDTO(id = id, title = id, conversationId = conv, assigneeIds = who, ownerId = owner, createdBy = by, requestedBy = asked, status = status, dueDate = due, updatedAt = "2026-12-20T10:00:00Z")
        val list = listOf(
            t("de beto", listOf("beto"), due = "2026-12-30"), t("de beto antes", listOf("beto", "yo"), due = "2026-12-22"), t("de beto sin fecha", listOf("beto"), status = "waiting"),
            t("me la pidió", listOf("yo"), asked = "beto"), t("me la creó", listOf("yo"), by = "beto", due = "2026-12-23"), t("mía de otro", listOf("yo")),
            t("hecha", listOf("beto"), status = "done"), t("cancelada", listOf("yo"), by = "beto", status = "cancelled"), t("personal", listOf("beto"), conv = null),
            t("servidor viejo", emptyList(), owner = "beto", due = "2026-12-31"),
        )
        val r = AgendaRules.tasksWith(list, "yo", "beto")
        assertEquals(listOf("de beto antes", "de beto", "servidor viejo", "de beto sin fecha"), r.theirs.map { it.id })
        assertEquals(listOf("me la creó", "me la pidió"), r.mine.map { it.id })
    }

    @Test fun `grupos en comun - sin directos, hilos ni sidechats, el mas activo primero`() {
        fun c(id: String, last: String, kind: String = "group", parent: String? = null, who: List<String> = listOf("yo", "beto")) = ConversationDTO(id = id, kind = kind, memberIds = who, parentId = parent, lastMessageAt = last)
        val d = BootstrapDTO(me = UserDTO(id = "yo"), conversations = listOf(c("viejo", "2026-01-01T00:00:00Z"), c("nuevo", "2026-12-01T00:00:00Z"), c("chat", "2026-06-01T00:00:00Z", kind = "multi"),
            c("directo", "2026-12-20T00:00:00Z", kind = "direct"), c("hilo", "2026-12-20T00:00:00Z", parent = "nuevo"), c("sin beto", "2026-12-20T00:00:00Z", who = listOf("yo"))))
        assertEquals(listOf("nuevo", "chat", "viejo"), AgendaRules.groupsWith(d, "beto").map { it.id })
    }
}
