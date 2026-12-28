package com.tiecoms.app.core

import org.junit.Assert.assertEquals
import org.junit.Test

/** Títulos de notificación «Empresa - Grupo» con la regla de empresa del árbol de Grupos. */
class NotificationTitleTest {
    private val mine = OrganizationDTO(id = "mine", name = "Xertify", myRole = "owner")
    private val acme = OrganizationDTO(id = "acme", name = "Uniandes")
    private val host = OrganizationDTO(id = "host", name = "Nestlé")
    private val d = BootstrapDTO(
        me = UserDTO(id = "u1", primaryOrgId = "mine"),
        organizations = listOf(mine, acme, host),
        people = listOf(PersonDTO(id = "u2", name = "Laura Gómez", orgId = "acme")),
        workspaces = listOf(
            WorkspaceDTO(id = "w-home", name = "Xertify", owningOrgId = "mine", organizationIds = listOf("mine"), myRole = "owner", isOrgHome = true),
            WorkspaceDTO(id = "w-rel", name = "Proyecto", owningOrgId = "mine", organizationIds = listOf("mine", "acme"), myRole = "admin"),
            WorkspaceDTO(id = "w-pend", name = "Piloto", owningOrgId = "mine", organizationIds = listOf("mine"), myRole = "owner", counterpartName = "Bimbo"),
            WorkspaceDTO(id = "w-guest", name = "Obra", owningOrgId = "host", organizationIds = listOf("host", "acme"), myRole = "guest"),
        ),
    )
    private fun t(c: ConversationDTO) = Names.notificationTitle(c, d, "Interno", "Conversación")

    @Test fun `grupos con su empresa`() {
        assertEquals("Xertify - General", t(ConversationDTO(id = "a", workspaceId = "w-home", kind = "group", name = "General")))
        assertEquals("Uniandes - Pagos", t(ConversationDTO(id = "b", workspaceId = "w-rel", kind = "group", name = "Pagos")))
        assertEquals("Bimbo - Piloto", t(ConversationDTO(id = "c", workspaceId = "w-pend", kind = "group", name = "Piloto")))
        // Tercero: la anfitriona, aunque haya otra empresa en el espacio.
        assertEquals("Nestlé - Obra 12", t(ConversationDTO(id = "e", workspaceId = "w-guest", kind = "group", name = "Obra 12")))
        assertEquals("Xertify - Interno", t(ConversationDTO(id = "f", workspaceId = "w-home", kind = "internal")))
    }

    @Test fun `con varias empresas manda quien esta adentro`() {
        val andes = OrganizationDTO(id = "andes", name = "Universidad de los Andes")
        val rosario = OrganizationDTO(id = "ros", name = "Universidad del Rosario")
        val kiggu = OrganizationDTO(id = "kig", name = "Kiggu S.A.S.")
        val laura = OrganizationDTO(id = "p-lau", name = "Laura Gómez", personId = "lau")
        val rel = WorkspaceDTO(id = "w", name = "Andes", owningOrgId = "mine", organizationIds = listOf("mine", "andes"), myRole = "admin")
        val club = WorkspaceDTO(id = "club", name = "Red de Registro", owningOrgId = "mine", organizationIds = listOf("mine", "andes", "ros"), myRole = "admin", community = CommunityInfoDTO())
        val many = d.copy(organizations = listOf(mine, andes, rosario, kiggu, laura), workspaces = listOf(rel, club),
            people = listOf("a1" to "andes", "a2" to "andes", "r1" to "ros", "k1" to "kig", "lau" to "p-lau", "u1" to "mine").map { (id, org) -> PersonDTO(id = id, name = id, orgId = org) })
        fun title(name: String, vararg who: String, ws: String = "w", kind: String = "group") = Names.notificationTitle(ConversationDTO(id = name, workspaceId = ws, kind = kind, name = name, memberIds = listOf("u1") + who), many, "Interno", "Conversación")
        assertEquals("Los Andes + Rosario - Comité de credenciales", title("Comité de credenciales", "r1", "a1", "a2"))
        assertEquals("Los Andes + 2 - Mesa", title("Mesa", "r1", "k1", "a1"))
        // Una sola va completa; si no hay nadie de fuera, la de la relación, como siempre.
        assertEquals("Universidad de los Andes - Soporte", title("Soporte", "a1"))
        assertEquals("Universidad de los Andes - Nuevo", title("Nuevo"))
        // Su canal interno habla de ella, aunque nadie de allá esté adentro.
        assertEquals("Universidad de los Andes - Interno", title("Interno", kind = "internal"))
        // Quien está a su nombre no es una empresa, y una comunidad se nombra con ella.
        assertEquals("Universidad de los Andes - Tesis", title("Tesis", "a1", "lau"))
        assertEquals("Red de Registro - Dudas", title("Dudas", "a1", "r1", "k1", ws = "club"))
    }

    @Test fun `directos, chats y espacios desconocidos sin empresa`() {
        assertEquals("Laura Gómez", t(ConversationDTO(id = "d", kind = "direct", memberIds = listOf("u1", "u2"))))
        assertEquals("Obra", t(ConversationDTO(id = "m", kind = "multi", name = "Obra")))
        assertEquals("Suelto", t(ConversationDTO(id = "x", workspaceId = "w-otro", kind = "group", name = "Suelto")))
        assertEquals("Suelto", Names.notificationTitle(ConversationDTO(id = "x", workspaceId = "w-home", kind = "group", name = "Suelto"), null, "", ""))
    }

    @Test fun `reuniones con su grupo y sin inventar grupo en chats`() {
        fun p(c: ConversationDTO?) = Names.meetingPlace(c, d, "Interno", "Conversación")
        assertEquals("Uniandes - Pagos", p(ConversationDTO(id = "b", workspaceId = "w-rel", kind = "group", name = "Pagos")))
        assertEquals("Xertify - General", p(ConversationDTO(id = "a", workspaceId = "w-home", kind = "group", name = "General")))
        assertEquals(null, p(ConversationDTO(id = "d", kind = "direct", memberIds = listOf("u1", "u2"))))
        assertEquals(null, p(ConversationDTO(id = "m", kind = "multi", name = "Obra")))
        assertEquals(null, p(null))
    }
}
