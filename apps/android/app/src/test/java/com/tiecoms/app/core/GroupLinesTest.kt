package com.tiecoms.app.core

import com.tiecoms.app.core.CompanyWorld.NOW
import com.tiecoms.app.core.CompanyWorld.build
import com.tiecoms.app.core.CompanyWorld.chat
import com.tiecoms.app.core.CompanyWorld.org
import com.tiecoms.app.core.CompanyWorld.person
import com.tiecoms.app.core.CompanyWorld.rows
import com.tiecoms.app.core.CompanyWorld.spaces
import com.tiecoms.app.core.CompanyWorld.world
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** CH125 · Qué va en cada renglón de Grupos y en qué orden, los participantes por empresa y lo que espera escrito en un chat. */
class GroupLinesTest {
    @get:Rule val spanish = InSpanish()
    private val today = "2026-12-22"
    private fun task(id: String, conv: String, due: String? = null, title: String = id) = IssueDTO(id = id, conversationId = conv, title = title, dueDate = due)
    private fun names(lines: List<GroupLine>) = lines.map { when (it) {
        is GroupLine.Block -> "[${it.block.name}]"; is GroupLine.Group -> it.row.id + (if (it.tasks > 0) " ${it.tasks}" else "") + (if (it.overdue > 0) "!${it.overdue}" else "")
        is GroupLine.Task -> "- ${it.issue.id}" + if (it.last) "." else ""; is GroupLine.MoreTasks -> "+${it.n}"; is GroupLine.Wa -> "wa ${it.chat.jid}"; is GroupLine.Mail -> "correo ${it.pin.key}"
    } }
    private fun names(parts: List<CardPart>, @Suppress("UNUSED_PARAMETER") cards: Unit) = parts.map { when (it) {
        is CardPart.Head -> "== ${it.box.id}" + if (it.folded) " plegada" else ""; is CardPart.Line -> names(listOf(it.line)).single() + (if (it.brief) "" else " (dice con quién)")
        is CardPart.Asks -> "piden ${it.box.requests}"; is CardPart.More -> "explorar ${it.box.more}"; is CardPart.First -> "el primero"; is CardPart.Also -> "también ${it.box.also.size}" + if (it.open) " abierto" else ""
    } }

    // ---------- Recientes ----------
    @Test fun `recientes va por separadores, con WhatsApp en su lugar y los correos al final de lo fijado`() {
        val d = world(chat("viejo", "rel", "danny james", at = "2026-12-18T10:00:00Z"), chat("nuevo", "rel", "danny james", at = "2026-12-21T10:00:00Z"),
            chat("falta", "rel", "danny vale", unread = 2, at = "2026-12-19T10:00:00Z"), chat("fijo", "casa", "danny ana", pinned = "2026-12-01T00:00:00Z", at = "2026-12-10T10:00:00Z"))
        val wa = listOf(WaChatDTO(accountId = "a", jid = "w1", name = "Proveedor", lastMessageAt = "2026-12-20T10:00:00Z"))
        val mail = listOf(MailPinDTO(threadKey = "t1", subject = "Contrato"))
        val lines = GroupLine.recent(rows(d), wa, mail, emptyMap(), emptySet(), nowMs = NOW, today = today)
        assertEquals(listOf("[PINNED]", "fijo", "correo ${mail[0].key}", "[UNREAD]", "falta", "[RECENT]", "nuevo", "wa w1", "viejo"), names(lines))
        // Al buscar o con «Sin leer» prendido va todo seguido, sin títulos.
        assertEquals(listOf("fijo", "falta", "nuevo", "wa w1", "viejo"), names(GroupLine.recent(rows(d), wa, emptyList(), emptyMap(), emptySet(), split = false, nowMs = NOW, today = today)))
        assertEquals("ninguna clave se repite", lines.size, lines.map { it.key }.toSet().size)
    }

    @Test fun `sin nada fijado no sale ese titulo y un correo fijado lo trae solo`() {
        val d = world(chat("uno", "rel", "danny james"))
        assertEquals(listOf("[RECENT]", "uno"), names(GroupLine.recent(rows(d), emptyList(), emptyList(), emptyMap(), emptySet(), nowMs = NOW, today = today)))
        val mail = MailPinDTO(threadKey = "t1")
        assertEquals(listOf("[PINNED]", "correo ${mail.key}", "[RECENT]", "uno"), names(GroupLine.recent(rows(d), emptyList(), listOf(mail), emptyMap(), emptySet(), nowMs = NOW, today = today)))
    }

