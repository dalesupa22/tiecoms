package com.tiecoms.app

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LocalRippleConfiguration
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.tiecoms.app.core.Companies
import com.tiecoms.app.core.Company
import com.tiecoms.app.ui.ConversationRow
import com.tiecoms.app.ui.IssuesFold
import com.tiecoms.app.ui.theme.TieComsTheme
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * CH125 · Tocar una fila de la lista (docs/GRUPOS.md, «Tocar una fila»): manda abrir el chat. La fila se toca entera, punto por punto, como un
 * dedo: cada toque hace UNA cosa, y solo el que cae en las letras del nombre de una empresa abre su perfil. Si algo de la fila deja de abrir el
 * chat, o si el nombre se vuelve un botón más grande que sus letras, esto se cae y muestra dónde.
 */
@OptIn(ExperimentalTestApi::class, ExperimentalComposeUiApi::class, ExperimentalMaterial3Api::class)
@RunWith(AndroidJUnit4::class)
class FilaUiTest {
    @get:Rule val compose = createComposeRule()

    /** Una fila como se pinta en algún lado de la app. */
    private data class Look(val chat: String, val brief: Boolean = false, val within: String? = null, val tasks: Boolean = false, val letters: Float = 1f, val wide: Dp = 380.dp, val holdMs: Long = 500)
    private var look by mutableStateOf(Look("Soporte credenciales"))
    /** Lo que hizo, en orden. */
    private val did = mutableListOf<String>()
    private val data = EmpresasDemo.data

    @androidx.compose.runtime.Composable
    private fun Row(l: Look, id: String = l.chat) {
        val c = EmpresasDemo.named(l.chat).let { if (l.brief) it.copy(unread = 0, unreadMentions = 0) else it }.copy(id = id)
        ConversationRow(c, data, menuOpen = false, menuItems = { emptyList() }, onDismissMenu = {}, onLongPress = { did += "menú" }, brief = l.brief, within = l.within?.let { w -> Company(data.organizations.first { it.id == w }) },
            tasks = if (l.tasks) IssuesFold(2, 1, expanded = false) { did += "tareas" } else null, onCompany = { did += it.id }) { did += "chat" }
    }
    private fun start() = compose.setContent {
        val base = LocalViewConfiguration.current
        TieComsTheme {
            // Sin la onda del toque: son miles, y habría que esperar a que cada una se apague.
            CompositionLocalProvider(LocalRippleConfiguration provides null, LocalDensity provides Density(LocalDensity.current.density, look.letters),
                LocalViewConfiguration provides object : ViewConfiguration by base { override val longPressTimeoutMillis get() = look.holdMs }) {
                key(look) { Box(Modifier.width(look.wide)) { Row(look) } }
            }
        }
    }
    private fun see(l: Look) { look = l; compose.waitForIdle(); did.clear() }
    private fun row(id: String = look.chat) = compose.onNodeWithTag("conv-$id")
    private fun done(): String { compose.waitForIdle(); return did.joinToString(" y ").ifEmpty { "nada" }.also { did.clear() } }

    /** Las letras de una empresa, en px desde la esquina de la fila: lo que mide el texto, no su caja. */
    private fun letters(co: String, id: String = look.chat): Rect {
        val node = compose.onNode(hasTestTag("name-$co") and hasAnyAncestor(hasTestTag("conv-$id")), useUnmergedTree = true).fetchSemanticsNode()
        val box = node.boundsInRoot.translate(-row(id).fetchSemanticsNode().boundsInRoot.topLeft)
        val text = mutableListOf<TextLayoutResult>().also { node.config[SemanticsActions.GetTextLayoutResult].action!!(it) }.first()
        assertTrue("el nombre ocupa más que sus letras: $box, letras ${text.getLineRight(0)}", box.width <= text.getLineRight(0) + 2)
        return box
    }
    private fun Rect.at(x: Float = .5f, y: Float = .65f) = Offset(left + width * x, top + height * y)

