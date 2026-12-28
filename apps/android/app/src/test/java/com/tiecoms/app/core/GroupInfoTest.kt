package com.tiecoms.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** CH125 · Info del grupo: quién cambia nombre y foto, orden de los participantes y su buscador. */
class GroupInfoTest {
    private val me = UserDTO(id = "ana", name = "Ana Pardo", primaryOrgId = "a")
    private val people = listOf(
        PersonDTO(id = "ana", name = "Ana Pardo", orgId = "a"),
        PersonDTO(id = "beto", name = "Beto Ruiz", orgId = "a", title = "Compras"),
        PersonDTO(id = "caro", name = "Ángela Caro", orgId = "b", area = "Finanzas"),
        PersonDTO(id = "dina", name = "Dina Lara", orgId = "b"),
        PersonDTO(id = "gus", name = "Gustavo", orgId = null, guest = true),
        PersonDTO(id = "bot", name = "Avisos", orgId = "a", kind = "agent"),
    )
    private fun data(c: ConversationDTO) = BootstrapDTO(me = me, people = people, conversations = listOf(c),
        organizations = listOf(OrganizationDTO(id = "a", name = "Acme"), OrganizationDTO(id = "b", name = "Bruma")))
    private fun conv(kind: String = "group", canPost: Boolean = true, canManage: Boolean = false) = ConversationDTO(
        id = "c", kind = kind, name = "Obra", workspaceId = if (kind == "multi") null else "w", memberIds = listOf("bot", "gus", "dina", "caro", "beto", "ana"),
        adminIds = listOf("dina"), canPost = canPost, canManage = canManage, memberTags = mapOf("beto" to "Residente"))

    @Test fun `la foto y el nombre de un grupo los cambia quien lo administra y puede escribir`() {
        assertTrue(GroupInfo.canEditFace(conv(canManage = true)))
        assertFalse(GroupInfo.canEditFace(conv(canManage = false)))
        // Administro pero ya no puedo escribir (grupo de solo lectura): el servidor lo rechazaría.
        assertFalse(GroupInfo.canEditFace(conv(canPost = false, canManage = true)))
        assertTrue(GroupInfo.canEditFace(conv(kind = "internal", canManage = true)))
    }
    @Test fun `en un chat grupal basta con poder escribir y un directo no tiene foto propia`() {
        assertTrue(GroupInfo.canEditFace(conv(kind = "multi")))
        assertFalse(GroupInfo.canEditFace(conv(kind = "multi", canPost = false)))
        assertFalse(GroupInfo.canEditFace(conv(kind = "direct", canManage = true)))
    }
    @Test fun `primero yo, luego quien administra, el resto por nombre, terceros y bots`() {
        val c = conv()
        assertEquals(listOf("ana", "dina", "caro", "beto", "gus", "bot"), GroupInfo.people(data(c), c).map { it.id })
    }
    @Test fun `se busca por nombre sin tildes, por rol, cargo, area o empresa`() {
        val c = conv(); val d = data(c); val all = GroupInfo.people(d, c)
        fun find(q: String) = GroupInfo.find(d, c, all, q).map { it.id }
        assertEquals(all.map { it.id }, find("  "))
        assertEquals(listOf("caro"), find("angela"))
        assertEquals(listOf("beto"), find("resid"))
        assertEquals(listOf("beto"), find("compras"))
        assertEquals(listOf("caro"), find("FINANZAS"))
        assertEquals(listOf("dina", "caro"), find("bruma"))
        assertEquals(emptyList<String>(), find("zzz"))
    }
}
