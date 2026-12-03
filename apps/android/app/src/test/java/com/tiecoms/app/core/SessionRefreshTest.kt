package com.tiecoms.app.core

import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import org.junit.After
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger

/**
 * La sesión solo termina si el servidor rechaza el refresh (401/403). Un 502 (API reiniciando en un despliegue, visto en
 * producción el 2026-12-03) o un Keystore que no responde no la cierran. Servidor local sintético.
 */
class SessionRefreshTest {
    private val server = MockWebServer()
    private var client: TieComsClient? = null
    private val refreshes = AtomicInteger()
    private val ok = """{"accessToken":"A","accessExpiresAt":"2099-01-01T00:00:00Z","refreshToken":"T1","sessionId":"s","user":{"id":"u"}}"""

    private fun start(secrets: SecretStore, refreshReply: (Int) -> MockResponse): TieComsClient {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse = when (request.requestUrl!!.encodedPath) {
                "$AUTH_BASE_PATH/refresh" -> refreshReply(refreshes.incrementAndGet())
                "/api/v1/bootstrap" -> MockResponse().setBody("""{"me":{"id":"u"},"conversations":[]}""")
                "/api/v1/blocks" -> MockResponse().setBody("""{"userIds":[]}""")
                else -> MockResponse().setBody("{}")
            }
        }
        server.start()
        return TieComsClient(server.url("/").toString().trimEnd('/'), "Refresh fixture", MemoryStorage(), secrets, OkHttpClient()).also { client = it }
    }
    @After fun close() { client?.close(); server.shutdown() }

    @Test fun `502 en el refresh se reintenta y la sesion se recupera sin cerrarse`() = runBlocking {
        val secrets = MemorySecretStore().apply { set("T0") }
        val c = start(secrets) { n -> if (n == 1) MockResponse().setResponseCode(502) else MockResponse().setBody(ok) }
        withTimeout(10_000) { c.start() }
        assertEquals(2, refreshes.get())
        assertEquals("T1", secrets.get())
        assertNotEquals(SessionStatus.ANONYMOUS, c.state.value.status)
    }

    @Test fun `502 persistente deja la sesion guardada (reintenta despues), no la borra`() = runBlocking {
        val secrets = MemorySecretStore().apply { set("T0") }
        val c = start(secrets) { MockResponse().setResponseCode(502) }
        withTimeout(10_000) { c.start() }
        assertEquals(3, refreshes.get()) // 1 + 2 reintentos
        assertEquals("T0", secrets.get())
        assertEquals(SessionStatus.UNREACHABLE, c.state.value.status)
    }

    @Test fun `Keystore sin responder no es sin sesion`() = runBlocking {
        val secrets = object : SecretStore {
            override fun get(): String? = throw SecretUnavailableException(IllegalStateException("keystore busy"))
            override fun set(value: String?) = fail("no debe borrar ni escribir la sesión")
        }
        val c = start(secrets) { MockResponse().setBody(ok) }
        withTimeout(10_000) { c.start() }
        assertEquals(SessionStatus.UNREACHABLE, c.state.value.status)
    }

    @Test fun `401 del refresh si cierra la sesion`() = runBlocking {
        val secrets = MemorySecretStore().apply { set("T0") }
        val c = start(secrets) { MockResponse().setResponseCode(401).setBody("""{"error":{"code":"unauthorized","message":"x"}}""") }
        withTimeout(10_000) { c.start() }
        assertEquals(1, refreshes.get())
        assertNull(secrets.get())
        assertEquals(SessionStatus.ANONYMOUS, c.state.value.status)
    }
}
