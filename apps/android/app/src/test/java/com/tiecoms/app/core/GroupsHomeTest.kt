package com.tiecoms.app.core

import com.tiecoms.app.core.CompanyWorld.build
import com.tiecoms.app.core.CompanyWorld.chat
import com.tiecoms.app.core.CompanyWorld.draw
import com.tiecoms.app.core.CompanyWorld.ids
import com.tiecoms.app.core.CompanyWorld.name
import com.tiecoms.app.core.CompanyWorld.rows
import com.tiecoms.app.core.CompanyWorld.space
import com.tiecoms.app.core.CompanyWorld.spaces
import com.tiecoms.app.core.CompanyWorld.title
import com.tiecoms.app.core.CompanyWorld.world
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** CH125: Grupos por empresa. Los mismos casos de la web (groups-home.test.ts) y del iPhone (GroupsHomeTests). La página de una comunidad: CommunitiesTest. */
class GroupsHomeTest {
    @get:Rule val spanish = InSpanish()

    private fun rail(d: BootstrapDTO) = build(d).let { h -> (h.own.filter { it.count > 0 } + h.companies + h.communities).map { "${name(it)} ${it.news.chats}" } }
    private fun said(d: BootstrapDTO, id: String, within: String? = null): String? = rows(d).first { it.id == id }.let { it.who.line(title(d)(it.c), within)?.text }

    // ---------- Una tarjeta por empresa ----------
    @Test fun `cada grupo va con quien de verdad esta adentro y la mia va primero`() {
        val d = world(chat("Marketing", "casa", "danny ana"), chat("Finanzas", "rel", "danny james"), chat("Soporte", "rel-2", "danny james"), chat("Diplomas", "rel-ros", "danny camila"))
        assertEquals(listOf("Xertify [Marketing]", "Universidad de los Andes [Finanzas, Soporte]", "Universidad del Rosario [Diplomas]", "Nestlé []", "red []"), draw(d))
    }

    @Test fun `mi empresa sin grupos no ocupa el primer lugar`() =
        assertEquals(listOf("Universidad de los Andes [Finanzas]", "Nestlé []", "red []", "Xertify []"), draw(world(chat("Finanzas", "rel", "danny james"))))

    @Test fun `uno entre varias empresas va aparte y se llega a el desde cada una`() {
        val d = world(chat("Comité", "rel", "danny james camila"), chat("Mesa", "rel", "danny james camila moni"), chat("Finanzas", "rel", "danny james")); val h = build(d)
        assertEquals(listOf("Universidad de los Andes [Finanzas] +[Comité, Mesa]", "Nestlé []", "varias [Comité, Mesa]", "red []", "Xertify []"), draw(d))
        // Con Rosario y con Kiggu solo coincido ahí: no gastan tarjeta, pero tocar su nombre abre su perfil y ahí están.
        assertEquals(listOf("Universidad de los Andes 3", "Universidad del Rosario 2", "Kiggu 1", "Nestlé 0"), h.companies.map { "${name(it)} ${it.count}" })
        assertEquals("Mesa", ids(h.box("kig")?.also))
        assertTrue(GroupsHome.allShared(h.several!!.rows)); assertFalse(GroupsHome.allShared(rows(d)))
    }

    /** Tiene su tarjeta, pero Laura no es una empresa: «2 empresas» son las dos de verdad. */
    @Test fun `alguien a su nombre no cuenta como empresa`() {
        val d = world(chat("a", "rel", "danny james"), chat("b", "rel-ros", "danny camila"), chat("c", "suyo", "danny laura"), spaces = spaces() + space("suyo", "x", "sola"))
            .let { it.copy(organizations = it.organizations + CompanyWorld.org("sola", "Laura Peña").copy(personId = "laura"), people = it.people + CompanyWorld.person("laura", "sola")) }
        val home = build(d)
        assertEquals("c", ids(home.box("sola")?.rows)); assertEquals(home.companies.size - 1, home.companyCount); assertEquals(build(world(chat("a", "rel", "danny james"), chat("b", "rel-ros", "danny camila"))).companies.size, home.companyCount)
    }

