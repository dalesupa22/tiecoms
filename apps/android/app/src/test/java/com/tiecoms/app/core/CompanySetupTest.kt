package com.tiecoms.app.core

import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** CH102 (docs/VIRALIDAD-EMPRESAS.md): mismas pruebas que `apps/web/src/company-setup.test.ts`, más los avisos con tarjeta. */
class CompanySetupTest {
    // Xertify (host) invitó a Danna, de Acme, al grupo «Piloto». Danna quedó como admin del espacio.
    private fun base() = BootstrapDTO(
        me = UserDTO(id = "danna", primaryOrgId = "acme"),
        organizations = listOf(OrganizationDTO(id = "acme", name = "Acme", myRole = "owner"), OrganizationDTO(id = "xer", name = "Xertify")),
        people = listOf(PersonDTO(id = "danna", orgId = "acme"), PersonDTO(id = "cesar", orgId = "xer"), PersonDTO(id = "ana", orgId = "acme")),
        workspaces = listOf(WorkspaceDTO(id = "rel", name = "Acme", owningOrgId = "xer", organizationIds = listOf("xer", "acme"),
            memberIds = listOf("cesar", "danna"), myRole = "admin", createdAt = "2026-12-01T00:00:00Z")),
        conversations = listOf(ConversationDTO(id = "piloto", workspaceId = "rel", kind = "group", memberIds = listOf("cesar", "danna"), createdBy = "cesar")),
    )

    @Test fun `guia a la empresa invitada con tres pasos pendientes y el grupo por donde llego`() {
        val all = CompanySetup.setups(base())
        assertEquals(1, all.size)
        val s = all[0]
        assertEquals("rel", s.workspaceId); assertEquals("acme", s.orgId); assertEquals("Acme", s.orgName)
        assertEquals("Xertify", s.hostName); assertEquals("piloto", s.conversationId); assertTrue(s.canRename); assertEquals(0, s.doneCount)
        assertEquals(listOf("team", "group", "company"), s.steps.map { it.step.key })
        assertEquals(CompanySetup.Step.TEAM, s.next)
    }

    @Test fun `nunca sale para la empresa que abrio la relacion, en casas ni para terceros`() {
        val host = base().copy(me = UserDTO(id = "cesar", primaryOrgId = "xer"),
            organizations = listOf(OrganizationDTO(id = "xer", name = "Xertify", myRole = "owner"), OrganizationDTO(id = "acme", name = "Acme")))
        assertEquals(emptyList<CompanySetup.Setup>(), CompanySetup.setups(host))
        val g = base().let { d -> d.copy(workspaces = d.workspaces.map { it.copy(myRole = "guest") }) }
        assertEquals(emptyList<CompanySetup.Setup>(), CompanySetup.setups(g))
        val h = base().let { d -> d.copy(workspaces = d.workspaces.map { it.copy(isOrgHome = true) }) }
        assertEquals(emptyList<CompanySetup.Setup>(), CompanySetup.setups(h))
    }

    @Test fun `marca cada paso con lo que ya paso y desaparece cuando estan todos`() {
        var d = base()
        d = d.copy(
            workspaces = d.workspaces.map { it.copy(memberIds = it.memberIds + "ana") }, // llegó alguien de mi equipo
            conversations = d.conversations + ConversationDTO(id = "g2", workspaceId = "rel", kind = "group", memberIds = listOf("danna"), createdBy = "danna"),
        )
        val s = CompanySetup.setups(d)[0]
        assertEquals(listOf("team", "group"), s.steps.filter { it.done }.map { it.step.key })
        assertEquals(CompanySetup.Step.COMPANY, s.next)
        d = d.copy(workspaces = d.workspaces + WorkspaceDTO(id = "rel2", name = "Beta", owningOrgId = "acme", organizationIds = listOf("acme"),
            counterpartName = "Beta", memberIds = listOf("danna"), myRole = "lead", createdAt = "2026-12-02T00:00:00Z"))
        assertEquals(emptyList<CompanySetup.Setup>(), CompanySetup.setups(d))
        assertEquals(0, CompanySetup.setups(base())[0].doneCount)
    }

    @Test fun `un grupo creado por la empresa anfitriona no cuenta como mio y renombrar pide admin de la empresa`() {
        val d = base().let { b -> b.copy(organizations = b.organizations.map { if (it.id == "acme") it.copy(myRole = "member") else it }) }
        val s = CompanySetup.setups(d)[0]
        assertFalse(s.steps.first { it.step == CompanySetup.Step.GROUP }.done)
        assertFalse(s.canRename)
    }

    @Test fun `setupFor y ocultar por espacio`() {
        assertNotNull(CompanySetup.setupFor(base(), "rel"))
        assertNull(CompanySetup.setupFor(base(), "otro"))
        assertNull(CompanySetup.setupFor(base(), null))
        val raw = CompanySetup.hide(CompanySetup.hide(null, "rel"), "rel")
        assertEquals(setOf("rel"), CompanySetup.parseHidden(raw))
        assertEquals(setOf("rel", "b"), CompanySetup.parseHidden(CompanySetup.hide(raw, "b")))
        val many = (1..60).fold<Int, String?>(null) { acc, i -> CompanySetup.hide(acc, "w$i") }
        assertEquals(50, CompanySetup.parseHidden(many).size)
        assertTrue("w60" in CompanySetup.parseHidden(many))
    }

    private fun sys(body: String) = MessageDTO(id = "m", conversationId = "piloto", seq = 3, authorId = "danna", kind = "system", body = body)

    @Test fun `avisos con tarjeta solo con los campos nuevos`() {
        val joined = CompanySetup.companyJoined(CompanySetup.payload(sys("""{"k":"member.joined","name":"Danna Ruiz","company":"Acme","companyId":"acme","host":"Xertify"}""")))
        assertEquals(CompanySetup.CompanyJoined("Danna Ruiz", "Acme", "acme", "Xertify"), joined)
        // Aviso de siempre (sin company): línea de texto, sin tarjeta.
        assertNull(CompanySetup.companyJoined(CompanySetup.payload(sys("""{"k":"member.joined","name":"Danna"}"""))))
        assertNull(CompanySetup.companyJoined(CompanySetup.payload(sys("""{"k":"member.joined","name":"Danna","company":""}"""))))
        val g = CompanySetup.groupWith(CompanySetup.payload(sys("""{"k":"group.created","name":"Piloto","with":"Beta SAS"}""")))
        assertEquals(CompanySetup.GroupWith("Piloto", "Beta SAS"), g)
        assertNull(CompanySetup.groupWith(CompanySetup.payload(sys("""{"k":"group.created","name":"Piloto"}"""))))
        assertNull(CompanySetup.payload(sys("texto plano")))
        assertNull(CompanySetup.groupWith(null as JsonObject?))
        assertTrue(CompanySetup.iAmCompany(base(), "acme"))
        assertFalse(CompanySetup.iAmCompany(base(), "xer"))
        assertEquals("Danna", CompanySetup.firstName("Danna Ruiz"))
    }
}
