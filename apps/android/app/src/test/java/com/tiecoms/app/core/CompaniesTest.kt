package com.tiecoms.app.core

import com.tiecoms.app.core.CompanyWorld.chat
import com.tiecoms.app.core.CompanyWorld.org
import com.tiecoms.app.core.CompanyWorld.person
import com.tiecoms.app.core.CompanyWorld.space
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

/** CH125: con qué empresa es cada grupo. Los mismos casos de la web (companies.test.ts) y del iPhone (CompaniesTests). Dónde vive cada grupo: GroupsHomeTest. */
class CompaniesTest {
    @get:Rule val spanish = InSpanish()

    private val d = BootstrapDTO(
        me = UserDTO(id = "yo", name = "Yo", primaryOrgId = "x"),
        organizations = listOf(org("x", "Xertify", mine = true), org("andes", "Universidad de los Andes").copy(logoUrl = "/api/v1/avatars/logo"), org("ros", "Universidad del Rosario"), org("cons", "Consultora Uno S.A.S.")),
        people = listOf(person("yo", "x"), person("ana", "x"), person("a1", "andes"), person("a2", "andes"), person("r1", "ros"), person("r2", "ros"), person("r3", "ros"), person("c1", "cons"), person("bot", "ros", "agent"), person("suelto", null)),
        workspaces = listOf(space("casa", "x", home = true), space("rel", "x", "andes"), space("espera", "x", pending = "Nestlé"), space("ajena", "andes", role = "guest"),
            space("com", "x", "andes", "ros", community = CommunityInfoDTO()), space("tres", "x", "andes", "ros")),
        conversations = listOf(
            chat("dev", "casa", "yo ana").copy(name = "Desarrollo"), chat("visita", "casa", "yo ana r1").copy(name = "Piloto"),
            chat("fin", "rel", "yo ana a1").copy(name = "Finanzas"), chat("vacio", "rel", "yo ana").copy(name = "Arranque"), chat("dentro", "rel", "yo ana", kind = "internal").copy(name = "Notas"),
            chat("comite", "rel", "yo a1 r1").copy(name = "Comité"), chat("mesa", "rel", "yo a1 r1 r2 c1").copy(name = "Mesa"), chat("ros1", "tres", "yo r1").copy(name = "Admisiones"),
            chat("compras", "espera", "yo").copy(name = "Compras"), chat("cohorte", "ajena", "yo").copy(name = "Cohorte"), chat("general", "com", "yo a1 r1").copy(name = "General"),
        ),
    )
    private fun who(members: String, space: String? = "rel", kind: String = "group") = Companies.who(d, chat("c", space, members, kind))
    private fun names(members: String, space: String? = "rel", kind: String = "group") = who(members, space, kind).others.map { "${it.name}:${it.people}" }
    private fun conv(id: String) = d.conversations.first { it.id == id }
    private fun line(id: String, within: String? = null) = Companies.who(d, conv(id)).line(conv(id).name!!, within)?.let { (if (it.lock) "🔒 " else "") + it.text }

    // ---------- Con qué empresas es ----------
    @Test fun `sale de quienes estan adentro, mi empresa y los agentes no cuentan`() {
        assertEquals(listOf("Universidad de los Andes:2"), names("yo ana a1 a2"))
        assertEquals(emptyList<String>(), names("yo ana bot suelto", "casa"))
        assertEquals("la de la relación primero; luego por personas", listOf("Universidad de los Andes:1", "Universidad del Rosario:3", "Consultora Uno S.A.S.:1"), names("yo c1 r1 r2 r3 a1"))
    }

    @Test fun `la de la relacion vale mientras nadie de ella haya entrado`() {
        assertEquals(listOf("Universidad de los Andes:0"), names("yo ana"))
        val waiting = who("yo", "espera").others.single()
        assertEquals("Nestlé", waiting.name); assertTrue(waiting.isPending); assertEquals("la misma clave de su cabecera", "pending:nestlé", waiting.id)
        assertEquals(listOf("Universidad de los Andes:0"), names("yo", "ajena"))
        assertEquals("entró antes alguien de otra: sigue siendo con Los Andes", listOf("Universidad de los Andes:0", "Consultora Uno S.A.S.:1"), names("yo c1"))
        assertEquals("lo escrito a mano cede ante quien ya entró", listOf("Universidad de los Andes:1"), names("yo a1", "espera"))
        assertEquals(listOf("Universidad del Rosario:1"), names("yo r1", "tres"))
    }