    @Test fun `uno de mi casa con alguien de fuera sigue siendo mio`() {
        val h = build(world(chat("Producto", "casa", "danny ana moni"), chat("Feria", "casa", "danny james moni")))
        assertEquals(listOf("Producto", "Feria"), listOf(ids(h.own[0].rows), ids(h.own[0].also)))
        assertEquals("Feria, Producto", ids(h.box("kig")?.also))
        assertEquals("Feria", ids(h.several?.rows))
    }

    @Test fun `mi canal propio sobre una empresa va con ella`() {
        val h = build(world(chat("Renovación", "rel", "danny ana", kind = "internal")))
        assertEquals("Renovación", ids(h.box("andes")?.rows)); assertTrue(h.own[0].rows.isEmpty())
    }

    @Test fun `una comunidad es otro cuento`() {
        val h = build(world(chat("Dudas", "red", "danny james camila moni")))
        assertEquals("aunque adentro haya muchas empresas", "Dudas", ids(h.communities[0].rows))
        assertNull(h.several); assertEquals(listOf("Nestlé"), h.companies.map(::name))
    }

    @Test fun `la empresa que aun no entra sale por su nombre`() {
        val b = build(world(chat("Piloto", "espera", "danny"))).box("pending:nestlé")!!
        assertTrue(b.company!!.isPending); assertEquals("ahí se crea el siguiente grupo con ella", "espera", b.space?.id); assertEquals("Piloto", ids(b.rows)); assertTrue(b.canInvite)
    }

    // ---------- Cada lado ve a la otra empresa ----------
    private val all = arrayOf(
        chat("Marketing", "casa", "danny ana"), chat("Finanzas", "rel", "danny james", unread = 2), chat("Renovación", "rel", "danny ana", kind = "internal"),
        chat("Comité", "rel", "danny james camila", unread = 1), chat("Diplomas", "rel-ros", "danny camila"), chat("Dudas", "red", "danny james camila", unread = 4))
    /** Lo que el servidor le manda a cada quien: sus grupos y los espacios donde está. */
    private fun seen(by: String, mine: String): BootstrapDTO = all.filter { by in it.memberIds }.let { own -> world(*own.toTypedArray(), spaces = spaces().filter { w -> own.any { it.workspaceId == w.id } }, me = by, mine = mine) }

    @Test fun `danny, de Xertify, ve a Los Andes y a Rosario`() = assertEquals(
        listOf("Xertify [Marketing]", "Universidad de los Andes [Finanzas, Renovación] +[Comité]", "Universidad del Rosario [Diplomas] +[Comité]", "Nestlé []", "varias [Comité]", "red [Dudas]"), draw(world(*all)))

    @Test fun `james, de Los Andes, ve a Xertify`() {
        val d = seen("james", "andes")
        assertEquals(listOf("Xertify [Finanzas] +[Comité]", "varias [Comité]", "red [Dudas]", "Universidad de los Andes []"), draw(d))
        assertEquals("Xertify + Rosario", said(d, "Comité"))
        assertEquals("Xertify es de fuera para quien es de Los Andes", GroupBox.Kind.COMPANY, build(d).box("x")?.kind); assertEquals(listOf("andes"), build(d).own.map { it.id })
    }

    @Test fun `camila, de Rosario, ve a Xertify`() {
        val d = seen("camila", "ros")
        assertEquals(listOf("Xertify [Diplomas] +[Comité]", "varias [Comité]", "red [Dudas]", "Universidad del Rosario []"), draw(d))
        assertEquals(listOf("Universidad de los Andes", "Xertify"), rows(d).first { it.id == "Comité" }.who.others.map { it.name }.sorted())
    }

    @Test fun `el numero de cada cara es el de los chats por leer que hay adentro`() {
        assertEquals(listOf("Xertify 0", "Universidad de los Andes 2", "Universidad del Rosario 1", "Nestlé 0", "red 1"), rail(world(*all)))
        assertEquals(listOf("Xertify 2", "Universidad del Rosario 1", "red 1"), rail(seen("james", "andes")))
    }

