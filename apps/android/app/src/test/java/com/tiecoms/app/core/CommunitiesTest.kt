package com.tiecoms.app.core

import com.tiecoms.app.core.CompanyWorld.build
import com.tiecoms.app.core.CompanyWorld.chat
import com.tiecoms.app.core.CompanyWorld.spaces
import com.tiecoms.app.core.CompanyWorld.world
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** CH125: la página de una comunidad y lo que de ella se ve en Grupos (GroupsHomeTests del iPhone, «Comunidades», y Community.tsx de la web). */
class CommunitiesTest {
    @get:Rule val spanish = InSpanish()

    /** Una página como la manda el servidor; de cada grupo, solo lo que cambia. */
    private fun page(vararg groups: String, more: String = ""): CommunityDTO = TcJson.decodeFromString(CommunityDTO.serializer(),
        """{"id":"red","name":"Red","description":"Para todos","icon":"🎓","color":"#0A7C87","canManage":false,"adminIds":["ana"],"memberIds":["danny","james","camila","vale"],"groups":[${
            groups.mapIndexed { i, g -> """{"conversationId":"g$i","name":"g$i","description":"","access":"open","memberCount":3,"joined":false,"lastMessageAt":null,"avatarUrl":null""" + (if (g.isEmpty()) "" else ",$g") + "}" }.joinToString(",")}]$more}""")
    private fun ids(g: List<CommunityGroupDTO>) = g.map { it.conversationId }

    /** Los grupos anónimos, los tableros y la tienda no tienen pantalla aquí: ni una línea ni un número. */
    @Test fun `lo que trae una comunidad ademas de sus chats`() {
        val info = TcJson.decodeFromString(CommunityInfoDTO.serializer(), """{"color":null,"announcementsId":null,"requests":2,"more":3,"anon":{"unread":7,"rooms":[{"id":"r1","name":"Confesiones"}]},"boards":[{"id":"b1"}],"store":{"items":5,"due":1}}""")
        val b = build(world(spaces = spaces(info))).communities[0]
        assertEquals(listOf(2, 3, 0, 0), listOf(b.requests, b.more, b.count, b.news.chats))
        val old = build(world()).communities[0]; assertEquals("un servidor anterior no los manda", listOf(0, 0), listOf(old.requests, old.more))
    }

    @Test fun `un grupo privado se reconoce`() = assertEquals("«closed» es como lo llamaba el servidor anterior", listOf(true, true, true, false, false, false, false),
        listOf("private", "hidden", "closed", "open", "everyone", "announcements", null).map { chat("g", "red", "danny", access = it).isPrivateHere })

    @Test fun `la pagina pone cada grupo en su lugar`() {
        val c = page(""""access":"announcements","joined":true""", """"joined":true""", """"access":"private","joined":true""", """"access":"open"""", """"access":"everyone"""",
            """"access":"private","requested":true""", """"access":"hidden"""", """"access":"algo nuevo"""")
        assertEquals("lo que no se conoce no se abre sin permiso", listOf(listOf("g0"), listOf("g1", "g2"), listOf("g3", "g4"), listOf("g5", "g6", "g7")), listOf(ids(c.news), ids(c.yours), ids(c.open), ids(c.closed)))
        assertEquals("🎓" to "#0A7C87", c.info.icon to c.info.color)
    }

    @Test fun `a uno publico del que me sacaron hay que pedirle`() {
        val c = page(""""access":"open"""", """"access":"open","mustAsk":true""", """"access":"everyone","mustAsk":false""", """"access":"private"""", """"access":"open","mustAsk":true,"requested":true""")
        assertEquals("un servidor anterior no lo manda", listOf(false, true, false, false, true), c.groups.map { it.mustAsk })
        assertEquals("sin permiso solo se entra a uno público del que no me sacaron", listOf(false, true, false, true, true), c.groups.map { it.asksToEnter })
        assertEquals("sigue entre los públicos, como en la web", listOf("g0", "g1", "g2", "g4"), ids(c.open)); assertEquals(listOf("g3"), ids(c.closed))
        assertTrue("ya pedida se puede retirar", c.groups[4].requested)
    }

    @Test fun `cada grupo dice quien esta o quien decide`() {
        val d = world()
        val c = page(""""access":"announcements"""", """"memberCount":1,"description":"Dudas"""", """"access":"private","hosts":["ana","vale"]""", """"access":"private","hosts":["ana"],"joined":true""", """"access":"private","hosts":["nadie"]""")
        assertEquals(listOf("Lo leen todas las personas. Escribe quien administra.", "Dudas · 1 persona", "administra ana y vale", "3 personas", "3 personas"), c.groups.map { it.about(d) })
        val news = page(""""access":"announcements","name":"Avisos"""", """"access":"announcements","name":"Noticias"""", """"name":"Avisos"""")
        inEnglish {
            assertEquals("solo se traduce el nombre que puso el servidor", listOf("Announcements", "Noticias", "Avisos"), news.groups.map { it.title(null) })
            assertEquals("run by ana and vale", c.groups[2].about(d))
        }
        assertEquals("el que tiene mi copia manda: pudo cambiar después", "Compras 2027", c.groups[1].title(chat("Compras 2027", "red", "danny")))
    }

    @Test fun `quien lleva mas tiempo esperando va primero`() {
        val c = page(""""requests":[{"userId":"vale","at":"2026-12-21T10:00:00Z"}]""", """"requests":[{"userId":"james","at":"2026-12-20T10:00:00Z"},{"at":"sin persona"}]""")
        assertEquals(listOf("g1|james", "g0|vale"), c.waiting.map { it.id })
    }

    @Test fun `cuando me aceptan se nota`() {
        val before = page(""""access":"private","requested":true""", """"access":"private","requested":true""", """"joined":true"""); val after = page(""""access":"private","joined":true""", """"access":"private","requested":true""", """"joined":true""")
        assertEquals(listOf("g0"), ids(after.accepted(before)))
        assertTrue("al abrir la página no se avisa de lo que ya era mío", after.accepted(null).isEmpty())
    }

    @Test fun `mi empresa va primero y quien esta a su nombre no suma una`() {
        val d = world().let { d -> d.copy(organizations = d.organizations + CompanyWorld.org("solo", "Laura Pineda").copy(personId = "laura"), people = d.people + CompanyWorld.person("laura", "solo")) }
        assertEquals(listOf("x", "andes", "ros"), CommunityDTO.companies(d, listOf("camila", "james", "vale", "danny", "nadie", "laura")).map { it.id })
        assertEquals(listOf(1, 2, 1), CommunityDTO.companies(d, listOf("camila", "james", "vale", "danny")).map { it.people })
    }

    /** Su vitrina llega con su página; con un servidor anterior no llega y la página sigue igual. */
    @Test fun `una comunidad puede traer su vitrina`() {
        val with = page(more = ""","show":{"cover":{"id":"f","url":"/api/v1/avatars/f"},"website":"red.org","links":["x.com/red"],"offers":[{"icon":"✨","name":"Encuentro anual","desc":""}],"gallery":[]}""")
        assertEquals(listOf("Encuentro anual"), with.show?.offers?.map { it.name }); assertEquals(listOf(SocialNet.X), with.show?.nets?.map { it.net }); assertEquals("red.org", with.show?.site?.label)
        assertEquals(listOf("ana"), with.adminIds)
        val old = TcJson.decodeFromString(CommunityDTO.serializer(), """{"id":"red","name":"Red","groups":[]}"""); assertNull(old.show); assertTrue(old.adminIds.isEmpty())
    }

    /** Todo es opcional: una página a la que le falta casi todo se puede pintar, y un grupo mal escrito no daña los demás. */
    @Test fun `una pagina a medias no se cae`() {
        val c = TcJson.decodeFromString(CommunityDTO.serializer(), """{"id":"red","name":"Red","icon":"","photoUrl":null,"groups":[{"name":"sin id"},{"conversationId":"g","name":"G","hosts":["ana"],"memberCount":"muchos"},{"conversationId":"h","name":"H"}]}""")
        assertEquals("un cuadro sin ícono, no uno en blanco", null, c.info.icon); assertTrue("h" in ids(c.groups)); assertTrue("" !in ids(c.groups))
        assertEquals("lo desconocido pide permiso", listOf("h"), ids(c.closed).filter { it == "h" })
    }
}
