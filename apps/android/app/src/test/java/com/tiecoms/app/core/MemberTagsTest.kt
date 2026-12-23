package com.tiecoms.app.core

import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

/** CH125 · El rol de cada persona en el grupo: limpieza, permisos, decodificación tolerante y el contrato con el servidor. */
class MemberTagsTest {
    private fun group(tags: Map<String, String>? = emptyMap(), kind: String = "group", canManage: Boolean = false) =
        ConversationDTO(id = "g", kind = kind, memberIds = listOf("yo", "ana"), canManage = canManage, memberTags = tags)

    @Test fun `limpieza igual a la del servidor`() {
        assertEquals("Líder de proyecto", MemberTags.clean("  Líder   de\n\tproyecto  "))
        assertNull(MemberTags.clean(null)); assertNull(MemberTags.clean("")); assertNull(MemberTags.clean(" \u00A0\n\u200B "))
        // Sin marcas invisibles ni de dirección (con ellas un rol se vería al revés).
        assertEquals("Compras", MemberTags.clean("\u202ECom\u200Bpras\uFEFF\u2066"))
        // Una tilde escrita con dos caracteres queda como una letra.
        assertEquals("Diseño", MemberTags.clean("Disen\u0303o"))
        // 40 letras, contando un emoji como una y sin partirlo por la mitad.
        assertEquals("a".repeat(40), MemberTags.clean("a".repeat(60)))
        assertEquals("a".repeat(39) + "🧱", MemberTags.clean("a".repeat(39) + "🧱🧱🧱"))
        // Si el corte cae después de un espacio, no queda el espacio colgando.
        assertEquals("b".repeat(39), MemberTags.clean("b".repeat(39) + " cola"))
    }

    @Test fun `lo que se deja escribir en el campo`() {
        assertEquals("Una sola línea ", MemberTags.typed("Una sola\nlínea "))
        assertEquals(40, MemberTags.length(MemberTags.typed("🧱".repeat(50))))
    }

    @Test fun `el mio siempre y el de otra persona solo si administro`() {
        assertTrue(MemberTags.canEdit(group(), "yo", "yo"))
        assertFalse(MemberTags.canEdit(group(), "ana", "yo"))
        assertTrue(MemberTags.canEdit(group(canManage = true), "ana", "yo"))
        // Quien ya no está en el grupo no tiene rol que poner.
        assertFalse(MemberTags.canEdit(group(canManage = true), "se-fue", "yo"))
        // Nunca en un directo, ni con un servidor que no manda roles.
        assertFalse(MemberTags.canEdit(group(kind = "direct", canManage = true), "yo", "yo"))
        assertFalse(MemberTags.canEdit(group(tags = null, canManage = true), "yo", "yo"))
        assertFalse(MemberTags.canEdit(null, "yo", "yo"))
        // En chats grupales e internos sí.
        assertTrue(MemberTags.canEdit(group(kind = "multi"), "yo", "yo")); assertTrue(MemberTags.canEdit(group(kind = "internal"), "yo", "yo"))
    }

    @Test fun `rol de una persona`() {
        val g = group(mapOf("ana" to "Compras", "yo" to " "))
        assertEquals("Compras", MemberTags.of(g, "ana")); assertNull(MemberTags.of(g, "yo")); assertNull(MemberTags.of(g, "otra")); assertNull(MemberTags.of(g, null)); assertNull(MemberTags.of(null, "ana"))
        assertNull(MemberTags.of(g.copy(kind = "direct"), "ana"))
    }