    @Test fun `mi casa, un canal propio, un directo y una comunidad`() {
        assertEquals(listOf("Universidad del Rosario:1"), names("yo ana r1", "casa"))
        assertEquals("nadie de ellos lo ve", emptyList<String>(), names("yo ana", "rel", "internal"))
        assertEquals(listOf("Universidad del Rosario:1"), names("yo r1", null, "direct"))
        assertEquals("un colega: mi empresa se da por hecha", emptyList<String>(), names("yo ana", null, "direct"))
        assertEquals(listOf("Universidad del Rosario:1"), names("yo r1", "com"))
        assertEquals(emptyList<String>(), names("yo", "com"))
    }

    /** Lo que se arma para todos los chats se guarda mientras no cambien personas, empresas ni espacios: un mensaje nuevo no lo rehace. */
    @Test fun `un mensaje nuevo no rehace la cuenta y una persona nueva si`() {
        val index = Companies.index(d)
        assertTrue(index === Companies.index(d.copy(conversations = d.conversations.map { it.copy(unread = 1) })))
        assertFalse(index === Companies.index(d.copy(people = d.people + person("a3", "andes"))))
        assertEquals("y vuelve a servir la de antes", listOf("Universidad de los Andes:2"), names("yo ana a1 a2"))
    }

    // ---------- Cómo se escribe ----------
    @Test fun `corto y sin confundir`() {
        assertEquals(listOf("U. de los Andes", "U. Javeriana", "Consultora Uno", "Colsubsidio", "Casa", "SAS", "Pepe", "Acme"),
            listOf("Universidad de los Andes", "Pontificia Universidad Javeriana", "Consultora Uno S.A.S.", "Colsubsidio, S.A.", "Casa", "SAS", "Pepe E.S.P.", "Acme Ltda").map(Companies::short))
        assertEquals(listOf("Los Andes", "Rosario", "La Sabana", "Antioquia", "Javeriana", "Kiggu", "U. de K", "Casa"),
            listOf("Universidad de los Andes", "Universidad del Rosario", "Universidad de la Sabana", "Universidad de Antioquia", "Pontificia Universidad Javeriana", "Kiggu S.A.S.", "U. de K", "Casa").map(Companies::brief))
    }

    @Test fun `una, dos o muchas`() {
        assertEquals("U. de los Andes", who("yo a1").line("")?.text)
        assertEquals("Los Andes + Consultora Uno", who("yo a1 c1").line("")?.text)
        assertEquals("Los Andes + 2", who("yo a1 r1 c1").line("")?.text)
        assertNull(who("yo ana", "casa").line(""))
        assertEquals("Andes, Rosario y Kiggu", Companies.list(listOf("Andes", "Rosario", "Kiggu")))
        assertEquals("la y cambia ante el sonido i", "Andes e Icesi", Companies.list(listOf("Andes", "Icesi")))
        assertEquals("Andes y Hielo Puro", Companies.list(listOf("Andes", "Hielo Puro")))
    }

    // ---------- Lo que dice la fila ----------
    @Test fun `la fila dice primero la empresa`() {
        assertNull("de mi gente: nada que aclarar", line("dev"))
        assertEquals("de mi casa, con alguien de fuera", "U. del Rosario", line("visita"))
        assertEquals("U. de los Andes", line("fin"))
        assertEquals("aunque aún no entre nadie", "U. de los Andes", line("vacio"))
        assertEquals("🔒 U. de los Andes · interno", line("dentro"))
        assertEquals("Los Andes + Rosario", line("comite"))
        assertEquals("Los Andes + 2", line("mesa"))
        assertEquals("Nestlé", line("compras"))
        assertEquals("la comunidad por su nombre, aunque adentro haya varias empresas", "com", line("general"))
        // En la tarjeta de su empresa no se repite: solo quién más está. En uno propio basta con su candado.
        assertNull(line("fin", within = "andes"))
        assertNull(line("general", within = "community:com"))
        assertEquals("+ U. del Rosario", line("comite", within = "andes"))
        assertNull(line("dentro", within = "andes"))
    }

    @Test fun `no repite lo que el nombre ya trae`() {
        val who = who("yo a1")
        assertNull(who.line("Universidad de los Andes - Finanzas"))
        assertNull("tampoco si va con el nombre corto", who.line("u. de los andes · pagos"))
        assertNotNull(who.line("Finanzas"))
    }

