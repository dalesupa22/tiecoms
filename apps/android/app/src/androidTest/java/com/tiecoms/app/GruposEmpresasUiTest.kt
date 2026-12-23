package com.tiecoms.app

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.tiecoms.app.core.*
import com.tiecoms.app.ui.*
import com.tiecoms.app.ui.theme.TieComsTheme
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.Optional
import java.util.concurrent.CopyOnWriteArrayList

/**
 * CH125 · La pestaña Grupos de verdad, con las fichas de empresas y personas encima (docs/GRUPOS.md): qué hay en cada vista, a dónde lleva
 * cada cosa y que nada estorbe para abrir un chat. Servidor en el mismo proceso ([EmpresasServer]); nada de producción.
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class GruposEmpresasUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val server = EmpresasServer()
    /** A dónde se fue, en orden. */
    private val went = CopyOnWriteArrayList<String>()
    // Los ajustes son los del teléfono: se dejan como estaban.
    private lateinit var before: Triple<String, String, Set<String>>
    private val settings get() = compose.activity.container.settings

    @Before fun fresh() {
        before = Triple(settings.groupsView, settings.homeTab, settings.collapsed)
        settings.groupsView = "list"; settings.homeTab = "ALL"; settings.collapsed = emptySet(); Prefills.pending.value = emptyMap()
    }
    @After fun close() {
        before.let { (view, tab, folds) -> settings.groupsView = view; settings.homeTab = tab; settings.collapsed = folds }
        Prefills.pending.value = emptyMap(); server.stop()
    }

    private val screen: @androidx.compose.runtime.Composable () -> Unit = {
        val snack = remember { SnackbarHostState() }
        CompositionLocalProvider(LocalClient provides server.client, LocalContainer provides compose.activity.container, LocalSnackbar provides snack) {
            val desk = rememberCompanyDesk(CardsNav(chat = { went += "chat $it" }, details = { went += "info $it" }, community = { went += "comunidad $it" }))
            CompositionLocalProvider(LocalCompanyDesk provides desk) {
                TieComsTheme {
                    Box(Modifier.fillMaxSize()) {
                        GroupsScreen(null, {}, onOpen = { went += "chat $it" }, onIssuesOf = {}, onOpenIssue = {}, onDetails = { went += "info $it" }, onMention = { id, seq -> went += "mención $id $seq" }, onJoinCode = {},
                            onReminders = {}, quick = QuickNav({}, {}, {}, {}))
                        SnackbarHost(snack, Modifier.align(Alignment.BottomCenter))
                    }
                    CompanyDeskHost(desk)
                }
            }
        }
    }
    private fun open() { server.start(); compose.setContent(screen); wait("conv-Soporte credenciales") }

    private fun there(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun wait(tag: String) = compose.waitUntil(10_000) { there(tag) }
    private fun gone(tag: String) = compose.waitUntil(10_000) { !there(tag) }
    private fun tap(tag: String) { wait(tag); compose.onNodeWithTag(tag).performClick(); compose.waitForIdle() }
    private fun reach(list: String, tag: String) = compose.onNodeWithTag(list).performScrollToNode(hasTestTag(tag))
    /** Un dedo en las letras de una empresa. */
    private fun name(co: String, chat: String) = compose.onNode(hasTestTag("name-$co") and hasAnyAncestor(hasTestTag("conv-$chat")), useUnmergedTree = true).performTouchInput { click(Offset(width * .5f, height * .65f)) }
    private fun said(): List<String> { compose.waitForIdle(); return went.toList().also { went.clear() } }
    private fun shown(prefix: String) = compose.onAllNodes(SemanticsMatcher("empieza por $prefix") { it.config.getOrNull(SemanticsProperties.TestTag)?.startsWith(prefix) == true })
        .fetchSemanticsNodes().map { it.config[SemanticsProperties.TestTag].removePrefix(prefix) }

    @Test fun tocarUnaFilaAbreSuChatYSoloElNombreElPerfil() {
        open()
        assertFalse("sin el botón ≡", there("home.fold")); assertTrue("ni estados arriba", !there("section-RELATIONS"))
        assertEquals("Recientes: todos, y cada uno una vez", EmpresasDemo.chats.map { it.id }.toSet(), shown("conv-").also { assertEquals(it.size, it.toSet().size) }.toSet())
        // La fila, en el centro y en lo que dice el mensaje: el chat, una sola vez y sin ninguna hoja encima.
        compose.onNodeWithTag("conv-Soporte credenciales").performClick(); assertEquals(listOf("chat Soporte credenciales"), said())
        compose.onNodeWithTag("conv-Comité").performTouchInput { click(Offset(width * .6f, height * .75f)) }; assertEquals(listOf("chat Comité"), said())
        assertFalse(there("company.card"))
        // Las letras: su perfil y ningún chat. «Abrir chat» entra al de la fila y cierra la hoja.
        name("andes", "Comité"); wait("company.openChat"); assertEquals(emptyList<String>(), said())
        tap("company.openChat"); assertEquals(listOf("chat Comité"), said()); gone("company.card")
        // Con dos empresas, cada nombre la suya.
        name("ros", "Comité"); wait("company.hero"); compose.onNodeWithTag("company.hero").assert(hasContentDescription("Universidad del Rosario", substring = true)); tap("company.close"); gone("company.card")
        // Una comunidad no es una empresa: lleva a su página.
        name("community:red", "Dudas técnicas"); assertEquals(listOf("comunidad red"), said()); assertFalse(there("company.card"))
        // Mantener presionado: el menú de la fila, con sus empresas.
        compose.onNodeWithTag("conv-Comité").performTouchInput { longClick() }; wait("menuDetails"); assertTrue(there("menuCompany-andes") || shown("menuCompany").isNotEmpty()); assertEquals(emptyList<String>(), said())
    }

    @Test fun porEmpresaCadaGrupoViveEnUnSoloLugar() {
        open(); tap("view-tree"); wait("home.card.x")
        assertEquals("tree", settings.groupsView)
        val cards = listOf("x", "andes", "shared", "community:red")
        for (id in cards) reach("conversationList", "home.card.$id")
        // Se recorre la lista entera: cada grupo, en una sola tarjeta.
        fun everything(): List<String> { val seen = mutableListOf<String>(); compose.onNodeWithTag("conversationList").performScrollToIndex(0)
            for (c in EmpresasDemo.chats) { reach("conversationList", "conv-${c.id}"); seen += shown("conv-").count { it == c.id }.let { n -> "${c.id} $n" } }; return seen }
        assertEquals(EmpresasDemo.chats.map { "${it.id} 1" }, everything())
        // «Comité» es de varias: desde Los Andes también se llega, si se despliega.
        reach("conversationList", "home.card.also.andes"); compose.onNodeWithTag("home.card.also.andes").performClick(); compose.waitForIdle()
        assertEquals("ahora se ve en las dos", setOf("chat Comité"), run { reach("conversationList", "conv-Comité"); compose.onAllNodesWithTag("conv-Comité")[0].performClick(); said().toSet() })
        compose.onNodeWithTag("home.card.also.andes").performClick(); compose.waitForIdle()
        // La flecha pliega sin abrir el perfil; el nombre lo abre sin plegar.
        reach("conversationList", "home.card.fold.andes"); compose.onNodeWithTag("home.card.fold.andes").performClick(); compose.waitForIdle()
        assertFalse(there("company.card")); assertFalse(there("conv-Soporte credenciales")); assertTrue(there("home.card.andes"))
        tap("home.card.fold.andes"); wait("conv-Soporte credenciales")
        tap("home.card.andes"); wait("company.hero"); assertFalse("no venía de un chat", there("company.openChat")); tap("company.close"); gone("company.card"); assertTrue(there("conv-Soporte credenciales"))
        // Encima de las tarjetas, plegar o desplegar todas.
        compose.onNodeWithTag("conversationList").performScrollToIndex(0); tap("home.cards.foldAll"); gone("conv-Soporte credenciales"); assertTrue(shown("conv-").isEmpty())
        tap("home.cards.foldAll"); wait("conv-Soporte credenciales")
        assertEquals(emptyList<String>(), said())
    }

    @Test fun loQueFaltaPorLeer() {
        open()
        // «Sin leer» se prende y se apaga; lo leído se quita de la vista.
        tap("tab-UNREAD"); gone("conv-Finanzas"); assertEquals(setOf("Soporte credenciales", "Comité"), shown("conv-").toSet())
        tap("tab-UNREAD"); wait("conv-Finanzas")
        // ✓: antes de hacerlo dice qué va a marcar. Con una mención, se puede dejar esa.
        tap("read.menu"); wait("readAllButMentions"); assertTrue(there("readAll")); assertTrue(server.wrote.none { "read" in it })
        tap("readAllButMentions"); gone("count-Soporte credenciales"); assertTrue("la mención sigue", there("mentionBadge-Comité"))
        // «Deshacer» lo devuelve a donde iba.
        compose.onNodeWithText(compose.activity.getString(R.string.undo)).performClick(); wait("count-Soporte credenciales")
        assertEquals(3, server.client.state.value.data!!.conversations.first { it.id == "Soporte credenciales" }.unread)
        // Todo leído: el ✓ se va.
        tap("read.menu"); tap("readAll"); gone("read.menu"); assertFalse(there("count-Soporte credenciales") || there("mentionBadge-Comité"))
    }

    @Test fun elPerfilTraeTodoYNoApilaFichas() {
        open(); name("andes", "Soporte credenciales"); wait("company.offers")
        // De arriba abajo, en el orden del encargo.
        val order = listOf("company.hero", "show.site", "company.about", "company.offers", "company.groups", "company.also", "company.inside", "company.photos", "company.contacts", "company.people", "company.meetings", "company.tasks", "company.communities", "company.papers")
        assertTrue("la portada", there("show.cover")); assertTrue(there("show.net.linkedin") && there("show.net.instagram"))
        var before = Float.NEGATIVE_INFINITY
        for (part in order) {
            reach("company.list", part)
            // Cuánto se ha bajado manda; entre lo que se ve a la vez, su altura en la pantalla.
            val down = compose.onNodeWithTag("company.list").fetchSemanticsNode().config[SemanticsProperties.VerticalScrollAxisRange].value()
            val y = down * 1e4f + compose.onNodeWithTag(part, useUnmergedTree = true).fetchSemanticsNode().boundsInRoot.top
            assertTrue("$part no va donde debe", y > before); before = y
        }
        // Una cámara de comercio de más de 30 días pide una nueva; el portafolio no vence.
        compose.onNodeWithText(compose.activity.getString(R.string.sw_paper_old), useUnmergedTree = true).assertExists()
        // Un papel se ve aquí mismo, sea foto o PDF, y al cerrarlo no queda copia.
        tap("company.paper.existence"); wait("paperImage"); tap("paperClose"); gone("paperViewer")
        reach("company.list", "company.paper.brochure"); tap("company.paper.brochure"); wait("pdfSheet")
        val pages = compose.activity.getString(R.string.sig_page_of, 1, 2)
        compose.waitUntil(10_000) { compose.onAllNodesWithText(pages, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }; tap("pdfClose"); gone("pdfSheet")
        assertEquals(emptyList<String>(), compose.activity.cacheDir.list()!!.filter { it.startsWith("paper-") })
        // Persona ↔ empresa: se vuelve a la que ya estaba abierta.
        reach("company.list", "company.person.james"); tap("company.person.james"); wait("personOrg")
        tap("personOrg"); gone("personProfile"); assertTrue(there("company.card"))
        tap("company.close"); gone("company.card"); assertEquals(emptyList<String>(), said())
    }

    @Test fun meInteresaDejaElMensajeEscritoSinEnviarlo() {
        open(); name("andes", "Soporte credenciales"); wait("company.offers")
        fun offer() { reach("company.list", "company.offers"); compose.onAllNodesWithTag("show.offer")[0].performClick(); wait("offer.card") }
        // «Agendar»: hay dos grupos con ella, así que primero se escoge; sale la reunión de siempre.
        offer(); tap("offer.schedule"); tap("company.where.Soporte credenciales"); wait("eventDialog"); assertFalse(there("offer.card"))
        compose.onNode(hasText(compose.activity.getString(R.string.cancel)) and hasAnyAncestor(hasTestTag("eventDialog"))).performScrollTo().performClick(); gone("eventDialog"); assertEquals(emptyList<String>(), said())
        offer(); tap("offer.ask")
        compose.waitUntil(10_000) { went.isNotEmpty() }
        assertEquals("a quien atiende ventas", listOf("chat directo"), said()); gone("company.card")
        val text = Prefills.pending.value.getValue("directo"); assertTrue(text, "Valentina" in text && "Laboratorios" in text)
        assertTrue("nada se envió solo: ${server.wrote}", server.wrote.none { it.endsWith("/messages") })
    }

    /** Si la empresa no puso a nadie para eso, la pregunta va a un grupo que ya compartimos. */
    @Test fun sinQuienAtiendaVaAUnGrupo() {
        server.say["/organizations/andes/profile"] = Optional.of(TcJson.encodeToString(OrgProfileDTO.serializer(), EmpresasDemo.andes.copy(contacts = emptyList())))
        open(); name("andes", "Soporte credenciales"); wait("company.offers"); assertFalse(there("company.contacts"))
        reach("company.list", "company.offers"); compose.onAllNodesWithTag("show.offer")[1].performClick(); tap("offer.ask"); tap("company.where.Comité"); gone("company.card")
        assertEquals(listOf("chat Comité"), said()); assertTrue("Diplomas" in Prefills.pending.value.getValue("Comité"))
        assertTrue("${server.wrote}", server.wrote.isEmpty())
    }

    /** Mantener presionada una tarjeta trae solo lo que es de ella; si no hay nada que hacer con ella, no sale un menú vacío. */
    @Test fun elMenuDeUnaTarjeta() {
        open(); tap("view-tree"); wait("home.card.x")
        fun hold(id: String): List<String> {
            reach("conversationList", "home.card.$id"); compose.onNodeWithTag("home.card.$id").performTouchInput { longClick() }; compose.waitForIdle()
            return listOf("menuView", "menuNewGroup", "menuInviteCompany", "readAllButMentions", "readAll").filter { there(it) }
        }
        assertEquals(listOf("menuView", "menuNewGroup", "menuInviteCompany", "readAllButMentions", "readAll"), hold("andes")); tap("menuView"); wait("company.card"); tap("company.close"); gone("company.card")
        assertEquals(listOf("menuView"), hold("community:red")); tap("menuView"); assertEquals(listOf("comunidad red"), said())
        assertEquals("de varias: no hay perfil que abrir", listOf("readAll"), hold("shared")); tap("readAll"); gone("mentionBadge-Comité")
        assertEquals(emptyList<String>(), hold("shared")); assertFalse("ni un menú vacío", there("contextMenu"))
    }

    /** Girar el teléfono con una persona abierta sobre su empresa no pierde ninguna de las dos. */
    @Test fun loAbiertoAguantaGirar() {
        val tester = StateRestorationTester(compose)
        server.start(); tester.setContent(screen); wait("conv-Soporte credenciales")
        name("andes", "Soporte credenciales"); wait("company.hero"); reach("company.list", "company.person.james"); tap("company.person.james"); wait("personProfile")
        tester.emulateSavedInstanceStateRestore()
        wait("personProfile"); assertTrue(there("company.card"))
        tap("personOrg"); gone("personProfile"); assertTrue("la empresa sigue donde iba", there("company.person.james"))
    }

    /** Un servidor anterior no tiene perfiles: la ficha muestra lo que compartimos, sin avisos de error. */
    @Test fun sinPerfilSigueSirviendo() {
        server.say["/organizations/andes/profile"] = Optional.empty()
        open(); name("andes", "Soporte credenciales"); wait("company.groups")
        assertTrue(there("company.hero")); for (x in listOf("company.about", "company.offers", "company.photos", "company.contacts", "company.papers", "show.site")) assertFalse(x, there(x))
        reach("company.list", "company.person.vale"); compose.onNode(hasTestTag("conv-Soporte credenciales") and hasAnyAncestor(hasTestTag("company.list"))).performScrollTo().performClick(); assertEquals(listOf("chat Soporte credenciales"), said())
    }
}
