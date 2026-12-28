package com.tiecoms.app

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.tiecoms.app.core.*
import com.tiecoms.app.platform.Perf
import com.tiecoms.app.ui.*
import com.tiecoms.app.ui.theme.TieComsTheme
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * CH125 · Con 700 grupos, 120 empresas y 1.500 personas la lista no se traba: un mensaje pinta la fila de su chat y no todas, y armarla cabe
 * entre dos cuadros. Las cifras quedan en logcat (TcGrupos).
 */
@RunWith(AndroidJUnit4::class)
class MuchosGruposUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val server = EmpresasServer(crowd())
    private val settings get() = compose.activity.container.settings
    private lateinit var before: Triple<String, String, Set<String>>

    @Before fun fresh() { before = Triple(settings.groupsView, settings.homeTab, settings.collapsed); settings.homeTab = "ALL"; settings.collapsed = emptySet() }
    @After fun close() { Perf.countCompositions = false; before.let { (view, tab, folds) -> settings.groupsView = view; settings.homeTab = tab; settings.collapsed = folds }; server.stop() }

    private fun crowd(): BootstrapDTO {
        val firms = 120
        val orgs = listOf(OrganizationDTO(id = "x", name = "Xertify", myRole = "owner")) + (0 until firms).map { OrganizationDTO(id = "o$it", name = "Universidad número $it", colorBg = "#cfe3f7", colorFg = "#12304a") }
        val people = listOf(PersonDTO(id = "danny", name = "Danny Demo", orgId = "x")) + (0 until 1500).map { PersonDTO(id = "p$it", name = "Persona $it Apellido", orgId = "o${it % firms}") }
        val spaces = (0 until firms).map { WorkspaceDTO(id = "w$it", name = "Espacio $it", owningOrgId = "x", organizationIds = listOf("x", "o$it"), memberIds = listOf("danny") + (0 until 8).map { k -> "p${it + firms * k}" }, myRole = "owner") }
        val chats = (0 until 700).map { i ->
            val o = i % firms
            val who = listOf("danny") + (0..i % 6).map { k -> "p${o + firms * k}" } + (if (i % 7 == 0) listOf("p${(o + 1) % firms}") else emptyList())
            ConversationDTO(id = "g$i", workspaceId = "w$o", name = "Grupo $i", memberIds = who, lastMessageSeq = 9, lastReadSeq = 9, canPost = true,
                lastMessageAt = "2026-12-%02dT%02d:%02d:00Z".format(22 - i % 20, i % 24, i % 60), lastHumanPreview = LastHumanPreviewDTO(authorId = who[1], body = "Ya quedó cargado el listado"))
        }
        return BootstrapDTO(me = UserDTO(id = "danny", name = "Danny Demo", primaryOrgId = "x"), organizations = orgs, people = people, workspaces = spaces, conversations = chats)
    }

    private fun open(view: String) {
        settings.groupsView = view; server.start()
        compose.setContent {
            CompositionLocalProvider(LocalClient provides server.client, LocalContainer provides compose.activity.container) {
                val desk = rememberCompanyDesk(CardsNav(chat = {}, details = {}, community = {}))
                CompositionLocalProvider(LocalCompanyDesk provides desk) {
                    TieComsTheme { GroupsScreen(null, {}, {}, {}, {}, {}, { _, _ -> }, {}, {}, QuickNav({}, {}, {}, {})) }
                }
            }
        }
        compose.waitUntil(20_000) { rows().isNotEmpty() }
        // Que terminen las cargas del arranque antes de contar.
        Thread.sleep(1_500); compose.waitForIdle()
    }
    private fun rows() = compose.onAllNodes(SemanticsMatcher("filas") { it.config.getOrNull(SemanticsProperties.TestTag)?.startsWith("conv-g") == true }).fetchSemanticsNodes().map { it.config[SemanticsProperties.TestTag].removePrefix("conv-") }

    private var minute = 10
    private fun message(chat: String, seq: Long) = server.client.debugSocketEvent("conv.event", buildJsonObject {
        put("conversationId", chat); put("eventSeq", seq); put("type", "message.created")
        put("message", buildJsonObject { put("id", "$chat-$seq"); put("conversationId", chat); put("seq", seq); put("authorId", "p1"); put("body", "Nuevo $seq"); put("kind", "text"); put("createdAt", "2026-12-23T11:%02d:00Z".format(minute++)) })
    })
    private fun counting(what: String, block: () -> Unit): Map<String, Int> {
        compose.waitForIdle(); Perf.resetCompositions(); Perf.countCompositions = true
        block(); Thread.sleep(600); compose.waitForIdle(); Perf.countCompositions = false
        return Perf.compositionCounts().also { android.util.Log.i("TcGrupos", "$what $it, a la vista ${rows().size}") }
    }

    @Test fun unMensajePintaSuFilaYNoTodas() {
        open("list")
        val seen = rows(); assertTrue("se ven varias: $seen", seen.size >= 6)
        val typing = counting("escribiendo") { server.client.debugSocketEvent("typing", buildJsonObject { put("conversationId", seen[3]); put("userId", "p1") }) }
        assertEquals("«escribiendo» no toca la lista: $typing", 0, typing["row"] ?: 0)
        // A uno que ya se ve: cambia y sube. A uno de muy abajo: aparece arriba. Los demás solo se corren.
        for ((what, chat) in listOf("uno que se ve" to seen[3], "uno de abajo" to "g679")) {
            val n = counting(what) { message(chat, 10) }
            assertEquals("ya está arriba", chat, rows().first())
            assertTrue("$what: ${n["row"]} filas pintadas de ${seen.size} a la vista", (n["row"] ?: 0) in 1..3)
        }
    }

    @Test fun enPorEmpresaTampoco() {
        open("tree")
        val seen = rows(); assertTrue("se ven varias: $seen", seen.size >= 4)
        val n = counting("tarjetas") { message(seen[1], 10) }
        assertTrue("${n["row"]} filas pintadas de ${seen.size} a la vista", (n["row"] ?: 0) in 1..3)
        assertTrue("${n["card"]} encabezados pintados", (n["card"] ?: 0) <= 1)
    }

    /** Lo que se rehace con cada mensaje, medido en el teléfono. Holgado: solo avisa si algo se vuelve cuadrático. */
    @Test fun armarLaListaEsRapido() {
        val d = crowd(); val title: (ConversationDTO) -> String = { it.name.orEmpty() }
        val people = GroupsHome.people(d); var home: GroupsHome? = null
        fun ms(block: () -> Unit): Double { repeat(15) { block() }; return (1..15).map { val t = System.nanoTime(); block(); (System.nanoTime() - t) / 1e6 }.sorted()[7] }
        lateinit var rows: List<GroupRow>
        val list = ms { rows = GroupsHome.rows(d, title) }
        val lines = ms { GroupLine.recent(rows, emptyList(), emptyList(), emptyMap(), emptySet()) }
        val cards = ms { home = GroupsHome.build(d, rows, people, home); home!!.cards().map { CardPart.of(it, emptyMap(), emptySet()) } }
        val gente = ms { GroupsHome.people(d) }
        android.util.Log.i("TcGrupos", "armar: filas %.1f ms, renglones %.1f ms, tarjetas %.1f ms, gente %.1f ms".format(list, lines, cards, gente))
        assertEquals(700, rows.size); assertTrue("filas $list ms, renglones $lines ms, tarjetas $cards ms", list + lines < 60 && list + cards < 80)
    }
}