    /** Lo que recibe quien pinta la fila: cada nombre es una puerta a su perfil y lo demás es texto. */
    @Test fun `cada nombre de la fila se puede tocar y lo demas no`() {
        fun doors(id: String, within: String? = null) = Companies.who(d, conv(id)).line(conv(id).name!!, within)!!.pieces.map { p -> if (p is WhoPiece.Of) "[${p.company.id}:${p.text}]" else p.text }
        assertEquals(listOf("[andes:Los Andes]", " + ", "[ros:Rosario]"), doors("comite"))
        assertEquals(listOf("[andes:Los Andes]", " + 2"), doors("mesa"))
        assertEquals(listOf("[andes:U. de los Andes]", " · interno"), doors("dentro"))
        assertEquals(listOf("+ ", "[ros:U. del Rosario]"), doors("comite", within = "andes"))
        assertEquals(listOf("[community:com:com]"), doors("general"))
    }

    @Test fun `TalkBack oye los nombres completos en los dos idiomas`() {
        fun spoken(id: String) = Companies.who(d, conv(id)).spoken
        assertNull(spoken("dev"))
        assertEquals("con Universidad de los Andes", spoken("fin"))
        assertEquals("con Universidad de los Andes y Universidad del Rosario", spoken("comite"))
        assertEquals("por su nombre, no «+ 2»", "con Universidad de los Andes, Universidad del Rosario y Consultora Uno S.A.S.", spoken("mesa"))
        assertEquals("Universidad de los Andes · interno", spoken("dentro"))
        inEnglish {
            assertEquals("with Universidad de los Andes and Universidad del Rosario", spoken("comite"))
            assertEquals("🔒 U. de los Andes · internal", line("dentro"))
        }
    }

    @Test fun `la empresa cede espacio solo si el mensaje lo necesita`() {
        fun w(who: Float, said: Float, share: Float = .54f) = Companies.widths(304f, who, said, share).let { listOf(it.first, it.second).map { x -> Math.round(x) } }
        assertEquals("caben los dos", listOf(100, 50), w(100f, 50f))
        assertEquals("el mensaje se recorta, la empresa no", listOf(120, 180), w(120f, 400f))
        assertEquals("los dos largos: 54 % y el resto", listOf(162, 138), w(250f, 400f))
        assertEquals("varias empresas llevan más", listOf(228, 72), w(250f, 400f, .76f))
        assertEquals("un mensaje corto le cede lo que le sobra", listOf(240, 60), w(250f, 60f))
        assertEquals("uno que ellos no ven lleva candado y «· interno»: que no se corte la empresa", .9f, WithWho(lock = true).share)
        assertEquals(0f, Companies.widths(0f, 50f, 50f, .54f).first)
    }

    // ---------- Bajo el nombre del chat abierto ----------
    @Test fun `el chat abierto dice con quien es y cada nombre abre lo suyo`() {
        fun under(id: String, wide: Boolean = false) = Companies.headerPieces(d, conv(id), conv(id).name!!, wide).let { all -> all.joinToString("") { it.text } to all.filterIsInstance<WhoPiece.Of>().map { it.company.id } }
        assertEquals("una sola: completa", "Universidad de los Andes" to listOf("andes"), under("fin"))
        assertEquals("en uno de mi gente, mi empresa", "Xertify" to listOf("x"), under("dev"))
        assertEquals("Universidad de los Andes · interno" to listOf("andes"), under("dentro"))
        assertEquals("la comunidad abre su página", "com" to listOf("community:com"), under("general"))
        assertEquals("también la que aún no entra", "Nestlé" to listOf("pending:nestlé"), under("compras"))
        assertEquals("cada nombre abre la suya", "Los Andes + Rosario" to listOf("andes", "ros"), under("comite"))
        // Con tres: por su nombre si caben; si no, la primera y cuántas más.
        assertEquals("Los Andes + 2" to listOf("andes"), under("mesa"))
        assertEquals("Los Andes + Rosario + Consultora Uno" to listOf("andes", "ros", "cons"), under("mesa", wide = true))
        assertEquals("sin repetir lo que el nombre ya dice", emptyList<WhoPiece>(), Companies.headerPieces(d, conv("fin"), "Universidad de los Andes · Pagos"))
    }

