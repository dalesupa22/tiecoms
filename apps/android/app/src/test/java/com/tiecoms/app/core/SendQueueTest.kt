package com.tiecoms.app.core

import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** La cola de envíos (SendQueueTests del iPhone) y lo que espera mi sí donde se puede escribir en anónimo. Todo contra un servidor falso. */
class SendQueueTest {
    private val server = MockWebServer()
    private var client: TieComsClient? = null
    private var user = "A"
    /** Lo que llegó, en orden. */
    private val arrived = CopyOnWriteArrayList<String>()
    /** Qué contesta a los siguientes envíos: un código, o 0 = se corta la conexión. Sin nada, 200. */
    private val answers = ConcurrentLinkedQueue<Int>()
    @Volatile private var hold: CountDownLatch? = null

    private fun item(id: String, chat: String, status: String = "pending", at: Long = 0) = PendingMessage(id, chat, id, createdAt = "", status = status, nextAttemptAt = at)

    @Test fun `dentro de un chat nadie se adelanta`() {
        val list = listOf(item("a", "dm", at = 500), item("b", "dm"), item("c", "otro"), item("d", "otro"))
        assertEquals("c", SendQueue.next(list, 100)?.clientMessageId)
        assertEquals("a", SendQueue.next(list, 500)?.clientMessageId)
        assertNull(SendQueue.next(listOf(item("a", "dm", at = 500), item("b", "dm")), 100))
        assertEquals("b", SendQueue.next(listOf(item("a", "dm", "failed"), item("b", "dm")), 100)?.clientMessageId)
        assertEquals("b", SendQueue.next(listOf(item("a", "dm", SendQueue.NAMED), item("b", "dm")), 100)?.clientMessageId)
        assertEquals(700L, SendQueue.wake(listOf(item("a", "dm", "failed"), item("b", "dm", at = 900), item("c", "otro", at = 700), item("d", "x", SendQueue.NAMED))))
        assertNull(SendQueue.wake(listOf(item("a", "dm", "failed"))))
        assertEquals(listOf(0L, 9L, 9L), SendQueue.hurry(listOf(item("a", "dm", at = 9), item("b", "otro", at = 9), item("c", "dm", "failed", 9)), "dm").map { it.nextAttemptAt })
    }

    private fun start(anon: Boolean = false): TieComsClient {
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.requestUrl!!.encodedPath
                if (request.method == "POST" && path.endsWith("/messages")) {
                    val body = TcJson.parseToJsonElement(request.body.readUtf8()) as JsonObject
                    val text = body.getValue("body").jsonPrimitive.content
                    arrived += text
                    hold?.await(5, TimeUnit.SECONDS)
                    val code = answers.poll() ?: 200
                    if (code == 0) return MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST)
                    if (code != 200) return MockResponse().setResponseCode(code).setBody("""{"error":{"code":"unavailable","message":"Después"}}""")
                    val conv = path.removeSuffix("/messages").substringAfterLast('/')
                    return MockResponse().setBody("""{"message":{"id":"s${arrived.size}","conversationId":"$conv","seq":${arrived.size},"authorId":"$user","body":"$text","clientMessageId":"${body.getValue("clientMessageId").jsonPrimitive.content}"}}""")
                }
                return when (path) {
                    "$AUTH_BASE_PATH/login", "$AUTH_BASE_PATH/refresh" -> MockResponse().setBody("""{"accessToken":"t-$user","accessExpiresAt":"2099-01-01T00:00:00Z","refreshToken":"r","sessionId":"s-$user","user":{"id":"$user"}}""")
                    "/api/v1/bootstrap" -> MockResponse().setBody("""{"me":{"id":"$user"},"conversations":[{"id":"dm","kind":"direct","memberIds":["$user","B"]},{"id":"otro","kind":"group","memberIds":["$user","B"],"anonAllowed":$anon}]}""")
                    "/api/v1/blocks" -> MockResponse().setBody("""{"userIds":[]}""")
                    else -> if (path.startsWith("/api/socket.io")) MockResponse().setResponseCode(503) else MockResponse().setBody("{}")
                }
            }
        }
        server.start()
        val c = TieComsClient(server.url("/").toString().trimEnd('/'), "Cola", MemoryStorage(), MemorySecretStore(), OkHttpClient.Builder().retryOnConnectionFailure(false).build(), snapshots = MemorySnapshotCache())
        client = c
        runBlocking { c.login("a@example.test", "x") }
        return c
    }
    @After fun close() { hold?.countDown(); client?.close(); server.shutdown() }

    private suspend fun until(seconds: Int = 8, what: () -> Boolean) = withTimeout(seconds * 1000L) { while (!what()) delay(10) }
    private fun TieComsClient.queue() = state.value.pending

    @Test fun `lo que se escribe mientras otro va saliendo tambien sale`() = runBlocking {
        val c = start()
        hold = CountDownLatch(1)
        c.send("dm", "uno")
        until { arrived.size == 1 }
        c.send("dm", "dos"); c.send("otro", "hola")
        delay(80)
        hold!!.countDown()
        until { c.queue().isEmpty() }
        assertEquals(listOf("uno", "dos", "hola"), arrived.toList())
    }

    @Test fun `escribir otra vez despierta lo que esperaba, en orden`() = runBlocking {
        val c = start()
        answers += 503
        c.send("dm", "uno")
        until { c.queue().firstOrNull()?.attempts == 1 }
        c.send("dm", "dos")
        until { c.queue().isEmpty() }
        assertEquals(listOf("uno", "uno", "dos"), arrived.toList())
    }

    @Test fun `un chat que falla no frena a los demas`() = runBlocking {
        val c = start()
        hold = CountDownLatch(1); answers += 503
        c.send("dm", "uno"); c.send("otro", "hola")
        until { arrived.size == 1 }
        hold!!.countDown()
        until { c.queue().isEmpty() }
        assertEquals(listOf("uno", "hola", "uno"), arrived.toList())
    }

    @Test fun `sin red no se prueban los demas y despues sale todo`() = runBlocking {
        val c = start()
        hold = CountDownLatch(1); answers += 0
        c.send("dm", "uno"); c.send("otro", "hola")
        until { arrived.size == 1 }
        hold!!.countDown()
        until { c.queue().firstOrNull()?.attempts == 1 }
        assertEquals(listOf("uno"), arrived.toList())
        until { c.queue().isEmpty() }
        assertEquals(listOf("uno", "uno", "hola"), arrived.toList())
    }

    @Test fun `con otra cuenta la cola se detiene`() = runBlocking {
        val c = start()
        hold = CountDownLatch(1)
        c.send("dm", "uno"); c.send("dm", "dos")
        until { arrived.size == 1 }
        user = "C"
        c.login("c@example.test", "x")
        hold!!.countDown()
        delay(400)
        assertEquals(listOf("uno"), arrived.toList())
    }

    @Test fun `donde se puede escribir en anonimo nada sale con mi nombre sin que yo diga`() = runBlocking {
        val c = start(anon = true)
        assertTrue(c.needsName("otro"))
        val id = c.send("otro", "con mi nombre?")!!
        c.send("dm", "normal")
        until { arrived.size == 1 }
        delay(200)
        assertEquals(listOf("normal"), arrived.toList())
        assertEquals(SendQueue.NAMED, c.queue().single().status)
        c.retry(id)
        until { c.queue().isEmpty() }
        assertEquals(listOf("normal", "con mi nombre?"), arrived.toList())
        // Ya dije que sí en este chat: lo siguiente sale.
        c.send("otro", "otra")
        until { arrived.size == 3 }
    }
}
