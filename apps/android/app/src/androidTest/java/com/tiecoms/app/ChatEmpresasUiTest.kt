package com.tiecoms.app

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.tiecoms.app.core.*
import com.tiecoms.app.ui.*
import com.tiecoms.app.ui.theme.TieComsTheme
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.util.Optional
import java.util.concurrent.CopyOnWriteArrayList

/**
 * CH125 · Dentro de un chat: encima de cada mensaje van el nombre, la institución y el rol, y cada uno abre lo suyo; un alias no es nadie. En el
 * encabezado y en la info, con quién es. Servidor en el mismo proceso ([EmpresasServer]).
 */
@OptIn(ExperimentalTestApi::class)
@RunWith(AndroidJUnit4::class)
class ChatEmpresasUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val server = EmpresasServer(EmpresasDemo.data.copy(conversations = EmpresasDemo.chats.map { if (it.id == "Comité") it.copy(lastMessageSeq = 6, lastReadSeq = 6, unread = 0, unreadMentions = 0, memberTags = mapOf("james" to "Soporte 24/7"), anonAllowed = true) else it }))
    private val went = CopyOnWriteArrayList<String>()
    private var info by mutableStateOf(false)
    @After fun close() = server.stop()

    private fun message(seq: Long, who: String, text: String, anon: AnonAliasDTO? = null) =
        MessageDTO(id = "m$seq", conversationId = "Comité", seq = seq, authorId = if (anon != null) Alias.USER_ID else who, body = text, createdAt = "2026-12-21T15:0$seq:00Z", anon = anon)
    private val wolf = AnonAliasDTO("k1", "Lobo coral", "Coral wolf", "🐺", "#C2410C")
    private val fox = AnonAliasDTO("k2", "Zorro azul", "Blue fox", "🦊", "#1D4ED8")

    private fun open() {
        val all = listOf(message(1, "james", "Va la primera parte"), message(2, "camila", "Yo la reviso"), message(3, "ana", "Gracias"), message(4, "", "No estoy de acuerdo", wolf), message(5, "", "Yo tampoco", wolf), message(6, "", "Yo sí", fox))
        server.say["/conversations/Comité/messages"] = Optional.of(TcJson.encodeToString(MessagesPage.serializer(), MessagesPage(all, false, 0)))
        server.start()
        compose.setContent {
            CompositionLocalProvider(LocalClient provides server.client, LocalContainer provides compose.activity.container) {
                val desk = rememberCompanyDesk(CardsNav(chat = { went += "chat $it" }))
                CompositionLocalProvider(LocalCompanyDesk provides desk) {
                    TieComsTheme {
                        if (info) DetailsScreen("Comité", onBack = {}, onOpenIssue = {}, onOpenEvent = {}, onOpenConversation = { went += "chat $it" })
                        else ConversationScreen("Comité", onBack = {}, onDetails = { went += "info" }, onOpenConversation = { c, _ -> went += "chat $c" }, onOpenIssue = {}, onOpenEvent = {}, onTrazo = {})
                        CompanyDeskHost(desk)
                    }
                }
            }
        }
    }
    private fun there(tag: String) = compose.onAllNodesWithTag(tag, useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty()
    private fun wait(tag: String) = compose.waitUntil(15_000) { there(tag) }
    private fun gone(tag: String) = compose.waitUntil(10_000) { !there(tag) }
    private fun node(tag: String) = compose.onNodeWithTag(tag, useUnmergedTree = true)
    private fun isCompany(name: String) { wait("company.hero"); compose.onNodeWithTag("company.hero").assert(hasContentDescription(name, substring = true)) }
    private fun shut() { compose.onNodeWithTag("company.close").performClick(); gone("company.card") }

    @Test fun nombreInstitucionYRolJuntoACadaMensaje() {
        open(); wait("msg-6")
        // Los tres, siempre: el rol que le pusieron, y a quien no tiene, nada inventado.
        node("author-1").assertTextEquals("James Orozco"); node("org-1").assertTextEquals("U. de los Andes"); node("role-1").assert(hasText("Soporte 24/7") or hasAnyDescendant(hasText("Soporte 24/7")))
        node("author-2").assertTextEquals("Camila Ruiz"); node("org-2").assertTextEquals("U. del Rosario")
        node("author-3").assertTextEquals("Ana Márquez"); node("org-3").assertTextEquals("Xertify")
        // La institución abre su perfil, y el nombre o la foto, la ficha de la persona. Aquí adentro «Abrir chat» sobra.
        node("org-1").performScrollTo().performClick(); isCompany("Universidad de los Andes"); assertFalse(there("company.openChat")); shut()
        node("author-1").performScrollTo().performClick(); wait("personOrg"); compose.onNodeWithTag("personOrg").performClick(); isCompany("Universidad de los Andes")
        assertTrue("queda sobre la persona", there("personProfile")); shut()
        assertEquals(emptyList<String>(), went.toList())
    }

    @Test fun unAliasNoEsNadie() {
        open(); wait("msg-6")
        val english = java.util.Locale.getDefault().language != "es"
        node("author-4").assertTextEquals(if (english) "Coral wolf" else "Lobo coral"); node("author-6").assertTextEquals(if (english) "Blue fox" else "Zorro azul")
        assertFalse("el mismo alias seguido no repite su nombre", there("author-5"))
        val tag = compose.activity.getString(R.string.anon_tag)
        for (s in listOf(4, 6)) {
            node("role-$s").assert(hasText(tag) or hasAnyDescendant(hasText(tag))); assertFalse("sin institución", there("org-$s"))
            node("author-$s").assertHasNoClickAction(); node("avatar-$s").assertHasNoClickAction()
            node("author-$s").performTouchInput { click() }; node("avatar-$s").performTouchInput { click() }; compose.waitForIdle()
        }
        assertFalse(there("personProfile") || there("company.card")); assertEquals(emptyList<String>(), went.toList())
    }

    @Test fun conQuienEsEnElEncabezadoYEnLaInfo() {
        open(); wait("header-company-andes")
        node("header-company-ros").performClick(); isCompany("Universidad del Rosario"); assertFalse(there("company.openChat")); shut()
        compose.onNodeWithTag("details").performClick(); assertEquals(listOf("info"), went.toList())
        info = true; wait("details-company-andes")
        compose.onNodeWithTag("details-company-andes").performClick(); isCompany("Universidad de los Andes"); shut()
        // Los participantes, por empresa. Su encabezado abre el perfil; cada persona, su ficha.
        for ((org, who) in listOf("x" to "danny", "andes" to "james", "ros" to "camila")) { compose.onNodeWithTag("participants").performScrollToNode(hasTestTag("members-$org")); compose.onNodeWithTag("participants").performScrollToNode(hasTestTag("person-$who")) }
        compose.onNodeWithTag("participants").performScrollToNode(hasTestTag("members-ros")); compose.onNodeWithTag("members-ros").performClick(); isCompany("Universidad del Rosario"); shut()
        compose.onNodeWithTag("participants").performScrollToNode(hasTestTag("person-james")); compose.onNodeWithTag("person-james").performClick(); wait("personProfile")
    }
}
