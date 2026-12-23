package com.tiecoms.app.ui

import com.tiecoms.app.core.*
import com.tiecoms.app.ui.InfoCard.Kind.COMPANY
import com.tiecoms.app.ui.InfoCard.Kind.PERSON
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test

/** CH125 · Las fichas que se abren encima (empresas y personas) y con qué empieza un grupo o una invitación hechos desde una empresa. */
class CompanyCardsTest {
    @get:Rule val spanish = InSpanish()

    @Test fun `ir de una persona a su empresa y de vuelta no apila copias`() {
        val andes = InfoCard(COMPANY, "andes", "soporte"); val james = InfoCard(PERSON, "james"); val ros = InfoCard(COMPANY, "ros")
        val open = InfoCard.show(InfoCard.show(emptyList(), andes), james)
        assertEquals(listOf(andes, james), open)
        assertEquals("a su empresa, que ya estaba: se vuelve", listOf(andes), InfoCard.show(open, InfoCard(COMPANY, "andes")))
        assertEquals("a otra: encima", listOf(andes, james, ros), InfoCard.show(open, ros))
        assertEquals("una persona y una empresa con el mismo id no son la misma", 2, InfoCard.show(listOf(InfoCard(COMPANY, "a")), InfoCard(PERSON, "a")).size)
    }

    @Test fun `lo abierto se guarda y se recupera`() {
        for (c in listOf(InfoCard(COMPANY, "andes", "soporte"), InfoCard(PERSON, "james"), InfoCard(COMPANY, "raro|con|barras", "c"))) assertEquals(c, InfoCard.read(c.save()))
        assertNull(InfoCard.read("OTRA||x")); assertNull(InfoCard.read("COMPANY")); assertNull(InfoCard.read(""))
    }

    // El de la web y el iPhone: «Comité» reúne a Xertify, Los Andes, Rosario y a Kiggu, con la que no hay relación.
    private val d = CompanyWorld.world(CompanyWorld.chat("Comité", "rel", "danny james camila moni"), CompanyWorld.chat("Marketing", "casa", "danny ana"))
    private val home = CompanyWorld.build(d)

    @Test fun `un grupo nuevo empieza con la empresa correcta`() {
        fun of(id: String) = NewGroupPreset.of((home.box(id) ?: home.company(d, id))!!)
        assertEquals(NewGroupPreset(company = true, relationId = "andes"), of("andes")); assertEquals(NewGroupPreset(company = true, relationId = "ros"), of("ros"))
        assertEquals("con Kiggu el primer grupo abre la relación", NewGroupPreset(company = true, newCompany = true, companyName = "Kiggu"), of("kig"))
        assertEquals("en la mía, un grupo de mi equipo", NewGroupPreset(orgId = "x"), of("x"))
        assertNull("entre varias no se crea", of(GroupsHome.SHARED))
    }

    @Test fun `se invita a la relacion, y a mi equipo si es la mia`() {
        assertEquals("andes", (InviteTarget.of(home.box("andes")!!) as InviteTarget.Space).ws.organizationIds.last())
        assertEquals("x", (InviteTarget.of(home.box("x")!!) as InviteTarget.Org).org.id)
        assertNull("de visita en su espacio no invito a nadie", InviteTarget.of(home.box("andes")!!.copy(guest = true)))
        assertNull("con quien no hay relación, primero un grupo", InviteTarget.of(home.company(d, "kig")!!)); assertNull(InviteTarget.of(home.box(GroupsHome.SHARED)!!))
    }
}
