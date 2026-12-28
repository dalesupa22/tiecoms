package com.tiecoms.app

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.tiecoms.app.core.*
import com.tiecoms.app.ui.ConversationRow
import com.tiecoms.app.ui.theme.SideDark
import com.tiecoms.app.ui.theme.SideLight
import com.tiecoms.app.ui.theme.TieComsTheme
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * 1.7.1: en las filas, arriba solo el grupo o la persona y abajo, pequeña y gris, la empresa (sin repetirla);
 * el sidechat va en verde azulado (#1F7A74 sobre #E0F2EF; oscuro #7FD3CA sobre #16312E) y dice de qué grupo salió (CH125).
 */
@RunWith(AndroidJUnit4::class)
class NamesSideUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

    private val data = BootstrapDTO(
        me = UserDTO(id = "me", name = "Yo", primaryOrgId = "o-me"),
        organizations = listOf(OrganizationDTO(id = "o-me", name = "Xertify", myRole = "owner"), OrganizationDTO(id = "o-acme", name = "Acme")),
        workspaces = listOf(WorkspaceDTO(id = "w-rel", name = "Acme", owningOrgId = "o-me", organizationIds = listOf("o-me", "o-acme")),
            WorkspaceDTO(id = "w-home", name = "Xertify", owningOrgId = "o-me", organizationIds = listOf("o-me"), isOrgHome = true)),
        people = listOf(PersonDTO(id = "me", name = "Yo", orgId = "o-me"), PersonDTO(id = "ana", name = "Ana Acme", orgId = "o-acme")),
        conversations = listOf(
            ConversationDTO(id = "g1", workspaceId = "w-rel", kind = "group", name = "Mentorías", memberIds = listOf("me", "ana")),
            ConversationDTO(id = "g2", workspaceId = "w-home", kind = "group", name = "Xertify - Xertiflow", memberIds = listOf("me")),
            ConversationDTO(id = "d1", kind = "direct", memberIds = listOf("me", "ana")),
            ConversationDTO(id = "s1", kind = "multi", name = "Sidechat · Duda", parentId = "g1", deriveKind = "side", memberIds = listOf("me", "ana")),
        ),
    )

    private fun rows(dark: Boolean) {
        compose.setContent {
            TieComsTheme(dark = dark) {
                Column {
                    data.conversations.forEach { c ->
                        ConversationRow(c, data, menuOpen = false, menuItems = { emptyList() }, onDismissMenu = {}, onLongPress = {}, onIssues = {}) {}
                    }
                }
            }
        }
        compose.waitForIdle()
    }

    @Test fun companyGoesBelowTheNameAndSidechatIsTeal() {
        rows(dark = false)
        fun company(id: String) = compose.onNode(hasTestTag("name-o-acme") and hasAnyAncestor(hasTestTag("company-$id")), useUnmergedTree = true)
        company("g1").assertTextEquals("Acme")
        compose.onNodeWithText("Mentorías", useUnmergedTree = true).assertExists()
        assertTrue("Sin «Empresa · Grupo» en la línea principal", compose.onAllNodesWithText("·", substring = true, useUnmergedTree = true)
            .fetchSemanticsNodes().none { n -> n.config.toString().contains("Mentorías") })
        compose.onNodeWithTag("company-g2", useUnmergedTree = true).assertDoesNotExist()    // CH125: el de mi equipo no nombra a nadie
        company("d1").assertTextEquals("Acme")                                              // 1:1 → empresa de la otra persona
        compose.onNodeWithTag("company-s1", useUnmergedTree = true).assertDoesNotExist()
        compose.onNodeWithTag("sideTag-s1", useUnmergedTree = true).assertTextContains("Mentorías", substring = true) // de qué grupo salió
        assertFace(SideLight.bg.toArgb())
    }

    @Test fun sidechatBadgeDark() {
        rows(dark = true)
        assertFace(SideDark.bg.toArgb())
    }

    /** El color va en su cara, a la izquierda de la fila. */
    private fun assertFace(expected: Int) {
        val img = compose.onNodeWithTag("conv-s1").captureToImage()
        val px = img.asAndroidBitmap().getPixel((19 * compose.density.density).toInt(), img.height / 2)
        assertEquals("Fondo de la cara %08X".format(px), expected, px)
    }
}
