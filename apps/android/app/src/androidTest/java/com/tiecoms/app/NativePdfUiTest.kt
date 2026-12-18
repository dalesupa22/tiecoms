package com.tiecoms.app

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.TextButton
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.tiecoms.app.core.*
import com.tiecoms.app.ui.*
import com.tiecoms.app.ui.theme.TieComsTheme
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okio.Buffer
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/** Visor nativo con datos sintéticos. El enlace de almacenamiento también se intercepta dentro del emulador. */
@RunWith(AndroidJUnit4::class)
class NativePdfUiTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val ins = InstrumentationRegistry.getInstrumentation()
    private val server = MockWebServer()
    private lateinit var client: TieComsClient
    private val attachment = AttachmentDTO("a1", "Acta.pdf", "application/octet-stream", url = "/api/v1/attachments/a1")
    private val downloads = CopyOnWriteArrayList<RecordedRequest>()
    private val storage = CopyOnWriteArrayList<Request>()
    @Volatile private var revoked = false

    @Before fun setUp() {
        val pdf = PdfFixture.write(File(ins.targetContext.cacheDir, "fixture.pdf"), listOf(0, 90, 0, 0)).readBytes()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                val body = when (path) {
                    "$AUTH_BASE_PATH/login" -> """{"accessToken":"fixture","accessExpiresAt":"2099-01-01T00:00:00Z","refreshToken":"test","sessionId":"test","user":{"id":"test","name":"QA"}}"""
                    "/api/v1/bootstrap" -> """{"me":{"id":"test","name":"QA"},"people":[],"conversations":[]}"""
                    "/api/v1/attachments/a1", "/api/v1/mail/shared/mail/attachments/file",
                    "/api/v1/whatsapp/media/fixture-a/123%3A7%40lid/m1" -> {
                        downloads += request
                        if (revoked) return MockResponse().setResponseCode(403)
                        return MockResponse().setBody(Buffer().write(pdf))
                    }
                    "/api/v1/blocks" -> """{"userIds":[]}"""
                    "/api/v1/me/signatures" -> """{"signatures":[]}"""
                    "/api/v1/drive/tree" -> """{"folders":[],"files":[{"id":"doc","name":"Contrato.PDF"}]}"""
                    "/api/v1/drive/files/doc/link" -> """{"url":"https://storage.invalid/fixture"}"""
                    else -> return MockResponse().setResponseCode(404).setBody("{}")
                }
                return MockResponse().setBody(body)
            }
        }
        server.start()
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            if (request.url.host != "storage.invalid") chain.proceed(request)
            else {
                storage += request
                Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200)
                    .message("OK").body(pdf.toResponseBody()).build()
            }
        }.build()
        client = TieComsClient(server.url("/").toString().trimEnd('/'), "CH121", MemoryStorage(), MemorySecretStore(), http)
        runBlocking { client.login("test@example.test", "synthetic") }
    }

    @After fun close() { if (::client.isInitialized) client.close(); server.shutdown() }

    private fun render(content: @Composable () -> Unit) {
        compose.setContent {
            CompositionLocalProvider(LocalClient provides client, LocalContainer provides compose.activity.container) {
                TieComsTheme { content() }
            }
        }
    }

    private fun waitFor(tag: String) {
        compose.waitUntil(10_000) { compose.onAllNodesWithTag(tag).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithTag(tag).assertIsDisplayed()
    }

    private fun shot(name: String) {
        waitFor("pdfBitmap-1")
        compose.waitForIdle()
        val bitmap = ins.uiAutomation.takeScreenshot() ?: return
        File(ins.targetContext.getExternalFilesDir(null), "pdf-$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun chatZoomAndBack() {
        render {
            var pdf by remember { mutableStateOf<Boolean?>(null) }
            AttachmentsBlock(listOf(attachment), Color.Gray, {}, {}, onOpenPdf = { _, sign -> pdf = sign })
            pdf?.let { PdfSheet(attachment, startSigning = it, onClose = { pdf = null }) }
        }
        compose.onNodeWithText("Acta.pdf").performClick()
        waitFor("pdfPage-1")
        assertEquals("Bearer fixture", downloads.single().getHeader("authorization"))
        fun width() = compose.onNodeWithTag("pdfPage-1").fetchSemanticsNode().boundsInRoot.width
        val width = width()
        compose.onNodeWithTag("pdfZoomOut").performClick()
        assertTrue(width() < width * 0.8f)
        compose.onNodeWithTag("pdfZoomReset").assertTextEquals("75%")
        shot("75")
        compose.onNodeWithTag("pdfZoomReset").performClick()
        assertEquals(width, width(), 2f)
        compose.onNodeWithTag("pdfZoomIn").performClick()
        compose.onNodeWithTag("pdfZoomReset").assertTextEquals("125%")
        shot("125")
        compose.onNodeWithTag("pdfPages").performTouchInput {
            pinch(start0 = center - Offset(200f, 0f), end0 = center - Offset(110f, 0f),
                start1 = center + Offset(200f, 0f), end1 = center + Offset(110f, 0f))
        }
        assertTrue("initial $width vs ${width()} after pinch", width() < width * 0.9f)
        compose.onNodeWithTag("pdfStartSign").performClick()
        waitFor("pdfTools")
        compose.onNodeWithTag("pdfZoomOut").assertDoesNotExist()
        compose.onNodeWithTag("pdfClose").performClick()
        compose.onNodeWithText("Acta.pdf").assertIsDisplayed()
        compose.onNodeWithTag("pdfSheet").assertDoesNotExist()
    }

    @Test fun mailAndSharedCopiesUseReadOnlyViewerAndRevalidate() {
        render {
            Column {
                CanonicalAttachments(listOf(attachment))
                val a = MailAttachmentInfoDTO("file", "Contrato", contentType = "Application/PDF; version=1.7")
                TextButton(onClick = mailAttachmentOpener("mail", a)) { Text("Mail") }
            }
        }
        for (name in listOf("Acta.pdf", "Mail")) {
            compose.onNodeWithText(name).performClick()
            waitFor("pdfPage-1")
            compose.onNodeWithTag("pdfStartSign").assertDoesNotExist()
            compose.onNodeWithTag("pdfClose").performClick()
        }
        revoked = true
        compose.onNodeWithText("Acta.pdf").performClick()
        waitFor("pdfError")
        compose.onNodeWithTag("pdfPage-1").assertDoesNotExist()
        assertEquals(3, downloads.size)
        assertTrue(downloads.all { it.getHeader("authorization") == "Bearer fixture" })
        assertFalse(ins.targetContext.cacheDir.list().orEmpty().any { it.startsWith("chaggu-pdf-") })
    }

    @Test fun privateViewerClosesOnWhatsAppRevocation() {
        val privatePdf = attachment.copy(url = "/api/v1/whatsapp/media/fixture-a/123%3A7%40lid/m1")
        render { CanonicalAttachments(listOf(privatePdf)) }
        compose.onNodeWithText(attachment.name).performClick()
        waitFor("pdfBitmap-1")
        compose.onNodeWithTag("pdfStartSign").assertDoesNotExist()
        assertEquals("no-store", downloads.single().getHeader("cache-control"))
        client.revokeWaPrivacy("fixture-a", listOf("123:7@lid"))
        compose.waitUntil(5_000) { compose.onAllNodesWithTag("pdfSheet").fetchSemanticsNodes().isEmpty() }
        compose.onNodeWithTag("pdfBitmap-1").assertDoesNotExist()
        assertFalse(ins.targetContext.cacheDir.list().orEmpty().any { it.startsWith("chaggu-pdf-") })
    }

    @Test fun invalidPdfCleansTemporaryAndDoesNotOpenExternalApp() {
        render {
            NativePdf("invalid.pdf", {}, { it.writeText("invalid") }, { fail("automatic external open") })
        }
        waitFor("pdfError")
        compose.onNodeWithTag("pdfBitmap-1").assertDoesNotExist()
        assertFalse(ins.targetContext.cacheDir.list().orEmpty().any { it.startsWith("chaggu-pdf-") })
    }

    @Test fun driveNeverSendsAccountTokenToStorage() {
        render { FilesScreen(onBack = {}) }
        waitFor("root-me")
        compose.onNodeWithTag("root-me").performClick()
        waitFor("file-doc")
        compose.onNodeWithTag("file-doc").performClick()
        waitFor("pdfPage-1")
        assertNull(storage.single().header("authorization"))
        assertEquals("no-store", storage.single().header("cache-control"))
        compose.onNodeWithTag("pdfStartSign").assertDoesNotExist()
        compose.onNodeWithTag("pdfClose").performClick()
    }
}