    /** Comité suma en Los Andes, en Rosario y en «Entre varias»: el total no se saca sumando tarjetas. */
    @Test fun `el total no cuenta dos veces uno compartido`() {
        val d = world(*all); val h = build(d)
        assertEquals("sumando las cajas saldría de más", 5, h.all.sumOf { it.news.chats })
        assertEquals(3, GroupNews.unread(d, rows(d))); assertEquals("lo mismo que dice la pestaña", InboxCount.of(d, CompanyWorld.NOW).groups, GroupNews.unread(d, rows(d)))
    }

    /** Lo de un hilo cuenta en su grupo: el hilo no se lista. */
    @Test fun `un hilo sin leer cuenta como su grupo`() {
        val thread = chat("hilo", "rel", "danny james", unread = 3, mentions = 1).copy(parentId = "Finanzas", deriveKind = "thread")
        val d = world(chat("Finanzas", "rel", "danny james"), thread); val b = build(d).box("andes")!!
        assertEquals("Finanzas", ids(b.rows)); assertEquals(GroupNews(1, 1), b.news)
        assertEquals("con «Sin leer» sale su grupo", "Finanzas", ids(b.shown(true)))
    }

    // ---------- Nada salta de lugar ----------
    private fun three(c: ConversationDTO = chat("C", "rel-ros", "danny camila")) = world(chat("A", "rel", "danny james"), chat("B", "rel", "danny james"), c)

    @Test fun `un mensaje nuevo no mueve las empresas y fijar si`() {
        fun order(d: BootstrapDTO) = build(d).companies.map(::name)
        assertEquals(listOf("Universidad de los Andes", "Universidad del Rosario", "Nestlé"), order(three()))
        assertEquals(order(three()), order(three(chat("C", "rel-ros", "danny camila", unread = 9, mentions = 2, at = "2026-12-22T10:00:00Z"))))
        assertEquals("Universidad del Rosario", order(three(chat("C", "rel-ros", "danny camila", pinned = "2026-12-01T00:00:00Z"))).first())
    }

    @Test fun `adentro, lo fijado y lo que falta por leer va primero`() {
        val d = world(chat("viejo", "rel", "danny james", at = "2026-12-01T00:00:00Z"), chat("nuevo", "rel", "danny james", at = "2026-12-21T00:00:00Z"),
            chat("sin leer", "rel", "danny james", unread = 1), chat("fijado", "rel", "danny james", pinned = "2026-12-02T00:00:00Z"))
        assertEquals("fijado, sin leer, nuevo, viejo", ids(build(d).box("andes")?.rows))
    }

    /** Lo que hace que un mensaje nuevo solo vuelva a pintar su tarjeta: las demás conservan hasta el mismo objeto. */
    @Test fun `solo cambia la empresa con novedades`() {
        val first = build(three()); val after = build(three(chat("C", "rel-ros", "danny camila", unread = 1)), first)
        assertSame(first.box("andes"), after.box("andes")); assertSame(first.communities[0], after.communities[0])
        assertNotSame(first.box("ros"), after.box("ros")); assertNotEquals(first.box("ros"), after.box("ros"))
        assertEquals(first, build(three(), first))
    }

    @Test fun `«Sin leer» deja lo que falta`() {
        val d = world(chat("Marketing", "casa", "danny ana"), chat("Finanzas", "rel", "danny james", unread = 3), chat("Soporte", "rel", "danny james"), chat("Diplomas", "rel-ros", "danny camila"),
            chat("Comité", "rel", "danny james camila", unread = 1))
        assertEquals(listOf("Universidad de los Andes [Finanzas] +[Comité]", "varias [Comité]"), draw(d, unreadOnly = true))
        assertEquals("la tarjeta sigue diciendo cuántos son en total", "3 grupos · james, vale", build(d).cards(true).first().summary(d))
    }

