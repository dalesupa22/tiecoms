package com.tiecoms.app.core

import com.tiecoms.app.core.CompanyWorld.chat
import com.tiecoms.app.core.CompanyWorld.org
import com.tiecoms.app.core.CompanyWorld.person
import com.tiecoms.app.core.CompanyWorld.space
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** CH125: lo que tengo con una empresa, para su perfil (docs/GRUPOS.md; CompanyProfileTests del iPhone y Company.tsx de la web). */
class CompanyProfileTest {
    @get:Rule val spanish = InSpanish()

    /** Xertify (la mía) con Los Andes, Rosario y Nestlé, que aún no entra. Con Moni, de Kiggu, solo hay una comunidad y un directo. */
    private val d = BootstrapDTO(
        me = UserDTO(id = "danny", name = "danny", primaryOrgId = "x"),
        organizations = listOf(org("x", "Xertify", mine = true), org("andes", "Universidad de los Andes"), org("ros", "Universidad del Rosario"), org("kig", "Kiggu S.A.S.")),
        people = CompanyWorld.people,
        workspaces = listOf(
            space("casa", "x", home = true, people = listOf("danny")), space("rel", "x", "andes", people = listOf("danny")), space("espera", "x", pending = "Nestlé", people = listOf("danny")), space("ajena", "andes", role = "guest", people = listOf("danny")),
            space("Red", "x", community = CommunityInfoDTO(), people = listOf("danny", "ana", "james", "vale", "moni")), space("Lectura", "andes", community = CommunityInfoDTO(), people = listOf("danny", "james"))),
        conversations = listOf(
            chat("Marketing", "casa", "danny ana"), chat("Producto", "casa", "danny ana moni"), chat("Finanzas", "rel", "danny james"), chat("hilo", "rel", "danny james").copy(parentId = "Finanzas", deriveKind = "thread"),
            chat("Avisos", "rel", "danny james").copy(canPost = false), chat("Renovación", "rel", "danny ana", kind = "internal"), chat("Comité", "rel", "danny james camila"),
            chat("Cohorte", "ajena", "danny vale"), chat("Piloto", "espera", "danny"), chat("Dudas", "Red", "danny james moni"), chat("moni", null, "danny moni", kind = "direct")),
    )
    private fun box(id: String, on: BootstrapDTO = d) = CompanyWorld.build(on).company(on, id)
    private fun ids(rows: List<GroupRow>) = rows.mapTo(HashSet()) { it.id }

    @Test fun `el perfil trae sus grupos, los compartidos y los que no ven`() {
        val b = box("andes")!!
        assertEquals(setOf("Finanzas", "Avisos", "Cohorte"), ids(b.own)); assertEquals(setOf("Comité"), ids(b.also)); assertEquals(setOf("Renovación"), ids(b.inside))
        assertEquals("primero con quien más grupos tengo", listOf("james", "vale"), b.people.map { it.id })
    }

    @Test fun `toda empresa que conozco tiene perfil`() {
        assertEquals(GroupBox.Kind.OWN, box("x")?.kind)
        assertEquals("la que aún no entra, con lo que haya", setOf("Piloto"), ids(box("pending:nestlé")!!.rows))
        val kiggu = box("kig")!!; assertEquals(setOf("Producto"), ids(kiggu.also)); assertEquals(listOf("moni"), kiggu.people.map { it.id })
        assertNull("«Ya no compartes nada con esta empresa»", box("nadie")); assertNull("una comunidad tiene su página, no un perfil", box("community:Red")); assertNull(box(GroupsHome.SHARED))
        // Sin ningún grupo con ella: solo su gente.
        val alone = box("kig", d.copy(organizations = listOf(org("kig", "Kiggu")), people = listOf(person("moni", "kig")), workspaces = emptyList(), conversations = emptyList()))!!
        assertEquals(0, alone.count); assertEquals(listOf("moni"), alone.people.map { it.id }); assertFalse(alone.canInvite)
    }

    @Test fun `las reuniones y las tareas se piden donde puedo escribir`() {
        assertEquals("ni donde no escribo ni donde soy invitado; tampoco en uno que ellos no ven", setOf("Finanzas", "Comité"), box("andes")!!.places(d).mapTo(HashSet()) { it.id })
        assertEquals(listOf("Piloto"), box("pending:nestlé")!!.places(d).map { it.id })
    }

