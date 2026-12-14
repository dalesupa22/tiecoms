package com.tiecoms.app

import android.Manifest
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.rule.GrantPermissionRule
import com.tiecoms.app.core.*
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
        val text = when (seq) { 80L -> "$https?m=2"; 3L -> old; else -> "Test message $seq" }
        val topic = when (seq) { 2L, 3L, 55L -> "a"; 75L -> "b"; else -> null }
        MessageDTO(id = "qa-$seq", conversationId = "link-qa", seq = seq, authorId = "peer", body = text,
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

    @Test fun appLinkAndChatLinksKeepTheExactMessageAndCopyPublicHttps() {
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
                    fun open(url: String) = ctx.startActivity(Intent(intent).setData(Uri.parse(url)))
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
            } finally {
                runBlocking { client.logout() }
                client.close()
            }
        }
    }
}
