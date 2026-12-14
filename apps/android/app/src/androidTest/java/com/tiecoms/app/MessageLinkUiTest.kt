package com.tiecoms.app

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.ContactsContract
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.rule.GrantPermissionRule
import com.tiecoms.app.core.*
import com.tiecoms.app.ui.ContactAction
import org.junit.Assert.assertEquals
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** En emulador aislado, con sesión local y sin verificar el dominio del APK de depuración. */
@RunWith(AndroidJUnit4::class)
class MessageLinkUiTest {
    @get:Rule val compose = createEmptyComposeRule()
    @get:Rule val notifications: GrantPermissionRule =
        if (Build.VERSION.SDK_INT >= 33) GrantPermissionRule.grant(Manifest.permission.POST_NOTIFICATIONS) else GrantPermissionRule.grant()

    private val https = "https://app.chaggu.com/c/link-qa"
    private val old = "tauri://localhost/c/link-qa?m=75"
    private val messages = (1L..80L).map { seq ->
        val text = when (seq) {
            80L -> "$https?m=2"
            79L -> "Escríbeme a *ana+ventas@example.test*."
            78L -> "@QA llama al 300 123 4567."
            77L -> "El alterno es +1 (202) 555-0142."
            3L -> old
            else -> "Test message $seq"
        }
        val topic = when (seq) { 2L, 3L, 55L -> "a"; 75L -> "b"; else -> null }
        MessageDTO(id = "qa-$seq", conversationId = "link-qa", seq = seq, authorId = if (seq == 79L) "me" else "peer", body = text,
            mentions = if (seq == 78L) listOf(MentionDTO("me", 0, 3)) else emptyList(),
            topicId = topic, createdAt = "2026-09-28T10:00:00Z")
    }

    private val fixture = object : Dispatcher() {
        override fun dispatch(request: RecordedRequest): MockResponse {
            val url = request.requestUrl!!
            val body = when (url.encodedPath) {
                "$AUTH_BASE_PATH/login" -> """{"accessToken":"local","accessExpiresAt":"2099-01-01T00:00:00Z","refreshToken":"local","sessionId":"local","user":{"id":"me","name":"QA"}}"""
                "/api/v1/bootstrap" -> """{"me":{"id":"me","name":"QA"},"people":[{"id":"peer","name":"Local QA"}],"conversations":[{"id":"link-qa","kind":"group","name":"Links QA","memberIds":["me","peer"],"lastMessageSeq":80,"lastReadSeq":80,"canPost":true}]}"""
                "/api/v1/conversations/link-qa/messages" -> {
                    val before = url.queryParameter("before")?.toLong() ?: 81L
                    val page = messages.filter { it.seq < before }.takeLast(50)
                    TcJson.encodeToString(MessagesPage.serializer(), MessagesPage(page, page.first().seq > 1, 0))
                }
                "/api/v1/conversations/link-qa/pins" -> """{"messageIds":[]}"""
                "/api/v1/conversations/link-qa/topics" -> """{"topics":[{"id":"a","name":"Alpha"},{"id":"b","name":"Beta"}]}"""
                "/api/v1/blocks" -> """{"userIds":[]}"""
                "/api/v1/issues" -> """{"issues":[]}"""
                "/api/v1/issues/qa-1" -> """{"issue":{"id":"qa-1","title":"Local task 1","conversationId":"link-qa"}}"""
                "/api/v1/issues/qa-2" -> """{"issue":{"id":"qa-2","title":"Local task 2"}}"""
                "/api/v1/calendar/events" -> """{"events":[]}"""
                else -> return MockResponse().setResponseCode(404).setBody("{}")
            }
            return MockResponse().setBody(body)
        }
    }

    private fun visible(seq: Int) {
        compose.waitUntil(10_000) { runCatching { compose.onNodeWithTag("msg-$seq").assertIsDisplayed() }.isSuccess }
    }

    @Test fun contactsOfferDraftsAndUseNormalizedDestinationsWithoutSending() {
        val phone = MessageContacts.find("+57 300 123 4567").single()
        val mail = MessageContacts.find("ana+ventas@example.test").single()
        fun check(action: ContactAction, data: MessageContacts.Contact, verb: String, uri: String) {
            val intent = action.intent(data)
            assertEquals(verb, intent.action)
            assertEquals(uri, intent.dataString)
        }
        check(ContactAction.DIAL, phone, Intent.ACTION_DIAL, "tel:+573001234567")
        check(ContactAction.SMS, phone, Intent.ACTION_SENDTO, "smsto:+573001234567")
        check(ContactAction.WHATSAPP, phone, Intent.ACTION_VIEW, "https://wa.me/573001234567")
        check(ContactAction.EMAIL, mail, Intent.ACTION_SENDTO, "mailto:ana%2Bventas@example.test")
        assertEquals(Intent.ACTION_INSERT, ContactAction.SAVE.intent(mail).action)
        assertEquals(mail.value, ContactAction.SAVE.intent(mail).getStringExtra(ContactsContract.Intents.Insert.EMAIL))
        assertEquals(phone.value, ContactAction.SAVE.intent(phone).getStringExtra(ContactsContract.Intents.Insert.PHONE))
    }