    /**
     * Toca toda la fila, cada [dx] × [dy] dp. [should]: qué debe hacer ese punto (px); null: justo en un borde, vale cualquiera de los dos.
     * Devuelve cuántas veces pasó cada cosa.
     */
    private fun sweep(dx: Float = 4f, dy: Float = 3f, should: (Offset) -> String?): Map<String, Int> {
        val size = row().fetchSemanticsNode().size; val px = compose.density.density
        val seen = LinkedHashMap<String, Int>(); val wrong = mutableListOf<String>(); val map = StringBuilder()
        fun steps(d: Float, end: Int) = generateSequence(d / 2 * px) { it + d * px }.takeWhile { it < end }.toList()
        for (y in steps(dy, size.height)) {
            // Un renglón de toques a la vez. Si no sale una cosa por cada uno, se repiten de a uno para saber cuál fue.
            val points = steps(dx, size.width).map { Offset(it, y) }
            row().performTouchInput { points.forEach { click(it); advanceEventTime(40) } }
            compose.waitForIdle()
            val got = if (did.size == points.size) did.toList() else points.map { p -> did.clear(); row().performTouchInput { click(p) }; done() }
            did.clear()
            points.zip(got) { p, g ->
                val want = should(p); val bad = want != null && g != want
                seen[g] = (seen[g] ?: 0) + 1
                if (bad) wrong += "(${(p.x / px).toInt()}, ${(p.y / px).toInt()}) hizo «$g» y debía «$want»"
                map.append(if (bad) '✗' else if (g == "chat") '·' else g.first())
            }
            map.append('\n')
        }
        android.util.Log.i("TieComsUiTest", "[fila] $look $seen\n$map")
        assertTrue("$look: ${wrong.size} puntos mal\n${wrong.take(12).joinToString("\n")}\n$map", wrong.isEmpty())
        return seen
    }
    /** Lo de una fila: las letras de [names] abren su empresa, menos el 30 % de arriba (pegado al título); todo lo demás, el chat. */
    private fun rule(vararg names: String): (Offset) -> String? {
        val all = names.associateWith { letters(it) }
        return { p ->
            val near = all.entries.firstOrNull { (_, r) -> p.x > r.left - 1.5f && p.x < r.right + 1.5f && p.y > r.top - 1.5f && p.y < r.bottom + 1.5f }
            if (near == null) "chat" else near.value.let { r ->
                val inside = p.x > r.left + 1.5f && p.x < r.right - 1.5f && p.y < r.bottom - 1.5f
                if (p.y < r.top + r.height * .3f - 1.5f) "chat" else if (inside && p.y > r.top + r.height * .3f + 1.5f) near.key else null
            }
        }
    }

    @Test fun cadaPuntoAbreElChatMenosLasLetras() {
        start()
        // Con contador, como la de todos los días. La empresa es una parte muy pequeña de la fila.
        val one = sweep(should = rule("andes"))
        assertTrue("las letras sí la abren: $one", (one["andes"] ?: 0) >= 40)
        assertTrue("y son pocas: $one", one.getValue("chat") > 12 * one.getValue("andes"))
        // Con dos empresas cada nombre abre la suya, y el «+» del medio, el chat.
        see(Look("Comité"))
        val two = sweep(should = rule("andes", "ros"))
        assertTrue("$two", (two["andes"] ?: 0) >= 5 && (two["ros"] ?: 0) >= 5)
        assertTrue("entre los dos nombres queda el «+»", letters("ros").left - letters("andes").right > 6 * compose.density.density)
    }

    @Test fun enCualquierLadoDondeSePinteLaFila() {
        start()
        // El de mi equipo no nombra a nadie: todo es del chat.
        see(Look("Finanzas")); assertEquals(setOf("chat"), sweep { "chat" }.keys)
        // En una comunidad, el nombre es el de ella.
        see(Look("Dudas técnicas")); assertTrue((sweep(should = rule("community:red"))["community:red"] ?: 0) > 3)
        // En un teléfono angosto el nombre se corta; se toca lo que se ve.
        see(Look("Comité", wide = 300.dp)); sweep(should = rule("andes", "ros"))
        // Con la letra grande la empresa va en su propio renglón.
        see(Look("Comité", letters = 1.7f)); assertTrue((sweep(should = rule("andes", "ros"))["ros"] ?: 0) > 3)
        // Dentro del perfil de Los Andes solo se nombra a quien más está.
        see(Look("Comité", within = "andes")); compose.onNodeWithTag("name-andes", useUnmergedTree = true).assertDoesNotExist(); sweep(should = rule("ros"))
        // El que ella no ve: el candado y «· interno» son del chat.
        see(Look("Renovación")); sweep(should = rule("andes"))
    }

    /** En un solo renglón el nombre queda en medio de todo: ahí un dedo nunca abre la empresa. */
    @Test fun enUnRenglonSiempreElChat() {
        start(); see(Look("Comité", brief = true, within = "andes"))
        compose.onNodeWithTag("name-ros", useUnmergedTree = true).assertExists()
        assertEquals(setOf("chat"), sweep { "chat" }.keys)
    }

