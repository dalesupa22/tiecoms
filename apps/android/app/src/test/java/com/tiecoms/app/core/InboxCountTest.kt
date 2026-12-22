package com.tiecoms.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** CH125 · Los globos cuentan chats, no mensajes, con la misma regla de la web (apps/web/src/inbox.ts) y del servidor (badges()). */
class InboxCountTest {
    private val now = 1_790_000_000_000L
    private val muted = "2099-01-01T00:00:00Z"
    private val title: (ConversationDTO) -> String = { it.name ?: it.id }

    private fun c(id: String, unread: Int = 0, ws: String? = "w1", kind: String = if (ws == null) "direct" else "group", parent: String? = null, derive: String? = null,
                  mentions: Int = 0, mute: Boolean = false, archived: Boolean = false, pinned: Boolean = false) =
        ConversationDTO(id = id, workspaceId = ws, kind = kind, name = id, lastMessageSeq = unread.toLong(), unread = unread, parentId = parent, deriveKind = derive,
            unreadMentions = mentions, mutedUntil = if (mute) muted else null, archived = archived, pinnedAt = if (pinned) "2026-01-01T00:00:00Z" else null, lastMessageAt = "2026-12-20T10:00:00Z")
    private fun wa(jid: String, place: String?, unread: Int, hidden: Boolean = false) =
        WaChatDTO(accountId = "a1", jid = jid, name = jid, unread = unread, inboxPlace = place, hidden = hidden)
    private fun data(vararg list: ConversationDTO, whatsapp: List<WaChatDTO> = emptyList()) = BootstrapDTO(
        me = UserDTO(id = "u1", primaryOrgId = "o1"), organizations = listOf(OrganizationDTO(id = "o1", name = "Mía", myRole = "owner")),
        workspaces = listOf("w1", "w2").map { WorkspaceDTO(id = it, name = it, owningOrgId = "o1", organizationIds = listOf("o1")) },
        conversations = list.toList(), waInbox = whatsapp,
    )
    private fun count(d: BootstrapDTO) = InboxCount.of(d, now)
    private fun assertCount(groups: Int, dms: Int, d: BootstrapDTO) {
        val n = count(d)
        assertEquals("grupos", groups, n.groups); assertEquals("DMs", dms, n.dms); assertEquals("ícono", groups + dms, n.all)
        assertMatchesLists(d)
    }
    /** La promesa de los globos: al entrar a la pestaña y filtrar «Sin leer» salen exactamente esas filas, en Lista y en Árbol. */
    private fun assertMatchesLists(d: BootstrapDTO) {
        val n = count(d)
        fun rows(r: List<GroupsTree.Row>) = r.filterIsInstance<GroupsTree.Group>().map { it.c.id }.toSet()
        val list = rows(GroupsTree.buildList(d, emptyList(), "", null, emptySet(), title, now, tab = GroupsTree.Tab.UNREAD))
        assertEquals("filas de la Lista", n.groups, list.size)
        assertEquals("filas del Árbol", n.groups - WaInbox.unreadIn(d, WaInbox.GROUPS), rows(GroupsTree.build(d, emptyList(), "", null, emptySet(), title, now, tab = GroupsTree.Tab.UNREAD)).size)
        assertEquals("filtro «Sin leer» de Grupos", n.groups, GroupsTree.counts(d, emptyList(), now)[GroupsTree.Tab.UNREAD])
        assertEquals("filas de DMs", n.dms, GroupsTree.dms(d, "", title, now, unreadOnly = true).size)
        assertEquals("filtro «Sin leer» de DMs", n.dms, GroupsTree.dmsUnreadCount(d, now))
    }

    @Test fun `cuenta chats y no mensajes`() {
        assertCount(2, 1, data(c("a", 40), c("b", 3), c("leido"), c("d", 12, ws = null)))
    }

    @Test fun `un hilo cuenta por su grupo, a cualquier profundidad, y una sola vez`() {
        assertCount(1, 0, data(c("g"), c("hilo", 5, parent = "g", derive = "same"), c("interna", 2, parent = "g", derive = "internal")))
        assertCount(1, 0, data(c("g", 7), c("hilo", 5, parent = "g", derive = "same")))
        // Una interna sacada de un hilo: su grupo es el de arriba del todo.
        val deep = data(c("g"), c("hilo", parent = "g", derive = "same"), c("nieta", 4, parent = "hilo", derive = "internal"), c("bisnieta", 1, parent = "nieta", derive = "directive"))
        assertCount(1, 0, deep)
        assertEquals(5, ReadTree.of(deep, deep.conversations[0], now).threads)
        assertEquals(listOf("nieta", "bisnieta"), ReadTree.of(deep, deep.conversations[0], now).pendingChildren.map { it.c.id })
        // En un directo, igual.
        assertCount(0, 1, data(c("d", ws = null), c("hd", 3, ws = null, kind = "multi", parent = "d", derive = "same")))
    }