    @Test fun `los avisos de una comunidad van arriba aunque otro grupo tenga algo nuevo`() {
        val d = world(chat("Dudas", "red", "danny james", unread = 5), chat("Avisos", "red", "danny james"), spaces = spaces(CommunityInfoDTO(announcementsId = "Avisos")))
        val rows = build(d).communities[0].rows
        assertEquals("Avisos, Dudas", ids(rows)); assertEquals(listOf(Sign.ANNOUNCEMENTS, Sign.GROUP), rows.map { it.who.sign(it.c) })
    }

    @Test fun `dos grupos de la misma empresa que se llaman igual dicen de que espacio son`() {
        val same = world(chat("a", "rel", "danny james").copy(name = "Finanzas"), chat("b", "rel-2", "danny james").copy(name = " finanzas"), chat("c", "rel-ros", "danny camila").copy(name = "Finanzas"))
        assertEquals(mapOf("a" to "rel · Finanzas", "b" to "rel-2 ·  finanzas", "c" to null), rows(same).associate { it.id to it.label })
    }

    // ---------- Lo que tengo con una empresa ----------
    private val withAndes = world(chat("Finanzas", "rel", "danny james vale"), chat("Soporte", "rel", "danny james", unread = 1), chat("Comité", "rel", "danny vale camila"),
        chat("Renovación", "rel", "danny ana", kind = "internal"), chat("Dudas", "red", "danny james"))

    @Test fun `su perfil separa sus grupos, los compartidos y los que no ve`() {
        val b = build(withAndes).box("andes")!!
        assertEquals(listOf("Soporte, Finanzas", "Comité", "Renovación"), listOf(ids(b.own), ids(b.also), ids(b.inside)))
        assertEquals("primero con quien más grupos comparto", listOf("james", "vale"), b.people.map { it.id }); assertEquals(4, b.count)
        assertEquals(listOf(Sign.LOCK), b.inside.map { it.who.sign(it.c) })
    }

    @Test fun `dentro de una empresa no se repite su nombre`() {
        assertEquals(listOf("U. de los Andes", "Los Andes + Rosario", "red", "U. de los Andes · interno"), listOf("Finanzas", "Comité", "Dudas", "Renovación").map { said(withAndes, it) })
        assertEquals(listOf(null, "+ U. del Rosario", "+ U. de los Andes", null), listOf("Finanzas" to "andes", "Comité" to "andes", "Comité" to "ros", "Dudas" to "community:red").map { said(withAndes, it.first, it.second) })
    }

    @Test fun `tambien tiene perfil la que solo conozco por una comunidad`() {
        val d = world(chat("Dudas", "red", "danny camila"), spaces = listOf(space("casa", "x", home = true), space("red", "x", "ros", people = listOf("danny", "camila"), community = CommunityInfoDTO()))); val h = build(d)
        assertNull(h.box("ros"))
        val ros = h.company(d, "ros")!!
        assertEquals("Universidad del Rosario", ros.company?.name); assertEquals(0, ros.count); assertEquals(listOf("camila"), ros.people.map { it.id }); assertFalse("no hay relación a dónde invitar", ros.canInvite)
        assertEquals(GroupBox.Kind.OWN, h.company(d, "x")?.kind)
        assertEquals("una comunidad tiene su página; las otras ya no se conocen", listOf(null, null, null, null), listOf("nadie", "pending:otra", "community:red", GroupsHome.SHARED).map { h.company(d, it) })
        val empty = world(); assertEquals("Nestlé", build(empty).company(empty, "pending:nestlé")?.company?.name)
    }

    @Test fun `donde solo soy invitado no hay nada que crear`() {
        val b = build(world(chat("Entrega", "ajeno", "danny moni"), spaces = listOf(space("casa", "x", home = true), space("ajeno", "kig", "andes", role = "guest")))).box("kig")!!
        assertTrue(b.guest); assertEquals(GroupBox.Kind.COMPANY, b.kind); assertFalse(b.canCreate); assertFalse(b.canInvite); assertEquals("Invitado", b.tag)
    }

    @Test fun `a mi equipo invita quien administra mi empresa`() {
        val d = world(chat("Marketing", "casa", "danny ana"))
        assertTrue(build(d).own[0].canInvite)
        assertFalse(build(d.copy(organizations = d.organizations.map { if (it.id == "x") it.copy(myRole = "member") else it })).own[0].canInvite)
    }