    /** Junto al nombre va su institución y su rol; si no puso ninguno y hay gente de varias empresas, su cargo. */
    @Test fun `lo que va junto al nombre en cada mensaje`() {
        val people = listOf(
            PersonDTO(id = "yo", name = "Ana", orgId = "alfa", title = "Gerente"), PersonDTO(id = "zoe", name = "Zoe", orgId = "alfa"), PersonDTO(id = "cam", name = "Camilo", orgId = "alfa", title = "  Contador "),
            PersonDTO(id = "bob", name = "Bob", orgId = "beta", title = "Ingeniería"), PersonDTO(id = "eli", name = "Élida", orgId = "beta"), PersonDTO(id = "dan", name = "Dan", guest = true, title = "Asesor"),
            PersonDTO(id = "bot", name = "Avisos", kind = "agent", orgId = "gama", title = "Bot"), PersonDTO(id = "fue", name = "Se fue", orgId = "beta", title = "Compras"))
        val d = BootstrapDTO(me = UserDTO(id = "yo"), people = people)
        fun group(vararg who: String, tags: Map<String, String>? = emptyMap(), kind: String = "group") = ConversationDTO(id = "g", kind = kind, memberIds = who.toList(), memberTags = tags)
        assertEquals("manda el que escogió aquí; un bot nunca lleva y quien ya no está tampoco",
            mapOf("bob" to "Líder de obra", "yo" to "Gerente", "cam" to "Contador", "dan" to "Asesor"),
            MemberTags.shown(d, group("yo", "zoe", "cam", "bob", "eli", "dan", "bot", tags = mapOf("bob" to "Líder de obra", "zoe" to " "))))
        // Entre colegas (aunque haya un bot de otra empresa) solo el que alguien escogió: ya se conocen.
        assertEquals(mapOf("zoe" to "Compras"), MemberTags.shown(d, group("yo", "zoe", "cam", "bot", tags = mapOf("zoe" to "Compras"))))
        assertEquals(emptyMap<String, String>(), MemberTags.shown(d, group("yo", "bob", kind = "direct"))); assertEquals(emptyMap<String, String>(), MemberTags.shown(d, null))
        assertEquals("un servidor anterior", mapOf("yo" to "Gerente", "bob" to "Ingeniería"), MemberTags.shown(d, group("yo", "bob", tags = null)))
    }

    @Test fun `ideas - cargo y area primero, sin repetir ni ofrecer la puesta`() {
        val p = PersonDTO(id = "ana", title = "Arquitecta", area = "Diseño")
        assertEquals(listOf("Arquitecta", "Diseño", "Soporte", "Finanzas"), MemberTags.ideas(p, listOf("Diseño", "Soporte", "Finanzas"), null))
        assertEquals(listOf("Diseño", "Soporte"), MemberTags.ideas(p, listOf("Diseño", "Soporte"), "Arquitecta"))
        assertEquals(listOf("Soporte"), MemberTags.ideas(p.copy(title = "x".repeat(41), area = " "), listOf("Soporte"), null))
        assertEquals(5, MemberTags.ideas(p, ('a'..'j').map { it.toString() }, null).size)
    }

    @Test fun `decodificacion tolerante`() {
        fun conv(json: String) = TcJson.decodeFromString(ConversationDTO.serializer(), json)
        assertEquals(mapOf("u1" to "Compras"), conv("""{"id":"c","memberTags":{"u1":"Compras"}}""").memberTags)
        assertEquals(emptyMap<String, String>(), conv("""{"id":"c","memberTags":{}}""").memberTags)
        assertNull("servidor anterior", conv("""{"id":"c"}""").memberTags)
        assertNull(conv("""{"id":"c","memberTags":null}""").memberTags)
        // Un valor raro no puede tumbar la lista de chats.
        assertEquals(mapOf("u1" to "Compras"), conv("""{"id":"c","memberTags":{"u1":"Compras","u2":null,"u3":7,"u4":{"x":1}}}""").memberTags)
        // Se guarda y se vuelve a leer igual (el estado local del teléfono).
        val c = conv("""{"id":"c","memberTags":{"u1":"Compras"}}""")
        assertEquals(c, conv(TcJson.encodeToString(ConversationDTO.serializer(), c)))
        assertEquals(mapOf("u1" to "Compras"), TcJson.decodeFromString(MemberTagsResult.serializer(), """{"memberTags":{"u1":"Compras"}}""").memberTags)
    }