    @Test fun `bajo un grupo van hasta tres tareas y cuantas mas hay`() {
        val d = world(chat("uno", "rel", "danny james"))
        val tasks = mapOf("uno" to listOf(task("a", "uno", "2026-12-20"), task("b", "uno", today), task("c", "uno"), task("d", "uno", title = "Enviar el diseño")))
        fun list(folds: Set<String>, query: String = "") = names(GroupLine.list(rows(d), tasks, folds, query, today = today))
        assertEquals("plegadas: solo el chip, y lo de hoy no está vencido", listOf("uno 4!1"), list(emptySet()))
        assertEquals(listOf("uno 4!1", "- a", "- b", "- c", "+1"), list(setOf(GroupsTree.issuesKey("uno"))))
        assertEquals("al buscar se abre con la que coincide, sin importar tildes", listOf("uno 4!1", "- d."), list(emptySet(), "DISENO"))
        assertEquals("sin las tareas todavía, la cuenta del servidor", listOf("uno 7"), names(GroupLine.list(rows(world(chat("uno", "rel", "danny james").copy(openIssues = 7))), null, emptySet(), today = today)))
    }

    // ---------- Las tarjetas ----------
    private val several = arrayOf(chat("soporte", "rel", "danny james", unread = 1), chat("tarifas", "rel", "danny vale"), chat("comite", "rel", "danny james camila"), chat("equipo", "casa", "danny ana"))
    private fun card(d: BootstrapDTO, id: String, folds: Set<String> = emptySet(), unreadOnly: Boolean = false) = names(CardPart.of(build(d).box(id)!!, emptyMap(), folds, unreadOnly, today), Unit)

    @Test fun `la tarjeta de una empresa trae los suyos y desde ahi se llega a los compartidos`() {
        val d = world(*several)
        assertEquals(listOf("== andes", "soporte", "tarifas", "también 1"), card(d, "andes"))
        assertEquals(listOf("== andes", "soporte", "tarifas", "también 1 abierto", "comite"), card(d, "andes", setOf(CardFolds.also("andes"))))
        assertEquals("plegada queda solo su nombre", listOf("== andes plegada"), card(d, "andes", setOf(CardFolds.card("andes"), CardFolds.also("andes"))))
        assertEquals("en la de varias cada fila dice con quién es", listOf("== shared", "comite (dice con quién)"), card(d, "shared"))
        // El mismo grupo en dos tarjetas a la vez no choca en la lista.
        val open = setOf(CardFolds.also("andes"), CardFolds.also("ros"))
        val keys = build(d).cards().flatMap { CardPart.of(it, emptyMap(), open, today = today) }.map { it.key }
        assertEquals(keys.size, keys.toSet().size)
    }

    @Test fun `con «Sin leer» se ve lo que falta aunque este plegada, y nada mas`() {
        val folds = setOf(CardFolds.card("andes"), CardFolds.also("andes"))
        assertEquals(listOf("== andes", "soporte"), card(world(*several), "andes", folds, unreadOnly = true))
        val head = CardPart.of(build(world(*several)).box("andes")!!, emptyMap(), folds, true, today).first() as CardPart.Head
        assertFalse("ahí no se pliega", head.foldable); assertEquals(1, head.news.chats)
    }

    /** Su número es el de lo que se ve debajo: con «Sin leer» el compartido no está en esta tarjeta, está en la de varias. */
    @Test fun `lo que falta por leer cuenta lo que muestra la tarjeta`() {
        val andes = build(world(chat("soporte", "rel", "danny james", unread = 1), chat("comite", "rel", "danny james camila", unread = 2))).box("andes")!!
        fun news(unreadOnly: Boolean) = (CardPart.of(andes, emptyMap(), emptySet(), unreadOnly, today).first() as CardPart.Head).news.chats
        assertEquals(listOf(2, 1), listOf(news(false), news(true)))
    }

    @Test fun `una comunidad dice quien pide entrar y cuantos grupos hay por explorar`() {
        val d = world(chat("avisos", "red", "danny james", access = "open"), chat("dudas", "red", "danny camila", access = "open", unread = 1), spaces = spaces(CommunityInfoDTO(announcementsId = "avisos", requests = 2, more = 3), listOf("danny", "james", "camila")))
        assertEquals(listOf("== community:red", "piden 2", "avisos", "dudas", "explorar 3"), card(d, "community:red"))
        assertEquals(listOf("== community:red", "dudas"), card(d, "community:red", unreadOnly = true))
    }

    @Test fun `sin grupos invita a crear el primero, y en una comunidad no`() {
        assertEquals(listOf("== x", "el primero"), card(world(), "x"))
        assertEquals("sus grupos se crean en la web", listOf("== community:red"), card(world(spaces = spaces(CommunityInfoDTO())), "community:red"))
    }