    private fun checkContact(seq: Int, label: String, copied: String, phone: Boolean) {
        val bubble = compose.onNodeWithTag("body-$seq", useUnmergedTree = true)
        val layouts = mutableListOf<TextLayoutResult>()
        bubble.performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
        val layout = layouts.single()
        val start = layout.layoutInput.text.text.indexOf(label)
        check(start >= 0)
        val hit = layout.getBoundingBox(start + 2).center
        bubble.performTouchInput { click(hit) }
        val copy = compose.onNodeWithTag("contact-copy")
        compose.waitUntil(5_000) { runCatching { copy.assertIsDisplayed() }.isSuccess }
        compose.onNodeWithText(copied).assertIsDisplayed()
        compose.onNodeWithTag("contact-SAVE").assertIsDisplayed()
        if (phone) {
            for (key in listOf("DIAL", "WHATSAPP", "SMS")) compose.onNodeWithTag("contact-$key").assertIsDisplayed()
            compose.onNodeWithTag("contact-EMAIL").assertDoesNotExist()
        } else {
            compose.onNodeWithTag("contact-EMAIL").assertIsDisplayed()
            compose.onNodeWithTag("contact-DIAL").assertDoesNotExist()
        }
        if (InstrumentationRegistry.getArguments().getString("captureContacts") == "true") {
            // Android 13+ tapa la parte inferior de la pantalla con la vista previa de la copia anterior.
            if (!phone && Build.VERSION.SDK_INT >= 33) android.os.SystemClock.sleep(7000)
            shot("contact-$seq")
        }
        copy.performClick()
        val input = compose.onNodeWithTag("composer")
        input.performSemanticsAction(SemanticsActions.PasteText)
        input.assertTextContains(copied)
        input.performTextClearance()
    }

    @Test fun copyPhoneAndEmailFromReceivedAndSentMessages() = withChat {
        if (InstrumentationRegistry.getArguments().getString("captureContacts") == "true") shot("contacts-in-chat")
        checkContact(78, "300 123 4567", "+573001234567", phone = true)
        checkContact(79, "ana+ventas@example.test", "ana+ventas@example.test", phone = false)
    }

    @Test fun appLinkAndChatLinksKeepTheExactMessageAndCopyPublicHttps() = withChat { open ->
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        compose.onNodeWithText("$https?m=2", useUnmergedTree = true).performTouchInput { click() }
        visible(2)
        compose.onNodeWithTag("topic-Alpha").assertIsSelected()
        compose.onNodeWithText(old, useUnmergedTree = true).performTouchInput { click() }
        visible(75)
        compose.onNodeWithTag("topic-Beta").assertIsSelected()
        compose.onNodeWithText("Test message 75", useUnmergedTree = true).performTouchInput { longClick() }
        compose.onNodeWithText(ctx.getString(R.string.menu_copy_link)).performScrollTo().performClick()
        val input = compose.onNodeWithTag("composer")
        input.performClick().performSemanticsAction(SemanticsActions.PasteText)
        input.assertTextContains("$https?m=75")

        // Enlaces entrantes con la misma actividad abierta.
        open("$https?m=45")
        visible(45)
        compose.onNodeWithTag("topicAll").assertIsSelected()
        for ((n, url) in listOf("$https?issue=qa-1", "${DeepLinks.APP_URL}/asuntos?issue=qa-2").withIndex()) {
            open(url)
            compose.waitUntil(10_000) {
                runCatching { compose.onNodeWithText("Local task ${n + 1}").assertIsDisplayed() }.isSuccess
            }
        }
    }

    private fun withChat(block: (open: (String) -> Unit) -> Unit) {
        val ins = InstrumentationRegistry.getInstrumentation()
        val ctx = ins.targetContext
        val container = ctx.container
        MockWebServer().use { server ->
            server.dispatcher = fixture
            server.start()
            val api = server.url("/").toString()
            ins.runOnMainSync { container.setDebugApiUrl(api) }
            val client = container.client.value
            runBlocking {
                withTimeout(10_000) { client.state.first { it.status == SessionStatus.ANONYMOUS } }
                client.login("qa@example.test", "local")
            }
            val intent = Intent(Intent.ACTION_VIEW, Uri.parse("$https?m=55"), ctx, MainActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            try {
                ActivityScenario.launch<MainActivity>(intent).use {
                    visible(55)
                    compose.waitUntil(10_000) { container.splashMode.value == null }
                    compose.onNodeWithTag("topic-Alpha").assertIsSelected()
                    compose.onNodeWithTag("topicAll").performClick().assertIsSelected()
                    compose.onNodeWithTag("messages").performScrollToIndex(0)
                    visible(80)
                    block { url -> ctx.startActivity(Intent(intent).setData(Uri.parse(url))) }
                }
            } finally {
                runBlocking { client.logout() }
                client.close()
            }
        }
    }
}