    // ---------- Lo que dice cada tarjeta ----------
    @Test fun `el resumen y la etiqueta de cada tarjeta`() {
        val d = world(*all, spaces = spaces(people = listOf("danny", "james", "camila"))); val h = build(d)
        val x = h.box("x")!!; val andes = h.box("andes")!!; val nestle = h.box("pending:nestlé")!!; val red = h.communities[0]
        assertEquals("1 grupo · ana", x.summary(d)); assertEquals("Tu empresa", x.tag)
        assertEquals("cuenta también los que comparte con otras", "3 grupos · james, vale", andes.summary(d)); assertNull(andes.tag); assertEquals("U. de los Andes", andes.name)
        assertEquals("1 grupo · Los Andes, Rosario", h.several?.summary(d)); assertEquals("Entre varias empresas", h.several?.name)
        assertEquals("1 grupo · 3 personas de 3 empresas", red.summary(d)); assertEquals("Comunidad", red.tag)
        assertEquals("aún no entra", nestle.summary(d)); assertEquals("Pendiente", nestle.tag)
        assertEquals("TalkBack lee el nombre completo", "Universidad de los Andes, 3 grupos, 2 chats sin leer", andes.spoken(listOf("3 grupos")))
        assertEquals(listOf("Ver el perfil de U. de los Andes", "Abrir comunidad", null), listOf(andes, red, h.several!!).map { it.viewLabel })
        inEnglish {
            assertEquals("1 group · ana", x.summary(d)); assertEquals("My company", x.tag); assertEquals("1 group · 3 people from 3 companies", red.summary(d))
            assertEquals("Universidad de los Andes, 2 unread chats", andes.spoken()); assertEquals("Across several companies", h.several.name)
        }
    }

    @Test fun `la busqueda encuentra por empresa, persona y espacio`() {
        val d = world(*all); val rows = rows(d)
        fun found(q: String) = GroupsHome.search(d, rows, q, title(d)).mapTo(HashSet()) { it.id }
        assertEquals("sin tildes ni mayúsculas", setOf("Renovación"), found("renovacion"))
        assertEquals(setOf("Comité", "Diplomas", "Dudas"), found("CAMILA"))
        assertEquals("también los que comparte con otras", setOf("Diplomas", "Comité", "Dudas"), found("rosario"))
        assertEquals(rows.mapTo(HashSet()) { it.id }, found("  ")); assertTrue(found("zzz").isEmpty()); assertTrue("yo estoy en todos: buscarme no sirve de nada", found("danny").isEmpty())
    }

    // ---------- Lo que va dentro de una tarjeta ----------
    /** Bajo cada grupo van hasta tres tareas y «+N»; al buscar se abre solo el que tiene una que coincide. */
    @Test fun `las tareas de cada grupo`() {
        fun issue(id: String, due: String? = null, status: String = "open", parent: String? = null) = IssueDTO(id = id, conversationId = "Finanzas", title = id, status = status, dueDate = due, parentIssueId = parent, createdAt = "2026-12-20T10:00:00Z")
        val rows = rows(world(chat("Finanzas", "rel", "danny james"), chat("Soporte", "rel-2", "danny james").copy(openIssues = 4)))
        val issues = listOf(issue("Factura", "2026-12-01"), issue("Pago", "2026-12-24"), issue("Contrato", "2026-12-25"), issue("Póliza", "2026-12-26"), issue("Acta"), issue("Vieja", status = "done"), issue("Paso", parent = "Pago"))
        val tasks = GroupsTree.openByGroup(issues)
        assertEquals("las mismas que ya salían bajo el grupo", GroupsTree.openIssues(issues, "Finanzas"), tasks?.get("Finanzas"))
        fun lines(folds: Set<String> = emptySet(), q: String = "", all: Map<String, List<IssueDTO>>? = tasks) = GroupLine.list(rows, all, folds, q, "andes", "2026-12-23")
        assertEquals("plegadas, solo el chip", listOf(GroupLine.Group(rows[0], 5, 1, false, "andes|Finanzas"), GroupLine.Group(rows[1], 0, 0, false, "andes|Soporte")), lines())
        val open = lines(setOf(GroupsTree.issuesKey("Finanzas")))
        assertEquals(listOf("Finanzas", "i:Factura", "i:Pago", "i:Contrato", "more:Finanzas", "Soporte").map { "andes|$it" }, open.map { it.key })
        assertTrue((open[0] as GroupLine.Group).open); assertFalse("la guía sigue hasta «+2 tareas»", (open[3] as GroupLine.Task).last); assertEquals(2, (open[4] as GroupLine.MoreTasks).n)
        val found = lines(q = " poliza "); assertEquals(listOf("Finanzas", "i:Póliza", "Soporte").map { "andes|$it" }, found.map { it.key }); assertTrue((found[1] as GroupLine.Task).last)
        assertEquals("mientras llegan, las que contó el servidor", listOf(0, 4), lines(all = GroupsTree.openByGroup(emptyList())).map { (it as GroupLine.Group).tasks })
    }

