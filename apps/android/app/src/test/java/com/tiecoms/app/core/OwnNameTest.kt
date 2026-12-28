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

/** CH125 (docs/REGISTRO.md): quien entró con su correo personal está a su nombre. No es una empresa en ningún lado (OwnNameTests del iPhone y groups-home.test.ts). */
class OwnNameTest {
    @get:Rule val spanish = InSpanish()

    /** Laura entró con su correo personal: «solo» es suyo, y en Xertify es invitada. */
    private fun laura(vararg chats: ConversationDTO, me: String = "laura"): BootstrapDTO {
        val mine = me == "laura"
        return BootstrapDTO(me = UserDTO(id = me, name = if (mine) "Laura Pineda" else "Danny", primaryOrgId = if (mine) "solo" else "x"),
            organizations = listOf(org("solo", "Laura Pineda", mine = mine).copy(personId = "laura"), org("x", "Xertify", mine = !mine)),
            people = listOf(person("laura", null, name = "Laura Pineda").copy(guest = mine), person("danny", "x", name = "Danny")),
            workspaces = listOf(space("ajena", "x", role = if (mine) "guest" else "member", people = listOf("laura", "danny")), space("suyo", *(if (mine) arrayOf("solo") else arrayOf("solo", "x")), home = mine, people = listOf("laura", "danny"))),
            conversations = chats.toList())
    }
    private fun group(id: String, space: String, people: String = "laura danny") = chat(id, space, people)
    private fun boxes(d: BootstrapDTO) = CompanyWorld.build(d).let { h -> (h.own + h.companies).map { "${it.name} [${CompanyWorld.ids(it.rows)}] ${it.tag ?: "-"}" } }

    /** Sin grupos propios no hay tarjeta mía; con ellos, «Mis grupos». */
    @Test fun `quien entra a su nombre no tiene empresa`() {
        val d = laura(group("Soporte", "ajena")); val own = laura(group("Soporte", "ajena"), group("Bocetos", "suyo", "laura"))
        assertEquals(listOf("Xertify [Soporte] Invitado"), boxes(d)); assertEquals(listOf("Mis grupos [Bocetos] -", "Xertify [Soporte] Invitado"), boxes(own))
        val h = CompanyWorld.build(own); val box = h.own.first()
        assertNull("no hay perfil que abrir: su nombre pliega", box.viewLabel); assertNull(h.company(own, "solo")); assertFalse("no hay equipo", box.canInvite); assertTrue(box.canCreate)
        assertEquals("Mis grupos, 1 grupo", box.spoken(listOf("1 grupo"))); assertEquals("1 grupo", box.summary(own))
        assertEquals("con «Sin leer» o sin él, lo suyo va primero", listOf("solo", "x"), h.cards().map { it.id })
    }

    @Test fun `tampoco es una empresa en lo demas`() {
        val d = laura(group("Soporte", "ajena"), group("Bocetos", "suyo", "laura"))
        assertNull(Names.org(d, "solo")); assertEquals("solo", d.organization("solo")?.id); assertNull(QuickSearch.mePerson(d).orgId); assertNull(QuickSearch.mePerson(d.copy(people = emptyList())).orgId)
        assertEquals(emptyList<String>(), QuickSearch.companies(d, "laura").map { it.name }); assertEquals(listOf("Xertify"), QuickSearch.companies(d, "xert").map { it.name })
        fun notice(c: ConversationDTO) = Names.notificationTitle(c, d, "Interno", "Chat")
        assertEquals("ni en los avisos", "Bocetos", notice(d.conversations.last())); assertEquals("Xertify - Soporte", notice(d.conversations.first()))
        assertTrue("bajo el nombre del chat no va el mío", Companies.headerPieces(d, d.conversations.last(), "Bocetos").isEmpty())
    }

    /** Visto por quien trabaja con ella: una persona, no una empresa con perfil. */
    @Test fun `los demas ven a una persona`() {
        val d = laura(group("Soporte", "ajena"), group("Bocetos", "suyo"), me = "danny"); val h = CompanyWorld.build(d)
        val who = CompanyWorld.rows(d).first { it.id == "Bocetos" }.who.others.first()
        assertEquals(listOf("laura", "Laura Pineda", 1), listOf(who.personId, who.name, who.people))
        assertNull("tocarla abre su ficha, no un perfil de empresa", h.company(d, "solo")); assertFalse("a ella no se le invita un equipo", h.box("solo")!!.canInvite)
        assertEquals("«A su nombre, sin empresa»", listOf(Names.ALONE), Names.peopleByOrg(d, "").map { it.key }); assertEquals(emptyList<String>(), QuickSearch.companies(d, "laura").map { it.name })
        assertEquals("se encuentra en Personas", listOf("laura"), QuickSearch.people(d, "laura").map { it.id })
        assertEquals("su nombre va completo: no es «U. de…»", "Laura Pineda", h.box("solo")!!.name)
    }

    /** Lo que alguien sin empresa escribió de sí mismo no es su empresa: su ficha dice «Dice ser de…». */
    @Test fun `la empresa que dice tener no es la suya`() {
        val d = laura(group("Soporte", "ajena")); val (laura, danny) = d.people
        assertEquals("Estudio Pineda", Names.saysFrom(d, laura.copy(company = " Estudio Pineda "))); assertNull(Names.saysFrom(d, laura)); assertNull(Names.saysFrom(d, laura.copy(company = " ")))
        assertEquals("su espacio propio tampoco lo es", "Estudio Pineda", Names.saysFrom(d, laura.copy(orgId = "solo", company = "Estudio Pineda")))
        assertNull("quien sí tiene una, la muestra", Names.saysFrom(d, danny.copy(company = "Otra")))
    }

    /** Ni «Configura tu empresa» ni invitar a su equipo. */
    @Test fun `nada pide una empresa que no hay`() {
        val d = laura(group("Taller", "rel")).copy(workspaces = listOf(space("rel", "x", "solo", people = listOf("laura", "danny")))); val chat = d.conversations.first()
        assertEquals(0, CompanySetup.setups(d).size); assertFalse(InviteRules.kinds(d, chat).any { it is InviteRules.Kind.Mine })
        // La misma persona con una empresa sí los tiene.
        val firm = d.copy(organizations = listOf(org("solo", "Pineda SAS", mine = true), org("x", "Xertify")))
        assertEquals(1, CompanySetup.setups(firm).size); assertTrue(InviteRules.kinds(firm, chat).any { it is InviteRules.Kind.Mine })
    }

    /** Un servidor anterior no manda `personId`: esa organización se sigue viendo como antes. */
    @Test fun `un servidor anterior no manda de quien es`() {
        val old = laura(group("Bocetos", "suyo", "laura")).let { d -> d.copy(organizations = d.organizations.map { it.copy(personId = null) }) }
        assertEquals("Laura Pineda", Names.org(old, "solo")?.name); assertEquals("Tu empresa", CompanyWorld.build(old).own.first().tag)
    }
}
