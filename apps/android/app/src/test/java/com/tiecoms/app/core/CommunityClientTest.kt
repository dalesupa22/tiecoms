package com.tiecoms.app.core

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.Cache
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.TimeUnit

/**
 * CH125: perfiles de empresa, comunidades, directorio y alias contra un servidor falso de este mismo proceso, con sus avisos en vivo
 * (los casos del cliente en ShowcaseTests, GroupsHomeTests y CompanyProfileTests del iPhone).
 */
class CommunityClientTest {
    @get:Rule val folder = TemporaryFolder()
    private val server = MockWebServer()
    private val scope = CoroutineScope(Dispatchers.Default)
    private val cache = MemorySnapshotCache()
    private var client: TieComsClient? = null
    @Volatile private var ws: WebSocket? = null
    /** Lo que el cliente dijo por el socket. */
    private val emitted = CopyOnWriteArrayList<String>()
    private val asked = CopyOnWriteArrayList<Triple<RecordedRequest, String, String>>()
    /** «GET /ruta» → código y cuerpo. Lo que no está responde 404, como un servidor anterior. */
    private val routes = ConcurrentHashMap<String, Pair<Int, String>>()
    /** Cuánto se demora la siguiente respuesta de una ruta. */
    private val slow = ConcurrentHashMap<String, Long>()

    @After fun close() { scope.cancel(); client?.close(); server.shutdown() }

    private val red = """{"id":"red","name":"Red de Registro","description":"Para todos","icon":"🎓","color":"#0A7C87","requests":1,"more":2,"canManage":false,"adminIds":["ana"],"memberIds":["danny","ana","james"],
        "groups":[{"conversationId":"Dudas","name":"Dudas","access":"open","joined":true,"memberCount":3},{"conversationId":"Junta","name":"Junta","access":"private","memberCount":2}]}"""
    private fun boot(extra: String = "") = """{"me":{"id":"danny","name":"Danny","primaryOrgId":"x"},"organizations":[{"id":"x","name":"Xertify","myRole":"owner"},{"id":"andes","name":"Los Andes"}],
        "people":[{"id":"danny","name":"Danny","orgId":"x"},{"id":"ana","name":"Ana","orgId":"x"},{"id":"james","name":"James","orgId":"andes"},{"id":"${Alias.USER_ID}","name":"Anónimo","kind":"agent"}],
        "workspaces":[{"id":"casa","name":"casa","owningOrgId":"x","organizationIds":["x"],"isOrgHome":true},{"id":"red","name":"Red","owningOrgId":"x","organizationIds":["x","andes"],"memberIds":["danny"],"community":{"requests":0,"more":0}}],
        "conversations":[{"id":"Todos","workspaceId":"casa","kind":"group","memberIds":["danny","ana"],"lastMessageSeq":1,"lastReadSeq":1,"lastEventSeq":1,"anonAllowed":true},
            {"id":"Ventas","workspaceId":"casa","kind":"group","memberIds":["danny","ana"],"lastMessageSeq":1,"lastReadSeq":1,"lastEventSeq":1}$extra]}"""

