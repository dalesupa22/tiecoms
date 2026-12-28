package com.tiecoms.app

import android.graphics.Bitmap
import android.graphics.Color
import com.tiecoms.app.core.*
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.LocalDate
import java.util.concurrent.CopyOnWriteArrayList

/**
 * CH125 · El mundo de las pruebas de pantalla de Grupos: Xertify (yo, Danny) con su grupo de equipo, con Los Andes, entre varias empresas, con
 * una que todavía no entra y en una comunidad. Todo inventado; lo sirve la misma prueba ([EmpresasServer]).
 */
internal object EmpresasDemo {
    private fun org(id: String, name: String, mine: Boolean = false, personId: String? = null) = OrganizationDTO(id = id, name = name, colorBg = "#dcd0f2", colorFg = "#3b2a5a", myRole = if (mine) "owner" else null, personId = personId)
    private fun person(id: String, name: String, org: String, title: String? = null) = PersonDTO(id = id, name = name, orgId = org, title = title)
    private fun space(id: String, name: String, who: String, vararg orgs: String, home: Boolean = false, pending: String? = null, community: CommunityInfoDTO? = null) =
        WorkspaceDTO(id = id, name = name, owningOrgId = orgs[0], organizationIds = orgs.toList(), memberIds = who.split(" "), myRole = "owner", isOrgHome = home, counterpartName = pending, community = community)
    /** [who]: quiénes están adentro. Lo último lo dijo [says]. */
    fun chat(id: String, space: String, who: String, unread: Int = 0, mentions: Int = 0, says: Pair<String, String>? = null, day: Int = 20, access: String? = null) =
        ConversationDTO(id = id, workspaceId = space, name = id, memberIds = who.split(" "), lastMessageSeq = 9, lastReadSeq = 9L - unread, unread = unread, unreadMentions = mentions, canPost = true,
            lastMessageAt = "2026-12-%02dT15:00:00Z".format(day), lastHumanPreview = says?.let { (who, text) -> LastHumanPreviewDTO(authorId = who, body = text) }, communityAccess = access, canManage = true)

    val chats = listOf(
        chat("Soporte credenciales", "rel", "danny james vale", unread = 3, says = "vale" to "¿Nos confirman que la factura de noviembre ya quedó radicada?", day = 22),
        chat("Comité", "rel", "danny james camila", unread = 2, mentions = 1, says = "camila" to "Me parece. Yo reviso la parte legal y les escribo", day = 21),
        chat("Dudas técnicas", "red", "danny james camila", says = "james" to "Fue por partes, de a quinientos", access = "open"),
        chat("Renovación", "rel", "danny ana", says = "danny" to "Proponemos dos años", day = 19).copy(kind = "internal", internalOrgId = "x"),
        chat("Finanzas", "casa", "danny ana", says = "ana" to "El cierre de diciembre es el 29", day = 18),
        chat("Bienvenida", "espera", "danny", day = 17),
    )
    val data = BootstrapDTO(
        me = UserDTO(id = "danny", name = "Danny", primaryOrgId = "x"),
        organizations = listOf(org("x", "Xertify", mine = true), org("andes", "Universidad de los Andes"), org("ros", "Universidad del Rosario"), org("sola", "Laura Peña", personId = "laura")),
        people = listOf(person("danny", "Danny Salas", "x"), person("ana", "Ana Márquez", "x"), person("james", "James Orozco", "andes", "Coordinador TI"), person("vale", "Valentina Gómez", "andes", "Registro"),
            person("camila", "Camila Ruiz", "ros"), person("laura", "Laura Peña", "sola")),
        workspaces = listOf(space("casa", "Xertify", "danny ana", "x", home = true), space("rel", "Los Andes", "danny ana james vale camila", "x", "andes"), space("espera", "Nestlé", "danny", "x", pending = "Nestlé"),
            space("red", "Red de Registro", "danny james camila", "x", "andes", "ros", community = CommunityInfoDTO(icon = "🎓", color = "#0A7C87"))),
        conversations = chats,
    )
    fun named(id: String): ConversationDTO = chats.first { it.id == id }

    /** Los Andes, con el perfil lleno. */
    val andes = OrgProfileDTO(
        id = "andes", name = "Universidad de los Andes", tagline = "Educar para transformar", website = "https://andes.example.test", industry = "Educación", city = "Bogotá", size = "Más de 1.000", founded = 1948,
        description = (1..12).joinToString(" ") { "Renglón $it de lo que hacemos y de cómo trabajamos con otras universidades." },
        cover = ShowPhotoDTO("cover", "/api/v1/avatars/cover"), links = listOf("https://www.linkedin.com/school/example", "https://www.instagram.com/example"),
        offers = listOf(OrgOfferDTO("🧪", "Laboratorios", "Espacios con equipos para practicar.", "Servicio"), OrgOfferDTO(name = "Diplomas", desc = "Con firma digital.", photo = ShowPhotoDTO("o1", "/api/v1/avatars/o1"))),
        gallery = listOf(ShowPhotoDTO("g1", "/api/v1/avatars/g1", "Grados 2026"), ShowPhotoDTO("g2", "/api/v1/avatars/g2")),
        contacts = listOf(OrgContactDTO("james", "James Orozco", title = "Coordinador TI", topic = "Soporte"), OrgContactDTO("vale", "Valentina Gómez", title = "Registro", topic = "Ventas")),
        documents = listOf(OrgDocumentDTO("d1", "existence", "Cámara de comercio", "image/png", 2048, LocalDate.now().minusDays(45).toString()), OrgDocumentDTO("d2", "brochure", "Portafolio", "application/pdf", 2048)),
    )
    /** La mía, a medias. */
    val xertify = OrgProfileDTO(id = "x", name = "Xertify", tagline = "Credenciales que se comprueban", description = "Corta.")
}

