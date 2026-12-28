package com.tiecoms.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/**
 * CH125: en un grupo la gente puede escribir en anónimo. El servidor manda una sola cuenta para todas esas personas y, en cada
 * mensaje, el alias con el que firmó (alias.test.ts de la web y AliasTests del iPhone).
 */
class AliasTest {
    @get:Rule val spanish = InSpanish()

    private val wolf = AnonAliasDTO("k1", "Lobo coral", "Coral Wolf", "🐺", "#F2695C")
    private val deer = AnonAliasDTO("k2", "Ciervo índigo", "Indigo Deer", "🦌", "#4F56D8")
    private fun message(id: String, alias: AnonAliasDTO?, author: String = Alias.USER_ID, at: String = "2026-12-22T10:00:00Z") =
        MessageDTO(id = id, conversationId = "dudas", seq = 1, authorId = author, body = "¿Quién aprueba?", createdAt = at, anon = alias)
    private fun boot(last: LastHumanPreviewDTO? = null) = BootstrapDTO(
        me = UserDTO(id = "danny", name = "Danny Ochoa", primaryOrgId = "x"), organizations = listOf(CompanyWorld.org("x", "Xertify", mine = true), CompanyWorld.org("andes", "Universidad de los Andes")),
        people = listOf(CompanyWorld.person("danny", "x", name = "Danny Ochoa"), CompanyWorld.person("james", "andes", name = "James Ruiz"), PersonDTO(id = Alias.USER_ID, name = "Anónimo", kind = "agent")),
        conversations = listOf(ConversationDTO(id = "dudas", workspaceId = "red", name = "Dudas técnicas", memberIds = listOf("danny", "james"), lastMessageSeq = 5, lastReadSeq = 5, lastHumanPreview = last)))

    @Test fun `el alias firma en mi idioma`() {
        val d = boot(); val m = message("m1", wolf)
        assertEquals("la cita, reenviar, responder y gg", "Lobo coral", Alias.author(d, m)); assertEquals("el aviso, como lo manda el servidor", "🐺 Lobo coral", m.anon!!.signature)
        inEnglish {
            assertEquals("Coral Wolf", Alias.author(d, m)); assertEquals("🐺 Coral Wolf", m.anon.signature)
            assertEquals("sin traducción, el nombre que hay", "Lobo coral", wolf.copy(nameEn = "").shown)
        }
        assertEquals("James Ruiz", Alias.author(d, message("m2", null, author = "james"))); assertNull(Alias.author(d, message("m4", null, author = "ya-no-esta")))
    }

    @Test fun `dos alias seguidos no son una persona`() {
        fun ms(m: MessageDTO) = java.time.Instant.parse(m.createdAt).toEpochMilli()
        fun starts(a: MessageDTO, b: MessageDTO) = Runs.startsRun(a.authorId, a.kind, ms(a), b.authorId, b.kind, ms(b), reply = false, forwarded = false, prevAlias = a.anon?.key, alias = b.anon?.key)
        val first = message("m1", wolf); val same = message("m2", wolf, at = "2026-12-22T10:01:00Z"); val other = message("m3", deer, at = "2026-12-22T10:01:30Z")
        assertFalse("el mismo alias sigue su racha", starts(first, same)); assertTrue("otro alias vuelve a decir quién es", starts(same, other)); assertTrue(starts(other, message("m4", null, at = "2026-12-22T10:02:00Z")))
        assertFalse(starts(message("m5", null, author = "james"), message("m6", null, author = "james", at = "2026-12-22T10:01:00Z")))
    }

    /** Lo que escribí en la web con mi alias no es nuevo para mí: ni línea de «mensajes nuevos», ni cuenta en un tema, ni frena la lectura. */
    @Test fun `lo mio en anonimo no cuenta como nuevo al abrir el chat`() {
        val own = setOf("k1"); fun at(seq: Long, alias: AnonAliasDTO?, author: String = Alias.USER_ID) = message("m$seq", alias, author).copy(seq = seq, topicId = "precios", mentions = listOf(MentionDTO(userId = "danny")))
        val mine = at(6, wolf); val other = at(7, deer); val direct = at(8, null, "danny")
        assertEquals(listOf(true, false, true, false), listOf(Alias.isMine(mine, "danny", own), Alias.isMine(other, "danny", own), Alias.isMine(direct, "danny", own), Alias.isMine(mine, "danny", emptySet())))
        assertEquals("los de estos días y el de hoy", setOf("k0", "k1"), AnonMineDTO(listOf("k0"), wolf).keys); assertEquals(emptySet<String>(), AnonMineDTO(alias = AnonAliasDTO()).keys)
        val all = listOf(mine, other, direct)
        assertEquals("la línea va en el primero de otra persona", ChatNav.Position.Ready(7), ChatNav.position(all, 5, 3, "danny", 8, own = own)); assertEquals(ChatNav.Position.Ready(null), ChatNav.position(listOf(mine), 5, 1, "danny", 6, own = own))
        assertEquals(listOf(7L), ChatNav.unreadMentionSeqs(all, 5, "danny", own))
        assertEquals(mapOf("precios" to 1), Topics.unread(all, setOf("precios"), 5, "danny", own)); assertNull(Topics.autoTopic(listOf(mine), setOf("precios"), 5, "danny", own)); assertEquals(7L, Topics.firstUnreadIn(all, "precios", 5, "danny", own))
        assertEquals("lo mío no hay que verlo para seguir", 8L, ReadProgress().observe(5, 0, all, setOf(7), "danny", emptySet(), own))
    }