    /** Las tareas se despliegan con su chip. A su alrededor, un dedo que casi le atina también lo toca; lo demás no cambia. */
    @Test fun elChipDeTareasNoLeQuitaMasAlChat() {
        start(); see(Look("Soporte credenciales", tasks = true))
        val chip = compose.onNodeWithTag("issuesFold-Soporte credenciales", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot.translate(-row().fetchSemanticsNode().boundsInRoot.topLeft)
        val names = rule("andes"); val around = maxOf(chip.height, chip.width, 48 * compose.density.density) / 2 + 2
        val all = sweep { p -> if (chip.deflate(1.5f).contains(p)) "tareas" else if (Rect(chip.center.x - around, chip.center.y - around, chip.center.x + around, chip.center.y + around).contains(p)) null else names(p) }
        assertTrue("$all", (all["tareas"] ?: 0) > 5 && (all["andes"] ?: 0) > 5)
    }

    /** Un dedo que se queda o que se mueve quería otra cosa. */
    @Test fun soloUnToqueCortoYQuieto() {
        start(); see(Look("Soporte credenciales", holdMs = 1_000))
        val p = letters("andes").at(); val dp = compose.density.density
        fun press(ms: Long, by: Float = 0f): String { row().performTouchInput { down(p); if (by != 0f) moveBy(Offset(by * dp, 0f)); advanceEventTime(ms); up() }; return done() }
        assertEquals("andes", press(60)); assertEquals("andes", press(330))
        assertEquals("un toque lento abre el chat", "chat", press(430)); assertEquals("chat", press(800))
        assertEquals("andes", press(60, by = 5f)); assertEquals("uno que se corre abre el chat", "chat", press(60, by = 12f))
        assertEquals("también si vuelve a donde empezó", "chat", run { row().performTouchInput { down(p); moveBy(Offset(12 * dp, 0f)); moveBy(Offset(-12 * dp, 0f)); up() }; done() })
        // Mantener presionado abre el menú de la fila, también sobre las letras, y no hace nada más al soltar.
        assertEquals("menú", run { row().performTouchInput { longClick(p, 1_200) }; done() })
        // Con dos dedos no se abre un perfil.
        assertTrue(run { row().performTouchInput { down(0, p); down(1, p + Offset(80 * dp, 0f)); up(1); up(0) }; done() } != "andes")
        // Salirse de la fila antes de soltar no abre nada.
        assertEquals("nada", run { row().performTouchInput { down(p); moveBy(Offset(0f, 300 * dp)); up() }; done() })
    }

    /** TalkBack, el teclado y el control por interruptores: la fila abre el chat y cada empresa es una acción aparte. */
    @Test fun sinDedoAbreElChatYCadaEmpresaEsUnaAccion() {
        start(); see(Look("Comité"))
        row().performTouchInput { click(letters("andes").at()) }; assertEquals("andes", done())
        // No hereda el toque anterior.
        row().performSemanticsAction(SemanticsActions.OnClick); assertEquals("chat", done())
        val node = row().fetchSemanticsNode().config
        val said = node[SemanticsProperties.ContentDescription].joinToString()
        assertTrue(said, "Comité" in said && "Universidad de los Andes" in said && "Universidad del Rosario" in said)
        val actions = node[SemanticsActions.CustomActions]
        assertEquals(listOf("andes", "ros").map { id -> Company(data.organizations.first { it.id == id }).viewLabel }, actions.map { it.label })
        assertTrue(actions.map { it.label }.all { l -> listOf("Andes", "Rosario").any { it in l } })
        for ((a, co) in actions.zip(listOf("andes", "ros"))) { compose.runOnUiThread { a.action() }; assertEquals(co, done()) }
        InstrumentationRegistry.getInstrumentation().setInTouchMode(false)
        try { row().requestFocus(); row().performKeyInput { pressKey(Key.Enter) }; assertEquals("chat", done()) } finally { InstrumentationRegistry.getInstrumentation().setInTouchMode(true) }
    }

    /** Deslizar empezando en las letras mueve la lista. Detenerla con un toque tampoco abre nada. */
    @Test fun deslizarDesdeLasLetrasMueveLaLista() {
        val list = LazyListState()
        compose.setContent { TieComsTheme { LazyColumn(Modifier.fillMaxSize(), list) { items(60) { i -> Row(Look("Soporte credenciales"), id = "c$i") } } } }
        val p = letters("andes", "c5").at()
        row("c5").performTouchInput { swipe(p, p - Offset(0f, 200 * compose.density.density), 120) }
        assertEquals("nada", done()); assertTrue("se movió", list.firstVisibleItemIndex > 0)
        val still = list.firstVisibleItemIndex + 3; val q = letters("andes", "c$still").at()
        row("c$still").performTouchInput { click(q) }; assertEquals("andes", done())
    }

    /** La regla no depende de que el nombre se escriba corto o completo. */
    @Test fun elNombreCortoEsElQueSeVe() {
        start(); assertEquals("U. de los Andes", Companies.short("Universidad de los Andes"))
        compose.onNodeWithTag("name-andes", useUnmergedTree = true).assertTextEquals("U. de los Andes")
    }
}
