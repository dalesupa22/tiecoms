package com.tiecoms.app

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.height
import androidx.compose.ui.unit.width
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.tiecoms.app.ui.AuthorHeader
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** CH125 · Encima de cada mensaje van el nombre, la institución y el rol: los tres, quepan o no en el mismo renglón. */
@RunWith(AndroidJUnit4::class)
class RolUiTest {
    @get:Rule val compose = createComposeRule()

    @Test fun elRolNuncaTapaLaInstitucion() {
        var wide by mutableStateOf(330.dp); var scale by mutableFloatStateOf(1f); var role by mutableStateOf<String?>("Experto en firma digital")
        val taps = mutableListOf<String>()
        compose.setContent {
            MaterialTheme {
                CompositionLocalProvider(LocalDensity provides Density(LocalDensity.current.density, scale)) {
                    Box(Modifier.width(wide)) {
                        AuthorHeader("James Orozco", "Universidad de los Andes", role, Color.Black, Modifier.testTag("header"), nameModifier = Modifier.testTag("name"),
                            orgModifier = Modifier.testTag("org"), roleModifier = Modifier.testTag("role"), onOrg = { taps += "andes" })
                    }
                }
            }
        }
        fun box(tag: String) = compose.onNodeWithTag(tag, useUnmergedTree = true).getUnclippedBoundsInRoot()
        fun show(w: Dp, s: Float, r: String?): Dp { wide = w; scale = s; role = r; compose.waitForIdle(); return box("header").height }
        for (w in listOf(420.dp, 330.dp, 250.dp, 150.dp)) for (s in listOf(1f, 1.3f, 2f)) {
            show(w, s, "Experto en firma digital")
            for (tag in listOf("name", "org", "role")) {
                compose.onNodeWithTag(tag, useUnmergedTree = true).assertIsDisplayed()
                val b = box(tag)
                assertTrue("$tag a $w con letra $s: ${b.width}", b.width >= 40.dp && b.right <= w + 1.dp)
            }
        }
        compose.onNodeWithTag("org", useUnmergedTree = true).assertTextEquals("U. de los Andes")

        // En un renglón si caben; si no, la institución y el rol bajan juntos; con la letra muy grande, cada uno al suyo.
        val one = show(330.dp, 1f, "TI"); assertEquals(box("name").top.value, box("org").top.value, 6f)
        val two = show(280.dp, 1f, "Experto en firma digital"); assertTrue("$one → $two", two > one + 10.dp)
        assertTrue("la institución baja con el rol", box("org").top > box("name").top + 8.dp && kotlin.math.abs((box("org").top - box("role").top).value) < 6f)
        assertEquals("uno larguísimo se corta en el segundo", two.value, show(280.dp, 1f, "Rol largo ".repeat(4).trim()).value, 1.5f)
        show(280.dp, 2f, "Experto en firma digital"); assertTrue("tres renglones", box("role").top > box("org").top + 12.dp)
        // Sin rol, en uno: nombre e institución.
        assertTrue(show(200.dp, 1f, null) < one + 6.dp)

        compose.onNodeWithTag("org", useUnmergedTree = true).performClick()
        assertEquals("tocar la institución abre su perfil", listOf("andes"), taps)
    }
}