    private fun start(http: OkHttpClient = OkHttpClient(), live: Boolean = false): TieComsClient {
        routes += mapOf(
            "POST $AUTH_BASE_PATH/login" to (200 to """{"accessToken":"t","accessExpiresAt":"2099-01-01T00:00:00Z","refreshToken":"r","sessionId":"s","user":{"id":"danny","name":"Danny"}}"""),
            "POST $AUTH_BASE_PATH/logout" to (200 to "{}"), "GET /api/v1/blocks" to (200 to """{"userIds":[]}"""), "GET /api/v1/bootstrap" to (200 to boot()),
            "GET /api/v1/conversations/Todos/messages" to (200 to """{"messages":[{"id":"m1","conversationId":"Todos","seq":1,"authorId":"ana","body":"Hola"}],"hasMore":false,"lastEventSeq":1}"""),
            "GET /api/v1/conversations/Ventas/messages" to (200 to """{"messages":[],"hasMore":false,"lastEventSeq":1}"""))
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                if (path.startsWith("/api/socket.io")) return if (!live) MockResponse().setResponseCode(503) else MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                    override fun onOpen(webSocket: WebSocket, response: Response) { ws = webSocket; webSocket.send("""0{"sid":"e1","upgrades":[],"pingInterval":25000,"pingTimeout":20000}""") }
                    override fun onMessage(webSocket: WebSocket, text: String) { if (text.startsWith("40")) { webSocket.send("""40{"sid":"s1"}"""); webSocket.send("""42["ready",{}]""") } else emitted += text }
                })
                val what = "${request.method} $path"
                val (code, body) = routes[what] ?: (404 to """{"error":{"code":"not_found","message":"No existe"}}""")
                val wait = slow.remove(what) ?: 0
                asked += Triple(request, what, request.body.readUtf8())
                return MockResponse().setResponseCode(code).setBody(body).setHeader("Cache-Control", "private, max-age=600").setHeadersDelay(wait, TimeUnit.MILLISECONDS)
            }
        }
        server.start()
        val c = TieComsClient(server.url("/").toString().trimEnd('/'), "Pixel", MemoryStorage(), MemorySecretStore(), http, snapshots = cache, pause = { from, _ -> if (from == 0L) 20L else 60L })
        client = c
        runBlocking {
            c.login("danny@example.test", "x")
            if (live) withTimeout(15_000) { c.state.first { it.connection == ConnectionStatus.ONLINE } }
        }
        return c
    }
    private fun times(what: String) = asked.count { it.second == what }
    private fun last(what: String) = asked.last { it.second == what }
    private fun waitFor(what: String, cond: () -> Boolean) {
        val until = System.currentTimeMillis() + 10_000
        while (!cond()) { check(System.currentTimeMillis() < until) { "Se quedó esperando: $what" }; Thread.sleep(15) }
    }
    private fun status(body: suspend () -> Unit): Int? = runBlocking { try { body(); null } catch (e: ApiException) { e.status } }

    // ---------- El perfil de una empresa ----------
    @Test fun `un servidor anterior deja lo que ya se sabe, sin error`() = runBlocking {
        val c = start(); val path = "GET /api/v1/organizations/andes/profile"
        c.loadOrgProfile("andes"); assertNull("404: no se dice nada", c.state.value.orgProfiles["andes"])
        routes[path] = 200 to """{"id":"andes","name":"Los Andes","tagline":"Desde 1948"}"""
        c.loadOrgProfile("andes"); assertEquals("Desde 1948", c.state.value.orgProfiles["andes"]?.tagline)
        routes[path] = 500 to "{}"
        c.loadOrgProfile("andes"); assertEquals("si falla queda lo último", "Desde 1948", c.state.value.orgProfiles["andes"]?.tagline)
        assertEquals(3, times(path))
        for (code in listOf(403, 404)) {
            routes[path] = 200 to """{"id":"andes","name":"Los Andes","documents":[{"id":"p","kind":"rut","name":"RUT"}]}"""; c.loadOrgProfile("andes"); assertEquals(1, c.state.value.orgProfiles["andes"]?.documents?.size)
            routes[path] = code to "{}"; c.loadOrgProfile("andes"); assertNull("ya no me dejan verla: $code", c.state.value.orgProfiles["andes"])
        }
    }

    /** Me sacan de un grupo: sus tareas, reuniones, fijados y temas no pueden seguir a la vista ni contando. */
    @Test fun `al perder un chat se va lo que colgaba de el`() = runBlocking {
        val c = start(); val list = "GET /api/v1/issues"
        fun tasks(vararg t: Pair<String, String>) = 200 to """{"issues":[${t.joinToString(",") { (id, chat) -> """{"id":"$id","conversationId":"$chat","title":"$id"}""" }}]}"""
        routes[list] = tasks("cotizar" to "Ventas", "cerrar" to "Todos")
        for ((id, chat) in listOf("e1" to "Ventas", "e2" to "Todos")) routes["GET /api/v1/events/$id"] = 200 to """{"id":"$id","conversationId":"$chat","title":"Reunión"}"""
        for (chat in listOf("Ventas", "Todos")) {
            routes["GET /api/v1/conversations/$chat/topics"] = 200 to """{"topics":[{"id":"t-$chat","conversationId":"$chat","name":"Precios"}]}"""
            routes["GET /api/v1/conversations/$chat/pins"] = 200 to """{"messages":[{"id":"m-$chat","conversationId":"$chat","seq":1,"authorId":"ana","body":"Hola"}]}"""
            c.loadTopics(chat); c.loadPins(chat)
        }
        c.loadOpenIssues(); c.getEvent("e1"); c.getEvent("e2")
        fun left() = c.state.value.let { s -> listOf(s.issues.keys, s.events.keys, s.topics.keys, s.pins.keys) }
        assertEquals(listOf(setOf("cotizar", "cerrar"), setOf("e1", "e2"), setOf("Ventas", "Todos"), setOf("Ventas", "Todos")), left())
        val before = times(list); c.loadBootstrap(); Thread.sleep(150); assertEquals("sin perder nada no se vuelve a pedir", before, times(list))
        // La restringida donde me dejaron se ve sin estar en el grupo: vuelve a llegar.
        routes["GET /api/v1/bootstrap"] = 200 to boot().replace("\"id\":\"Ventas\"", "\"id\":\"Otro\""); routes[list] = tasks("cerrar" to "Todos", "aparte" to "Ventas"); slow[list] = 300
        c.loadBootstrap(); assertEquals(listOf(setOf("cerrar"), setOf("e2"), setOf("Todos"), setOf("Todos")), left())
        waitFor("las tareas de nuevo") { c.state.value.issues.keys == setOf("cerrar", "aparte") }
    }

    /** De paso queda lo que cada una cuenta de sí misma, menos la mía: aquí llega incompleta. */
    @Test fun `el directorio llena los perfiles`() = runBlocking {
        val c = start()
        routes["GET /api/v1/communities/red/companies"] = 200 to """{"companies":[{"id":"andes","name":"Los Andes","people":3,"tagline":"Hola"},{"id":"x","name":"Xertify","people":2},{"sin":"id"}]}"""
        assertEquals("una mal escrita no daña las demás", listOf(3, 2), c.loadDirectory("red").map { it.people })
        assertEquals(listOf("andes", "x"), c.state.value.directories["red"]?.map { it.id }); assertEquals("Hola", c.state.value.orgProfiles["andes"]?.tagline); assertNull(c.state.value.orgProfiles["x"])
        // Lo que ya se había traído completo no se pisa con lo del directorio.
        routes["GET /api/v1/organizations/andes/profile"] = 200 to """{"id":"andes","name":"Los Andes","tagline":"Hola","description":"Todo"}"""
        c.loadOrgProfile("andes"); c.loadDirectory("red"); assertEquals("Todo", c.state.value.orgProfiles["andes"]?.description)
        assertEquals(404, status { c.loadDirectory("vieja") })
    }

    // ---------- Los papeles ----------
    @Test fun `un papel que no me dejan ver lo dice`() {
        val c = start()
        routes["GET /api/v1/organizations/andes/documents/p"] = 403 to """{"error":{"code":"forbidden","message":"Solo para quien tiene un grupo con ellos."}}"""
        val e = runBlocking { runCatching { c.orgDocumentLink("andes", "p") }.exceptionOrNull() as ApiException }
        assertEquals(403 to "Solo para quien tiene un grupo con ellos.", e.status to e.message)
    }

    /** El enlace ya trae su permiso: al almacén no le llega mi sesión, y ni el enlace ni el papel quedan en la caché. */
    @Test fun `un papel se baja sin mi sesion y sin dejar copia`() = runBlocking {
        val disk = Cache(folder.newFolder(), 5_000_000); val c = start(OkHttpClient.Builder().cache(disk).build())
        routes["GET /api/v1/organizations/andes/documents/p"] = 200 to """{"url":"/papeles/rut.pdf?firma=1","name":"RUT 2026.pdf","type":"application/pdf"}"""
        routes["GET /papeles/rut.pdf"] = 200 to "%PDF-1.7 de prueba"
        val dest = java.io.File(folder.root, "rut.pdf")
        assertEquals("RUT 2026.pdf", c.downloadOrgDocument("andes", "p", dest).fileName); c.downloadOrgDocument("andes", "p", dest)
        assertEquals("%PDF-1.7 de prueba", dest.readText())
        assertNull(last("GET /papeles/rut.pdf").first.getHeader("authorization")); assertEquals("Bearer t", last("GET /api/v1/organizations/andes/documents/p").first.getHeader("authorization"))
        assertEquals("se pide cada vez: el servidor anota quién lo abrió", listOf(2, 2), listOf(times("GET /api/v1/organizations/andes/documents/p"), times("GET /papeles/rut.pdf")))
        assertFalse(cached(disk) { "documents" in it || "papeles" in it })
        // Y a otro servidor, solo con https.
        assertTrue(runCatching { c.http.downloadSigned("http://otro.example/rut.pdf", dest) }.exceptionOrNull() is IllegalArgumentException)
    }
    private fun cached(disk: Cache, what: (String) -> Boolean) = disk.urls().asSequence().any(what)

    // ---------- La comunidad ----------
    @Test fun `la pagina de una comunidad actualiza lo que se ve de ella en Grupos`() = runBlocking {
        val c = start(); routes["GET /api/v1/communities/red"] = 200 to red
        c.loadCommunity("red")
        val w = c.state.value.data!!.workspaces.first { it.id == "red" }
        assertEquals("Red de Registro", w.name); assertEquals(listOf("danny", "ana", "james"), w.memberIds); assertEquals(listOf("🎓", "#0A7C87", 1, 2), w.community!!.let { listOf(it.icon, it.color, it.requests, it.more) })
        assertEquals(listOf("Dudas", "Junta"), c.state.value.communities["red"]?.groups?.map { it.name })
    }

    @Test fun `si me sacaron de la comunidad, se va`() {
        val c = start(); routes["GET /api/v1/communities/red"] = 200 to red
        runBlocking { c.loadCommunity("red") }
        routes.remove("GET /api/v1/communities/red"); val before = times("GET /api/v1/bootstrap")
        assertEquals("404 lo recibe quien abrió la página", 404, status { c.loadCommunity("red") }); assertNull(c.state.value.communities["red"])
        waitFor("la lista de nuevo") { times("GET /api/v1/bootstrap") > before }
    }

    @Test fun `entrar trae el grupo y pedir entrar solo la comunidad`() = runBlocking {
        val c = start(); val page = "GET /api/v1/communities/red"; val list = "GET /api/v1/bootstrap"; routes[page] = 200 to red
        fun answer(what: String, joined: Boolean, requested: Boolean) { routes[what] = 200 to """{"conversationId":"Junta","joined":$joined,"requested":$requested}""" }
        suspend fun reloads(body: suspend () -> Unit): Pair<Int, Int> { val was = times(page) to times(list); body(); return times(page) - was.first to times(list) - was.second }

        answer("POST /api/v1/communities/red/groups/Dudas/join", joined = true, requested = false)
        assertEquals(1 to 1, reloads { c.joinCommunityGroup("red", "Dudas") }); assertEquals("{}", last("POST /api/v1/communities/red/groups/Dudas/join").third)

        val ask = "POST /api/v1/communities/red/groups/Junta/request"
        answer(ask, joined = false, requested = true); assertEquals(1 to 0, reloads { assertFalse(c.requestCommunityGroup("red", "Junta")) }); assertEquals("{}", last(ask).third)
        answer(ask, joined = true, requested = false); assertEquals("mientras miraba lo volvieron público: ya entré", 1 to 1, reloads { assertTrue(c.requestCommunityGroup("red", "Junta")) })

        answer("DELETE /api/v1/communities/red/groups/Junta/request", joined = false, requested = false); assertEquals(1 to 0, reloads { c.cancelCommunityRequest("red", "Junta") })
        // Que la página no llegue después no deshace lo que ya se hizo.
        routes[page] = 500 to "{}"; c.joinCommunityGroup("red", "Dudas")
        routes.remove("POST /api/v1/communities/red/groups/Dudas/join"); assertEquals("pero si no pude entrar, se sabe", 404, status { c.joinCommunityGroup("red", "Dudas") })
    }

    /** «Ahora no» se puede deshacer: `accept: null` tiene que llegar escrito, no faltar. */
    @Test fun `contestarle a quien pide entrar`() = runBlocking {
        val c = start(); routes["GET /api/v1/communities/red"] = 200 to red; val what = "POST /api/v1/communities/red/groups/Junta/requests/james"; routes[what] = 200 to """{"conversationId":"Junta","joined":true,"requested":false}"""
        for (yes in listOf(true, false, null)) c.answerCommunityRequest("red", "Junta", "james", yes)
        assertEquals(listOf("""{"accept":true}""", """{"accept":false}""", """{"accept":null}"""), asked.filter { it.second == what }.map { it.third })
    }

    // ---------- En vivo ----------
    @Test fun `muchos cambios seguidos de una comunidad se piden una vez`() {
        val c = start(live = true); routes["GET /api/v1/communities/red"] = 200 to red
        repeat(5) { ws!!.send("""42["account.event",{"type":"community.updated","communityId":"red"}]""") }
        waitFor("la comunidad") { c.state.value.communities["red"] != null }; Thread.sleep(250)
        assertEquals(1, times("GET /api/v1/communities/red"))
        ws!!.send("""42["account.event",{"type":"community.updated","communityId":"red"}]"""); waitFor("el cambio siguiente") { times("GET /api/v1/communities/red") == 2 }
        // Una que no tengo: me acaban de sumar.
        val before = times("GET /api/v1/bootstrap"); ws!!.send("""42["account.event",{"type":"community.updated","communityId":"nueva"}]""")
        waitFor("la lista de nuevo") { times("GET /api/v1/bootstrap") > before }; assertEquals(0, times("GET /api/v1/communities/nueva"))
    }

    /** Lo que cambia con la petición en camino no viene en esa respuesta: se vuelve a pedir, y la vieja no pisa a la nueva. */
    @Test fun `lo que cambia mientras se pide no se pierde`() {
        val c = start(live = true); val page = "GET /api/v1/communities/red"; val list = "GET /api/v1/bootstrap"
        routes[page] = 200 to red; slow[page] = 500
        ws!!.send("""42["account.event",{"type":"community.updated","communityId":"red"}]"""); waitFor("la primera petición") { times(page) == 1 }
        routes[page] = 200 to red.replace("Red de Registro", "Red nueva")
        repeat(3) { ws!!.send("""42["account.event",{"type":"community.updated","communityId":"red"}]""") }
        waitFor("el nombre nuevo") { times(page) == 2 && c.state.value.communities["red"]?.name == "Red nueva" }
        Thread.sleep(600); assertEquals("ya llegó todo: ni una más, y no volvió el viejo", 2 to "Red nueva", times(page) to c.state.value.communities["red"]?.name)
        // Me aceptan en un grupo cuando la lista ya venía en camino.
        val before = times(list); slow[list] = 500
        ws!!.send("""42["account.event",{"type":"scope.changed","reason":"x"}]"""); waitFor("la lista") { times(list) == before + 1 }
        routes[list] = 200 to boot(""",{"id":"Junta","workspaceId":"red","kind":"group","memberIds":["danny"],"communityAccess":"private"}""")
        ws!!.send("""42["account.event",{"type":"scope.changed","reason":"conversation.joined"}]""")
        waitFor("el grupo nuevo") { c.meta("Junta") != null }; assertEquals(before + 2, times(list))
    }

    @Test fun `donde se puede escribir en anonimo no se ve quien escribe`() {
        val c = start(live = true)
        assertEquals("un servidor anterior no lo manda", listOf(true, false), listOf("Todos", "Ventas").map { c.meta(it)!!.anonAllowed })
        for (id in listOf("Todos", "Ventas")) ws!!.send("""42["typing",{"conversationId":"$id","userId":"ana"}]""")
        waitFor("«escribiendo…» en Ventas") { c.state.value.typing["Ventas"]?.isNotEmpty() == true }; assertNull(c.state.value.typing["Todos"])
        c.typing("Todos"); c.typing("Ventas"); waitFor("mi aviso en Ventas") { emitted.any { "Ventas" in it } }
        assertTrue("y yo tampoco lo digo", emitted.none { "Todos" in it })
        waitFor("la copia local") { cache.map["danny"] != null }; assertTrue("la copia guardada lo recuerda", Speed.decode(cache.map["danny"], "danny", System.currentTimeMillis())!!.data.conversations.first { it.id == "Todos" }.anonAllowed)
    }

    private fun said(chat: String, id: String, key: String?, seq: Long, author: String = Alias.USER_ID) = """{"id":"$id","conversationId":"$chat","seq":$seq,"authorId":"$author","body":"Hola","createdAt":"2099-01-01T00:00:00Z"${
        if (key == null) "" else ""","anon":{"key":"$key","name":"Lobo coral","nameEn":"Coral Wolf","emoji":"🐺","color":"#F2695C"}"""}}"""
    private fun message(json: String) = TcJson.decodeFromString(MessageDTO.serializer(), json)

    @Test fun `mis alias son mios y nunca tocan el disco`() = runBlocking {
        val disk = Cache(folder.newFolder(), 5_000_000); val c = start(OkHttpClient.Builder().cache(disk).build()); val path = "GET /api/v1/anon/conversations/Todos/me"
        val mine = message(said("Todos", "a", "k1", 2)); val other = message(said("Todos", "b", "k2", 3)); val elsewhere = message(said("Ventas", "c", "k1", 2))
        assertFalse("sin saberlo, de nadie", c.isOwnAlias(mine))
        c.loadAnonMine("Todos"); assertFalse("un servidor anterior no es un error", c.isOwnAlias(mine))
        // El alias cambia cada día: llegan las claves de varios.
        routes[path] = 200 to """{"alias":{"key":"k1"},"mine":["clave-de-ayer","k1"],"missing":[],"mutedUntil":null}"""
        c.loadAnonMine("Todos"); assertTrue(c.isOwnAlias(mine)); assertFalse(c.isOwnAlias(other)); assertFalse("en cada chat, el suyo", c.isOwnAlias(elsewhere)); assertFalse(c.isOwnAlias(message(said("Todos", "d", null, 4, author = "ana"))))
        c.loadAnonMine("Todos"); assertEquals(3, times(path)); assertFalse("ni la caché de red guarda quién escribió qué", cached(disk) { "/anon/" in it })
        waitFor("la copia local") { cache.map["danny"] != null }; assertFalse(cache.map.getValue("danny").contains("clave-de-ayer"))
        routes["GET /api/v1/organizations/andes/profile"] = 200 to """{"id":"andes","name":"Los Andes"}"""; c.loadOrgProfile("andes")
        c.logout(); assertTrue(c.state.value.let { it.anonMine.isEmpty() && it.orgProfiles.isEmpty() && it.communities.isEmpty() })
    }

    /** Lo que quita quien modera no puede seguir leyéndose en la lista hasta la próxima vez que se abra la app. */
    @Test fun `lo que editan o borran cambia ya en la lista`() {
        val c = start(live = true); fun shown(chat: String) = c.meta(chat)?.lastHumanPreview?.body
        fun tell(chat: String, event: Int, type: String, body: String, gone: Boolean = false) = ws!!.send(
            """42["conv.event",{"conversationId":"$chat","eventSeq":$event,"type":"message.$type","message":{"id":"$chat-2","conversationId":"$chat","seq":2,"authorId":"ana","body":"$body","createdAt":"2099-01-01T00:00:00Z","deletedAt":${if (gone) "\"2099-01-01T00:01:00Z\"" else "null"}}}]""")
        runBlocking { c.openConversation("Todos") }
        for (chat in listOf("Todos", "Ventas")) { // Uno abierto y otro que nunca se abrió.
            tell(chat, 2, "created", "La clave es 1234"); waitFor("lo nuevo") { shown(chat) == "La clave es 1234" }
            tell(chat, 3, "updated", "La clave es otra"); waitFor("lo corregido") { shown(chat) == "La clave es otra" }
            tell(chat, 4, "updated", "", gone = true); waitFor("lo borrado") { c.meta(chat)?.lastMessagePreview == "" }
        }
        assertEquals("queda lo anterior", "Hola" to false, shown("Todos") to c.meta("Todos")!!.lastDeleted)
        assertEquals("sin lo anterior a mano, dice que lo borraron", null to true, shown("Ventas") to c.meta("Ventas")!!.lastDeleted)
        assertFalse("un chat sin mensajes no borró nada", ConversationDTO(id = "g").lastDeleted)
    }

    /** Sin haber abierto el chat no se sabe cuál es mi alias: se pregunta una vez, y lo mío ni suena ni queda sin leer. */
    @Test fun `lo mio en anonimo no queda sin leer aunque no haya abierto el chat`() {
        val c = start(live = true); val ask = "GET /api/v1/anon/conversations/Todos/me"; val read = "POST /api/v1/conversations/Todos/read"
        routes[ask] = 200 to """{"alias":{"key":"k1","name":"Lobo coral"},"mine":[]}"""; routes[read] = 200 to """{"lastReadSeq":2,"readRevision":5}"""
        val heard = CopyOnWriteArrayList<String>(); scope.launch { c.signals.collect { if (it is ClientSignal.Incoming) heard += it.message.id } }
        fun tell(seq: Long, id: String, key: String) = ws!!.send("""42["conv.event",{"conversationId":"Todos","eventSeq":$seq,"type":"message.created","message":${said("Todos", id, key, seq)}}]""")
        tell(2, "mío", "k1"); waitFor("contarle al servidor que ya lo leí") { times(read) == 1 }
        assertEquals("el de hoy es mío aunque el servidor no lo tenga entre los usados", 0 to 2L, c.meta("Todos")!!.let { it.unread to it.lastReadSeq }); assertEquals("""{"seq":2}""", last(read).third); assertTrue(heard.isEmpty())
        tell(3, "ajeno", "k2"); waitFor("el de otra persona") { "ajeno" in heard }; assertEquals(1, c.meta("Todos")!!.unread)
        // Con algo pendiente, escribir en la web no lo da por leído.
        tell(4, "otro mío", "k1"); waitFor("que llegue") { c.meta("Todos")!!.lastMessageSeq == 4L }; Thread.sleep(200)
        assertEquals(2, c.meta("Todos")!!.unread); assertEquals(listOf(1, 1), listOf(times(ask), times(read))); assertEquals(listOf("ajeno"), heard.toList())
    }

    /** Llegan varios mientras se pregunta: una sola pregunta, y suenan en su orden. Si no se puede saber, suenan. */
    @Test fun `varios anonimos seguidos preguntan una vez y avisan en orden`() {
        val c = start(live = true); val ask = "GET /api/v1/anon/conversations/Todos/me"; routes[ask] = 200 to """{"mine":["k9"]}"""; slow[ask] = 300
        val heard = CopyOnWriteArrayList<String>(); scope.launch { c.signals.collect { if (it is ClientSignal.Incoming) heard += it.message.id } }
        fun tell(chat: String, seq: Long, key: String) = ws!!.send("""42["conv.event",{"conversationId":"$chat","eventSeq":$seq,"type":"message.created","message":${said(chat, "$chat-$seq", key, seq)}}]""")
        for (seq in 2L..5L) tell("Todos", seq, if (seq == 4L) "k9" else "k$seq")
        waitFor("los de los demás") { heard.size == 3 }; assertEquals(listOf("Todos-2", "Todos-3", "Todos-5"), heard.toList()); assertEquals(1, times(ask))
        tell("Ventas", 2, "k1"); waitFor("un servidor que no contesta") { "Ventas-2" in heard }
    }

    /** Lo que escribí en la web con un alias llega firmado por otra cuenta: aquí no puede sonar como si fuera de alguien más. */
    @Test fun `lo que escribi yo en anonimo no me avisa`() {
        val c = start(live = true); routes["GET /api/v1/anon/conversations/Todos/me"] = 200 to """{"mine":["k1"]}"""
        val heard = CopyOnWriteArrayList<String>(); scope.launch { c.signals.collect { if (it is ClientSignal.Incoming) heard += it.message.id } }
        runBlocking { c.openConversation("Todos"); c.openConversation("Ventas") }
        waitFor("mis alias, al abrir el chat") { c.state.value.anonMine["Todos"] == setOf("k1") }; assertEquals("solo donde se puede escribir así", 0, times("GET /api/v1/anon/conversations/Ventas/me"))
        ws!!.send("""42["conv.event",{"conversationId":"Todos","eventSeq":2,"type":"message.created","message":${said("Todos", "mío", "k1", 2)}}]""")
        ws!!.send("""42["conv.event",{"conversationId":"Todos","eventSeq":3,"type":"message.created","message":${said("Todos", "ajeno", "k2", 3)}}]""")
        waitFor("el de otra persona") { "ajeno" in heard }; assertEquals(listOf("ajeno"), heard.toList())
        assertEquals("la lista dice con qué alias", "k2", c.meta("Todos")?.lastHumanPreview?.anon?.key)
    }
}