/** Un servidor en el mismo proceso con ese mundo. Lo que cambia (leer, abrir un directo) queda en [world]. */
internal class EmpresasServer(@Volatile var world: BootstrapDTO = EmpresasDemo.data) {
    /** Lo que cambió algo: «POST /directs». */
    val wrote = CopyOnWriteArrayList<String>()
    /** Lo que solo se pidió. */
    val asked = CopyOnWriteArrayList<String>()
    /** Lo que contesta en lugar de lo de siempre: ruta sin «/api/v1» → cuerpo; null: 404. */
    val say = java.util.concurrent.ConcurrentHashMap<String, java.util.Optional<String>>()
    private var revision = 1L
    private val server = MockWebServer()
    lateinit var client: TieComsClient
        private set

    private fun patch(id: String, change: (ConversationDTO) -> ConversationDTO) { world = world.copy(conversations = world.conversations.map { if (it.id == id) change(it) else it }) }
    private fun picture(name: String): Buffer {
        val b = Bitmap.createBitmap(1200, 400, Bitmap.Config.ARGB_8888); b.eraseColor(Color.HSVToColor(floatArrayOf((name.hashCode() and 0xFF) * 1.4f, .55f, .7f)))
        return Buffer().write(ByteArrayOutputStream().also { b.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray())
    }
    private fun answer(r: RecordedRequest): String? {
        val path = r.requestUrl!!.encodedPathSegments.joinToString("/") { java.net.URLDecoder.decode(it, "UTF-8") }.let { "/$it" }
        if (path == "$AUTH_BASE_PATH/login") return """{"accessToken":"local","accessExpiresAt":"2099-01-01T00:00:00Z","refreshToken":"local","sessionId":"local","user":{"id":"${world.me.id}","name":"${world.me.name}"}}"""
        val route = path.removePrefix("/api/v1"); val body = r.body.readUtf8()
        if (r.method == "GET") asked += route else wrote += "${r.method} $route"
        say[route]?.let { return it.orElse(null) }
        val chat = Regex("/conversations/(.+)/(read-tree|unread|read|messages|events|topics|pins)").matchEntire(route)?.destructured
        return when {
            route == "/bootstrap" -> TcJson.encodeToString(BootstrapDTO.serializer(), world)
            route == "/organizations/andes/profile" -> TcJson.encodeToString(OrgProfileDTO.serializer(), EmpresasDemo.andes)
            route == "/organizations/x/profile" -> TcJson.encodeToString(OrgProfileDTO.serializer(), EmpresasDemo.xertify)
            route == "/organizations/andes/documents/d2" -> """{"url":"${server.url("/api/v1/avatars/papel.pdf")}","name":"Portafolio.pdf","type":"application/pdf"}"""
            route.startsWith("/organizations/andes/documents/") -> """{"url":"${server.url("/api/v1/avatars/papel")}","name":"Papel.png","type":"image/png"}"""
            route == "/chats" -> { world = world.copy(conversations = world.conversations.filter { it.id != "directo" } + ConversationDTO(id = "directo", kind = "direct", memberIds = listOf("danny", "vale"), canPost = true)); """{"id":"directo","kind":"direct"}""" }
            chat != null -> chat.let { (id, what) ->
                when (what) {
                    "read-tree" -> { patch(id) { it.copy(unread = 0, unreadMentions = 0, lastReadSeq = it.lastMessageSeq) }; """{"marked":[{"conversationId":"$id","lastReadSeq":9,"readRevision":${++revision}}]}""" }
                    "unread" -> { val seq = Regex("\"seq\":(\\d+)").find(body)!!.groupValues[1].toLong(); patch(id) { it.copy(unread = (it.lastMessageSeq - seq + 1).toInt(), lastReadSeq = seq - 1) }; """{"lastReadSeq":${seq - 1},"readRevision":${++revision}}""" }
                    "read" -> "{}"
                    "messages" -> """{"messages":[],"hasMore":false}"""
                    "events" -> """{"events":[],"lastEventSeq":0}"""
                    "topics" -> """{"topics":[]}"""
                    else -> """{"messageIds":[]}"""
                }
            }
            route == "/blocks" -> """{"userIds":[]}"""
            route == "/reminders" -> """{"reminders":[]}"""
            route == "/scheduled" -> """{"scheduled":[]}"""
            route == "/issues" -> """{"issues":[]}"""
            route == "/events" -> """{"events":[]}"""
            else -> null
        }
    }

    fun start(): TieComsClient {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val picture = request.requestUrl!!.encodedPath.substringAfter("/avatars/", "")
                if (picture.endsWith(".pdf")) return MockResponse().setHeader("content-type", "application/pdf").setBody(Buffer().write(PdfFixture.write(File.createTempFile("papel", ".pdf"), listOf(0, 0)).readBytes()))
                if (picture.isNotEmpty()) return MockResponse().setHeader("content-type", "image/png").setBody(picture(picture))
                return answer(request)?.let { MockResponse().setHeader("content-type", "application/json").setBody(it) } ?: MockResponse().setResponseCode(404).setBody("{}")
            }
        }
        server.start()
        client = TieComsClient(server.url("/").toString().trimEnd('/'), "Empresas UI", MemoryStorage(), MemorySecretStore(), OkHttpClient.Builder().retryOnConnectionFailure(false).build())
        runBlocking { client.login("empresas@example.test", "synthetic") }
        return client
    }
    fun stop() { if (::client.isInitialized) client.close(); server.shutdown() }
}