    @Test fun `la lista muestra el alias completo`() {
        val said = LastHumanPreviewDTO(seq = 5, authorId = Alias.USER_ID, body = "¿Quién aprueba?", anon = wolf); val d = boot(said)
        assertEquals("«Lobo» a secas no dice cuál", "Lobo coral", Alias.authorShort(d, said)); inEnglish { assertEquals("Coral Wolf", Alias.authorShort(d, said)) }
        assertEquals("de una persona, su primer nombre", "James", Alias.authorShort(d, LastHumanPreviewDTO(seq = 5, authorId = "james", body = "Listo")))
        assertNull(Alias.authorShort(d, LastHumanPreviewDTO(authorId = "ya-no-esta")))
    }

    @Test fun `detras de un alias no hay nadie`() {
        val d = boot(); val c = d.conversations[0]
        assertTrue(message("m1", wolf).isAnonymous); assertTrue("lo guardado por una versión anterior llega sin alias", message("m2", null).isAnonymous); assertFalse(message("m3", null, author = "james").isAnonymous)
        assertFalse("ni en «Mensaje nuevo»", Names.peopleByOrg(d, "").flatMap { it.people }.any { it.id == Alias.USER_ID }); assertTrue(QuickSearch.people(d, "Anónimo").isEmpty())
        assertFalse("ni para sumarlo", InviteRules.candidates(d, c.copy(workspaceId = null, memberIds = listOf("danny"))).any { it.id == Alias.USER_ID })
        assertTrue("ni en la gente de una empresa", GroupsHome.people(d).values.flatten().none { it.id == Alias.USER_ID })
    }

    @Test fun `el alias sobrevive a la copia guardada`() {
        val m = message("m1", wolf); assertEquals(m, TcJson.decodeFromString(MessageDTO.serializer(), TcJson.encodeToString(MessageDTO.serializer(), m)))
        val d = boot(LastHumanPreviewDTO(seq = 5, authorId = Alias.USER_ID, body = "Hola", anon = deer))
        assertEquals("🦌", TcJson.decodeFromString(BootstrapDTO.serializer(), TcJson.encodeToString(BootstrapDTO.serializer(), d)).conversations[0].lastHumanPreview?.anon?.emoji)
        assertNull("un servidor anterior no lo manda", TcJson.decodeFromString(MessageDTO.serializer(), """{"id":"m","conversationId":"c","seq":1,"authorId":"a","anon":null}""").anon)
    }

    @Test fun `en los avisos cada alias es otra persona`() {
        assertNotEquals(Alias.senderKey(Alias.USER_ID, "🐺 Lobo coral"), Alias.senderKey(Alias.USER_ID, "🦌 Ciervo índigo")); assertEquals(Alias.senderKey(Alias.USER_ID, "🐺 Lobo coral"), Alias.senderKey(Alias.USER_ID, "🐺 Lobo coral"))
        assertEquals("james", Alias.senderKey("james", "James Ruiz")); assertEquals("un servidor anterior no manda quién", "James Ruiz", Alias.senderKey(null, "James Ruiz"))
    }

    /** Los doce colores que reparte el servidor (modules/anon-words.ts), sobre el fondo del chat, una hoja y una fila. */
    @Test fun `el nombre de cada alias se lee`() {
        for (css in listOf("#3B82F6", "#22A06B", "#8B5CF6", "#14A89A", "#F07A1C", "#F2695C", "#4F56D8", "#B07BE8", "#2FA9E0", "#C93FBE", "#9A6A35", "#E55A96")) {
            val ink = Companies.ink(css, css)!!
            for (bg in listOf(0xFFFDFAF7, 0xFFFFFFFF, 0xFFF1ECE6, 0xFFF0EAE4)) assertTrue("$css en claro", Contrast.ratio(ink.light, bg) >= 4.5)
            for (bg in listOf(0xFF17161F, 0xFF2A2933, 0xFF1F1E28)) assertTrue("$css en oscuro", Contrast.ratio(ink.dark, bg) >= 4.5)
        }
    }
}