    @Test fun `members changed con y sin roles`() {
        fun ev(extra: String) = decodeConversationEvent(TcJson.parseToJsonElement("""{"type":"members.changed","conversationId":"c","eventSeq":7,"memberIds":["a"]$extra}""")) as ConversationEvent.MembersChanged
        assertEquals(mapOf("a" to "Compras"), ev(""","memberTags":{"a":"Compras"}""").memberTags)
        assertEquals(emptyMap<String, String>(), ev(""","memberTags":{}""").memberTags)
        assertNull(ev("").memberTags); assertNull(ev(""","memberTags":null""").memberTags); assertNull(ev(""","memberTags":"x"""").memberTags)
    }

    // ---------- Contra el contrato ----------
    private var server: MockWebServer? = null
    @After fun tearDown() { server?.shutdown() }

    @Test fun `guardar, quitar y registrar el telefono`() = runBlocking {
        val seen = CopyOnWriteArrayList<Triple<String, String, String>>()
        val s = MockWebServer(); server = s
        s.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val body = request.body.readUtf8(); val path = request.path!!.substringBefore('?')
                seen += Triple(request.method!!, path, body)
                return when {
                    path == "$AUTH_BASE_PATH/login" -> MockResponse().setBody("""{"accessToken":"t","accessExpiresAt":"2099-01-01T00:00:00Z","refreshToken":"r","sessionId":"s","user":{"id":"yo","name":"Yo"}}""")
                    path == "/api/v1/bootstrap" -> MockResponse().setBody("""{"me":{"id":"yo"},"conversations":[{"id":"g","kind":"group","memberIds":["yo","ana"],"memberTags":{"ana":"Compras"}}]}""")
                    path == "/api/v1/conversations/g/members/yo/tag" -> MockResponse().setBody(if (body.contains("null")) """{"memberTags":{"ana":"Compras"}}""" else """{"memberTags":{"ana":"Compras","yo":"Residente"}}""")
                    path == "/api/v1/push/token" -> MockResponse().setBody("""{"ok":true}""")
                    path == "/api/v1/reminders" -> MockResponse().setBody("""{"reminders":[]}""")
                    path == "/api/v1/blocks" -> MockResponse().setBody("""{"userIds":[]}""")
                    path == "/api/v1/scheduled" -> MockResponse().setBody("""{"scheduled":[]}""")
                    path == "/api/v1/issues" -> MockResponse().setBody("""{"issues":[]}""")
                    else -> MockResponse().setResponseCode(404).setBody("""{"error":{"code":"not_found","message":"no"}}""")
                }
            }
        }
        s.start()
        val c = TieComsClient(s.url("/").toString().trimEnd('/'), "Pixel", MemoryStorage(), MemorySecretStore(), OkHttpClient())
        try {
            c.login("yo@example.com", "x")
            assertEquals(mapOf("ana" to "Compras"), c.meta("g")!!.memberTags)
            c.setMemberTag("g", "yo", "  Residente\n")
            assertEquals("Residente", MemberTags.of(c.meta("g"), "yo"))
            c.setMemberTag("g", "yo", null)
            assertNull(MemberTags.of(c.meta("g"), "yo")); assertEquals("Compras", MemberTags.of(c.meta("g"), "ana"))
            val sent = seen.filter { it.second.endsWith("/tag") }
            assertEquals(listOf("PUT", "PUT"), sent.map { it.first })
            assertEquals(listOf("""{"tag":"Residente"}""", """{"tag":null}"""), sent.map { it.third })

            // El teléfono pide el globo en chats: sin eso el servidor seguiría mandando mensajes.
            c.registerPushToken("fcm-1", "es")
            val push = seen.first { it.second == "/api/v1/push/token" }
            assertEquals("PUT", push.first)
            assertEquals(TcJson.parseToJsonElement("""{"provider":"fcm","token":"fcm-1","environment":"production","badge":"chats","lang":"es"}"""), TcJson.parseToJsonElement(push.third))
        } finally { c.close() }
    }
}