    @Test fun `bajo el nombre de un directo y de un chat de varias personas`() {
        fun under(c: ConversationDTO, on: BootstrapDTO = d) = Companies.headerPieces(on, c, "").joinToString("") { it.text }
        val direct = chat("d", null, "yo a1", "direct")
        assertEquals("Universidad de los Andes", under(direct))
        assertEquals("Rectora · Universidad de los Andes", under(direct, d.copy(people = d.people.map { if (it.id == "a1") it.copy(title = "Rectora") else it })))
        assertEquals("Tercero invitado", under(chat("t", null, "yo suelto", "direct"), d.copy(people = d.people.map { if (it.id == "suelto") it.copy(guest = true) else it })))
        assertEquals("Chat grupal · Xertify, Universidad de los Andes, Universidad del Rosario", under(chat("m", null, "yo a1 r1", "multi")))
    }

    @Test fun `lo que se puede abrir desde un chat`() {
        fun places(id: String) = Companies.who(d, conv(id)).places.map { it.id }
        assertEquals("todas, aunque la fila diga «+ 2»", listOf("andes", "ros", "cons"), places("mesa"))
        assertEquals(listOf("community:com"), places("general")); assertEquals(listOf("andes"), places("dentro")); assertEquals(emptyList<String>(), places("dev"))
        assertEquals(listOf("Ver el perfil de U. de los Andes"), who("yo a1").places.map { it.viewLabel })
        assertEquals(listOf("Ver la comunidad com"), who("yo", "com").places.map { it.viewLabel })
    }

    // ---------- Su cara ----------
    private fun look(f: Face?) = when (f) {
        null -> "-"; is Face.Own -> "#"
        is Face.Mark -> f.company.id
        is Face.Stack -> f.list.joinToString("+") { it.id }
        is Face.Plain -> f.sign.name
    }
    private fun look(c: Corner?) = when (c) { null -> "-"; is Corner.Signed -> c.sign.name; is Corner.Mark -> c.company.id; is Corner.More -> "+${c.n}" }

    @Test fun `la cara de un grupo sin foto es la de con quien es`() {
        fun face(id: String) = look(Companies.who(d, conv(id)).face)
        assertEquals(listOf("#", "#", "andes", "andes", "andes", "andes+ros", "andes+ros+cons", "pending:nestlé", "community:com"),
            listOf("dev", "visita", "fin", "vacio", "dentro", "comite", "mesa", "compras", "general").map(::face))
        // Dentro de su tarjeta no se repite su logo: la seña del grupo o quién más está.
        fun glyph(id: String, within: String) = conv(id).let { look(Companies.who(d, it).glyph(it, within)) }
        assertEquals(listOf("GROUP", "LOCK", "ros", "ros+cons", "GROUP"), listOf(glyph("fin", "andes"), glyph("dentro", "andes"), glyph("comite", "andes"), glyph("mesa", "andes"), glyph("general", "community:com")))
    }

    @Test fun `la esquina aclara lo que la cara no dice`() {
        fun corner(id: String, photo: Boolean = false) = conv(id).copy(avatarUrl = if (photo) "/f" else null).let { look(Companies.who(d, it).corner(it)) }
        assertEquals("sin foto, la cara ya lo dice; uno de mi casa con alguien de fuera, de quién es", listOf("-", "ros", "-", "LOCK", "-", "-"), listOf("dev", "visita", "fin", "dentro", "comite", "general").map { corner(it) })
        assertEquals("con foto, de quién es", listOf("-", "ros", "andes", "LOCK", "+2", "community:com"), listOf("dev", "visita", "fin", "dentro", "comite", "general").map { corner(it, photo = true) })
        val news = d.copy(workspaces = d.workspaces.map { if (it.id == "com") it.copy(community = CommunityInfoDTO(announcementsId = "general")) else it })
        assertEquals("los avisos llevan su megáfono", "ANNOUNCEMENTS", look(Companies.who(news, conv("general")).corner(conv("general"))))
    }

    // ---------- Su color ----------
    private val pairs = listOf("#dcd0f2" to "#3b2a5a", "#e8d5a8" to "#4a3a14", "#c5d8ee" to "#1f3a54", "#ecc3d2" to "#4d2338", "#f0c6b4" to "#5a2e1e", "#c9dcc9" to "#263b29", "#1b1917" to "#ffffff", "#ff0000" to "#ff0000")
    // Los del tema (ui/theme/Theme.kt): superficies donde va una lista y los dos colores de texto.
    private val lightPapers = listOf(0xFFFDFAF7, 0xFFF1ECE6, 0xFFF6F1EC, 0xFFF0EAE4, 0xFFFAF6F2, 0xFFFFFFFF, 0xFFE0DACE)
    private val darkPapers = listOf(0xFF17161F, 0xFF2A2933, 0xFF1F1E28, 0xFF282733, 0xFF1B1A23, 0xFF000000)