    /** Uno entre varias empresas sale en su tarjeta y, al abrir «N más con otras empresas», en la de cada una: una lista no aguanta dos claves iguales. */
    @Test fun `dos tarjetas con el mismo grupo no chocan`() {
        val h = build(world(chat("Comité", "rel", "danny james camila"), chat("Finanzas", "rel", "danny james")))
        val keys = h.cards().flatMap { b -> GroupLine.list(b.rows + b.also, null, emptySet(), box = b.id) }.map { it.key }
        assertEquals(listOf("andes|Finanzas", "andes|Comité", "shared|Comité"), keys)
    }

    @Test fun `plegar las tarjetas no toca las tareas`() {
        val start = setOf(GroupsTree.issuesKey("Finanzas"), CardFolds.also("andes"))
        val shut = CardFolds.fold(start, listOf("x", "andes"))
        assertTrue(shut.containsAll(listOf(CardFolds.card("x"), CardFolds.card("andes")))); assertTrue(GroupsTree.issuesKey("Finanzas") in shut)
        assertEquals("y al desplegar quedan como al empezar", setOf(GroupsTree.issuesKey("Finanzas")), CardFolds.unfold(shut))
    }

    /** Lo que se ve al abrir sin red es la copia guardada: nada de la comunidad se puede perder ahí. */
    @Test fun `la comunidad sobrevive a la copia guardada`() {
        val info = CommunityInfoDTO(description = "Registro", icon = "🎓", color = "#0A7C87", announcementsId = "Avisos", requests = 2, more = 3)
        val d = world(chat("Avisos", "red", "danny james", access = "announcements"), chat("Junta", "red", "danny james", access = "private"), spaces = spaces(info, listOf("danny", "james")))
        val back = TcJson.decodeFromString(BootstrapDTO.serializer(), TcJson.encodeToString(BootstrapDTO.serializer(), d))
        assertEquals(d, back); assertEquals(info, back.workspaces.first { it.id == "red" }.community); assertEquals(build(d), build(back))
        assertEquals(listOf("announcements", "private"), back.conversations.map { it.communityAccess })
        val red = build(back).communities[0]; assertEquals(listOf(2, 3), listOf(red.requests, red.more))
    }

    /** Con setecientos chats: lo que se arma para todos no puede sentirse. El límite es ancho para que no falle por la máquina. */
    @Test fun `setecientos grupos se arman rapido`() {
        val many = (1..700).map { i -> chat("g$i", if (i % 3 == 0) "red" else if (i % 3 == 1) "rel" else "rel-ros", if (i % 5 == 0) "danny james camila" else if (i % 3 == 1) "danny james" else "danny camila", unread = i % 4) }
        val d = world(*many.toTypedArray()); build(d)
        val start = System.nanoTime(); repeat(5) { build(d) }
        val ms = (System.nanoTime() - start) / 5_000_000
        assertTrue("tardó $ms ms", ms < 250)
        assertEquals(700, build(d).let { h -> (h.own + h.companies + listOfNotNull(h.several) + h.communities).sumOf { it.rows.size } })
    }
}