    @Test fun `sus reuniones son las de sus grupos y las que tienen a alguien de alla`() {
        val now = CompanyWorld.NOW
        fun at(hours: Int) = java.time.Instant.ofEpochMilli(now + hours * 3_600_000L).toString()
        fun meeting(id: String, chat: String, by: String = "ana", people: List<String> = listOf("ana"), hours: Int = 2, says: String = "yes", off: Boolean = false) =
            CalendarEventDTO(id = id, conversationId = chat, title = id, organizerId = by, startsAt = at(hours), endsAt = at(hours + 1), invitees = people.map { Invitee(it, says) }, cancelledAt = if (off) at(0) else null)
        val events = listOf(meeting("en su grupo", "Finanzas"), meeting("en el hilo", "hilo", hours = 3), meeting("con James en otro", "Dudas", people = listOf("james"), hours = 4), meeting("la organiza Vale", "Comité", by = "vale", hours = 5),
            meeting("sin ellos en Comité", "Comité"), meeting("de mi equipo", "Marketing"), meeting("la semana pasada", "Finanzas", hours = -170), meeting("James dijo que no", "Dudas", people = listOf("james"), says = "no"), meeting("cancelada", "Finanzas", off = true))
        val m = AgendaRules.meetingsWith(events, box("andes")!!.reach(), now)
        assertEquals(listOf("en su grupo", "en el hilo", "con James en otro", "la organiza Vale"), m.next.map { it.id }); assertEquals(listOf("la semana pasada"), m.past.map { it.id })
        assertEquals("de la mía, solo las de sus grupos", listOf("de mi equipo"), AgendaRules.meetingsWith(events, box("x")!!.reach(), now).next.map { it.id })
    }

    @Test fun `sus tareas se separan en las mias, las de ellos y las demas`() {
        fun task(id: String, chat: String?, who: String?, by: String = "ana", parent: String? = null, status: String = "open") =
            IssueDTO(id = id, conversationId = chat, title = id, status = status, createdBy = by, ownerId = who, assigneeIds = listOfNotNull(who), parentIssueId = parent, updatedAt = "2026-12-01")
        val tasks = listOf(task("mía", "Finanzas", "danny"), task("de James", "Finanzas", "james"), task("sin nadie", "Finanzas", null), task("parte", "Finanzas", "james", parent = "de James"), task("la que ellos no ven", "Renovación", "ana"),
            task("cerrada", "Finanzas", "james", status = "done"), task("de mi equipo", "Marketing", "ana"), task("personal", null, "danny", by = "james"))
        val t = AgendaRules.tasksWith(tasks, "danny", box("andes")!!.reach(tasks = true))
        assertEquals(listOf("mía"), t.mine.map { it.id }); assertEquals("una parte va con su tarea", listOf("de James"), t.theirs.map { it.id }); assertEquals(setOf("sin nadie", "la que ellos no ven"), t.rest.mapTo(HashSet()) { it.id })
        assertEquals("sin la principal a la vista, la parte sí sale", listOf("parte"), AgendaRules.tasksWith(tasks.filter { it.id != "de James" }, "danny", box("andes")!!.reach(true)).theirs.map { it.id })
    }

    @Test fun `las comunidades en comun`() {
        val andes = box("andes")!!; val mine = box("x")!!
        assertEquals(listOf("Red", "Lectura"), andes.communities(d).map { it.name }); assertEquals("de la mía, las que organiza", listOf("Red"), mine.communities(d).map { it.name }); assertTrue(box("ros")!!.communities(d).isEmpty())
        assertEquals(listOf("2 personas de allá", "La organiza"), andes.communities(d).map { andes.role(it) }); assertEquals(listOf("5 personas"), mine.communities(d).map { mine.role(it) })
    }

    // ---------- Encontrarla ----------
    @Test fun `se busca desde dos letras`() {
        fun found(q: String) = QuickSearch.companies(d, q).map { it.id }
        assertEquals("con una letra saldría casi cualquiera", emptyList<String>(), found("u")); assertEquals(emptyList<String>(), found("  k "))
        assertEquals("también la que no ha entrado", listOf("pending:nestlé"), found("nestl")); assertEquals(listOf("pending:nestlé"), found("NESTLÉ"))
        assertEquals(listOf("andes", "ros"), found("universidad")); assertEquals(listOf("andes"), found("andes"))
        assertEquals("la mía, al final", listOf("andes", "ros", "x"), found("er"))
        assertEquals("una comunidad no es una empresa", emptyList<String>(), found("red"))
    }
}