    @Test fun `lo que estaba prendido se recuerda y lo que ya no existe muestra todo`() {
        assertEquals(GroupsFilter.UNREAD, GroupsFilter.of("UNREAD")); assertEquals(GroupsFilter.MENTIONS, GroupsFilter.of("MENTIONS"))
        for (old in listOf("ALL", "ISSUES", "", null)) assertEquals(GroupsFilter.ALL, GroupsFilter.of(old))
    }

    @Test fun `una fila suelta solo cuenta lo de su chat`() {
        val c = chat("uno", "rel", "danny james", unread = 3, mentions = 1)
        val p = ReadTree.alone(c, NOW)
        assertEquals(3 to 1, p.total to p.mentions); assertTrue(p.children.isEmpty())
        assertEquals(0, ReadTree.alone(c.copy(unread = 0, unreadMentions = 0), NOW).total)
    }

    // ---------- El renglón ----------
    @Test fun `con varias empresas se leen todas y no solo la primera`() {
        assertEquals(listOf(30f, 40f), Companies.fit(100f, listOf(30f, 40f)))
        assertEquals("la que mide menos cede lo que le sobra", listOf(20f, 80f), Companies.fit(100f, listOf(20f, 200f)))
        assertEquals(listOf(50f, 50f), Companies.fit(100f, listOf(300f, 200f)))
        assertEquals(listOf(40f, 20f, 40f), Companies.fit(100f, listOf(90f, 20f, 90f)))
        assertEquals("sin espacio no hay anchos negativos", listOf(0f, 0f), Companies.fit(-5f, listOf(10f, 10f)))
        assertEquals(emptyList<Float>(), Companies.fit(100f, emptyList()))
    }

    // ---------- Los participantes ----------
    @Test fun `la gente va por empresa, la mia primero y quien no tiene al final`() {
        val d = world().let { d -> d.copy(organizations = d.organizations + org("sola", "Laura Peña").copy(personId = "laura"), people = d.people + person("laura", "sola") + person("suelto", null)) }
        fun draw(sides: List<GroupInfo.Side>) = sides.joinToString(" | ") { s -> (s.org?.name ?: "—") + ": " + s.people.joinToString(" ") { it.id } }
        val all = listOf("camila", "laura", "danny", "vale", "suelto", "james", "ana").map { Names.person(d, it)!! }
        val sides = GroupInfo.byCompany(d, all)
        // Quien entró a su nombre no es una empresa: va con quien no tiene.
        assertEquals("Xertify: danny ana | Universidad de los Andes: vale james | Universidad del Rosario: camila | —: laura suelto", draw(sides))
        assertEquals("recortar no deja un título sin gente", "Xertify: danny ana | Universidad de los Andes: vale", draw(GroupInfo.first(sides, 3)))
        assertEquals("Xertify: danny ana", draw(GroupInfo.first(sides, 2))); assertEquals("", draw(GroupInfo.first(sides, 0)))
    }

    // ---------- Fotos y textos ----------
    @Test fun `una foto se lee del tamano en que se pinta`() {
        assertEquals(Media.Fill(4, 390, 130), Media.fill(2400, 800, 390, 130))
        // A lo ancho y a lo alto cubre la caja, aunque sobre por un lado.
        for ((w, h) in listOf(2400 to 800, 800 to 2400, 999 to 1001, 4032 to 3024)) for ((bw, bh) in listOf(200 to 200, 390 to 130, 64 to 300)) {
            val f = Media.fill(w, h, bw, bh)
            assertTrue("$w×$h en $bw×$bh: $f", f.width >= minOf(bw, w) && f.height >= minOf(bh, h) && f.sample.countOneBits() == 1)
            assertTrue("nunca lee menos de lo que va a pintar: $f", w / f.sample >= f.width - 1 && h / f.sample >= f.height - 1)
        }
        assertEquals("no agranda una pequeña", Media.Fill(1, 40, 40), Media.fill(40, 40, 400, 400))
    }

    @Test fun `el mensaje espera en su chat y se toma una sola vez`() {
        Prefills.pending.value = emptyMap()
        Prefills.put("c", "Hola, me interesa «Diplomas»."); Prefills.put("vacio", "  ")
        assertNull("no es de otro chat", Prefills.take("otro", "")); assertNull(Prefills.take("vacio", ""))
        assertEquals("sigue después de lo que ya había", "Buenas\nHola, me interesa «Diplomas».", Prefills.take("c", " Buenas \n"))
        assertNull("una sola vez", Prefills.take("c", ""))
        Prefills.put("c", "Hola"); assertEquals("Hola", Prefills.take("c", "   "))
    }
}