    @Test fun `su color se deja leer en claro y en oscuro`() {
        for ((bg, fg) in pairs) {
            val ink = Companies.ink(bg, fg)!!
            for (p in lightPapers) assertTrue("$bg/$fg en claro", Contrast.ratio(ink.light, p) >= 4.5)
            for (p in darkPapers) assertTrue("$bg/$fg en oscuro", Contrast.ratio(ink.dark, p) >= 4.5)
        }
        assertNull("un color mal escrito no inventa otro: queda el gris del texto", Companies.ink("azul", "#3b2a5a"))
    }

    /** Sobre el tono de su tarjeta van el nombre, la segunda línea y la etiqueta (9 % de la letra sobre el tono). */
    @Test fun `los dos textos y la etiqueta se leen sobre cualquier tono`() {
        fun over(ink: Long, back: Long): Long = listOf(16, 8, 0).fold(0xFF000000) { all, s -> all or (Math.round(((back shr s) and 0xFF) * .91 + ((ink shr s) and 0xFF) * .09) shl s) }
        val brands = pairs + listOf("#ff0000" to "#ffffff", "#ffff00" to "#000000", "#0000ff" to "#ffffff", "#000000" to "#000000", "#ffffff" to "#ffffff") + Companies.COLORS.map { it to it }
        for ((bg, fg) in brands) {
            val tint = Companies.tint(bg, fg)!!
            for ((back, ink, ink2) in listOf(Triple(tint.light, 0xFF17161F, 0xFF5E5852), Triple(tint.dark, 0xFFEDE7E1, 0xFFBDB5AE))) {
                assertTrue("$bg/$fg segunda línea", Contrast.ratio(ink2, back) >= 4.5)
                assertTrue("$bg/$fg nombre", Contrast.ratio(ink, back) >= 4.5)
                assertTrue("$bg/$fg etiqueta", Contrast.ratio(ink, over(ink, back)) >= 4.5)
            }
        }
        assertNotEquals("el tono se distingue de la tarjeta", Companies.CARD.light, Companies.tint("#f0c6b4", "#5a2e1e")!!.light)
        assertNotEquals(Companies.CARD.dark, Companies.tint("#f0c6b4", "#5a2e1e")!!.dark)
        assertNull("uno que no se entiende queda neutro", Companies.tint("rojo", ""))
        for (css in Companies.COLORS) assertTrue("la letra blanca se lee en $css", Companies.lightInk(css))
        assertFalse(Companies.lightInk("#ffff00"))
    }

    @Test fun `una comunidad sin color toma siempre el mismo`() {
        assertEquals("#0A7C87", Companies.communityColor("com", "#0A7C87"))
        assertEquals(Companies.communityColor("com", null), Companies.communityColor("com", "azul"))
        assertTrue(Companies.communityColor("com", null) in Companies.COLORS)
    }

    // ---------- Comunidades y logo ----------
    @Test fun `una comunidad nunca se toma por una relacion`() {
        val com = d.workspaces.first { it.id == "com" }; val three = d.workspaces.first { it.id == "tres" }
        assertEquals(GroupsTree.Kind.COMMUNITY, GroupsTree.place(d, com).kind); assertEquals(GroupsTree.Kind.RELATIONS, GroupsTree.place(d, three).kind)
        assertFalse("«Nuevo grupo con Los Andes» no puede caer en ella", GroupsTree.companyChoices(d).any { r -> r.workspaces.any { it.id == "com" } })
        val back = TcJson.decodeFromString(WorkspaceDTO.serializer(), """{"id":"w","name":"w","owningOrgId":"x","organizationIds":["x","andes"],"community":null}""")
        assertNull("`community: null` no es una comunidad", back.community)
    }

    @Test fun `el logo y la comunidad sobreviven a la copia guardada`() {
        val back = TcJson.decodeFromString(BootstrapDTO.serializer(), TcJson.encodeToString(BootstrapDTO.serializer(), d))
        assertEquals(d, back)
        assertEquals("/api/v1/avatars/logo", back.organization("andes")?.logoUrl); assertNull(back.organization("ros")?.logoUrl)
        assertEquals(listOf("com"), back.workspaces.filter { it.community != null }.map { it.id })
    }
}