    @Test fun `un sidechat cuenta aparte y en DMs`() {
        assertCount(1, 1, data(c("g", 2), c("side", 3, ws = null, kind = "multi", parent = "g", derive = "side")))
        assertCount(0, 1, data(c("g"), c("side", 3, ws = null, kind = "multi", parent = "g", derive = "side")))
    }

    @Test fun `lo silenciado cuenta solo si me mencionan`() {
        assertCount(0, 0, data(c("g", 9, mute = true), c("d", 4, ws = null, mute = true)))
        assertCount(1, 0, data(c("g", 9, mute = true, mentions = 1), c("d", 4, ws = null, mute = true)))
        // Un hilo sin silenciar avisa aunque su grupo esté silenciado; uno silenciado, no.
        assertCount(1, 0, data(c("g", 9, mute = true), c("hilo", 1, parent = "g", derive = "same")))
        assertCount(0, 0, data(c("g"), c("hilo", 1, parent = "g", derive = "same", mute = true)))
        // «Silenciar hasta» ya vencido es como no tenerlo.
        assertCount(1, 0, data(c("g", 1).copy(mutedUntil = "2020-01-01T00:00:00Z")))
    }

    @Test fun `lo archivado no cuenta ni sale en la lista`() {
        val d = data(c("g", 9, archived = true, mentions = 2, pinned = true), c("otro", 1), c("d", 4, ws = null, archived = true), c("d2", ws = null))
        assertCount(1, 0, d)
        assertEquals(0, InboxCount.mentions(d))
        assertEquals(listOf("otro"), GroupsTree.groupRows(d).map { it.id }); assertEquals(listOf("d2"), GroupsTree.dmRows(d).map { it.id })
        assertTrue(GroupsTree.build(d, emptyList(), "", null, emptySet(), title, now).filterIsInstance<GroupsTree.Group>().none { it.c.id == "g" })
        assertEquals(1, GroupsTree.counts(d, emptyList(), now)[GroupsTree.Tab.ALL])
        // Se siguen pudiendo ver, cada uno en su pestaña.
        assertEquals(listOf("g"), GroupsTree.archived(d, groups = true).map { it.id }); assertEquals(listOf("d"), GroupsTree.archived(d, groups = false).map { it.id })
        // El hilo que no archivé de un grupo archivado tiene su propia fila: nada sin leer queda escondido.
        val thread = data(c("g", 9, archived = true), c("hilo", 2, parent = "g", derive = "same"))
        assertCount(1, 0, thread); assertEquals(listOf("hilo"), GroupsTree.groupRows(thread).map { it.id })
    }

    @Test fun `un hilo cuyo grupo no veo o es de otro espacio tiene su propia fila`() {
        assertCount(1, 0, data(c("huerfano", 2, parent = "no-lo-veo", derive = "same")))
        val d = data(c("g", 1), c("hilo", 2, ws = "w2", parent = "g", derive = "same"))
        assertCount(2, 0, d)
        assertEquals(0, ReadTree.of(d, d.conversations[0], now).threads)
        assertEquals(listOf("g", "hilo"), GroupsTree.groupRows(d).map { it.id })
    }

    @Test fun `suman los chats de WhatsApp puestos en la bandeja`() {
        assertCount(2, 1, data(c("g", 5), whatsapp = listOf(wa("1", "groups", 8), wa("2", "dms", 1), wa("3", "dms", 0), wa("4", "dms", 6, hidden = true), wa("5", null, 9))))
    }

    @Test fun `bootstrap de un servidor anterior o vacio`() {
        assertCount(0, 0, data())
        val old = TcJson.decodeFromString(ConversationDTO.serializer(), """{"id":"c","kind":"group","workspaceId":"w1","unread":3}""")
        assertTrue(!old.archived)
        assertCount(1, 0, data(old))
        assertTrue(TcJson.decodeFromString(ConversationDTO.serializer(), """{"id":"c","archived":true}""").archived)
    }

    @Test fun `marcar como leida la fila alcanza lo que cuelga de un hilo`() {
        val d = data(c("g", 1), c("hilo", 2, parent = "g", derive = "same"), c("nieta", 4, parent = "hilo", derive = "internal"), c("n2", 3, parent = "leido", derive = "internal"), c("leido", parent = "g", derive = "same"))
        // El servidor solo acepta el chat de la ruta y sus derivadas directas: lo demás va por el hilo del que cuelga.
        assertEquals(listOf(
            "g" to listOf(ReadTreeItem("g", 1), ReadTreeItem("hilo", 2)),
            "hilo" to listOf(ReadTreeItem("nieta", 4)),
            "leido" to listOf(ReadTreeItem("n2", 3)),
        ), ReadTree.batches(d, d.conversations[0], now))
    }
}
