package com.tiecoms.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DeepLinkTest {
    @Test fun `enlaces https de los hosts de Chaggu`() {
        assertEquals(DeepLink.Conversation("abc-1"), DeepLinks.parse("https://app.chaggu.com/c/abc-1"))
        assertEquals(DeepLink.Workspace("w1"), DeepLinks.parse("https://chaggu.com/w/w1/"))
        assertEquals(DeepLink.Invite("tok_XYZ"), DeepLinks.parse("https://www.chaggu.com/invite/tok_XYZ"))
        assertEquals(DeepLink.Conversation("c1", 7), DeepLinks.parse("https://APP.CHAGGU.COM/c/c1?m=7"))
        assertEquals(DeepLink.Conversation("c9"), DeepLinks.parse("${DeepLinks.APP_URL}/c/c9"))
        assertEquals("https://app.chaggu.com", DeepLinks.APP_URL)
        assertEquals("https://www.chaggu.com", DeepLinks.WEB_URL)
    }

    @Test fun `enlaces https de los tres hosts tiecoms (marca anterior) siguen abriendo`() {
        assertEquals(DeepLink.Conversation("abc-1"), DeepLinks.parse("https://app.tiecoms.com/c/abc-1"))
        assertEquals(DeepLink.Workspace("w1"), DeepLinks.parse("https://tiecoms.com/w/w1/"))
        assertEquals(DeepLink.Invite("tok_XYZ"), DeepLinks.parse("https://www.tiecoms.com/invite/tok_XYZ"))
        assertEquals(DeepLink.Signup("orgtok"), DeepLinks.parse("https://app.tiecoms.com/signup?org=orgtok"))
        assertEquals(DeepLink.Signup(null), DeepLinks.parse("https://app.tiecoms.com/signup"))
    }

    @Test fun `en el chat el enlace copiado conserva la secuencia y los enlaces de escritorio antiguos se recuperan`() {
        val id = "d75f8dea-2f8f-4f1a-968f-725e92ac8eae"
        val https = "https://app.chaggu.com/c/$id?m=2"
        for (origin in listOf(DeepLinks.APP_URL, "tauri://localhost", "http://tauri.localhost", "https://tauri.localhost")) {
            val text = "Ver ($origin/c/$id?m=2)."
            val parts = Fmt.linkParts(text)
            assertEquals(text, parts.joinToString("") { it.text })
            val url = parts.mapNotNull { it.url }.single()
            assertEquals(https, url)
            assertEquals(DeepLink.Conversation(id, 2), DeepLinks.chatDestination(url))
        }
        assertEquals(DeepLink.Conversation("g", 99, "s", "id-9", "t1"),
            DeepLinks.chatDestination("https://app.tiecoms.com/c/g?m=99&side=s&mid=id-9&t=t1"))
        assertEquals(DeepLink.Workspace("a"), DeepLinks.chatDestination("https://chaggu.com/w/a"))
        assertEquals(DeepLink.Invite("x"), DeepLinks.chatDestination("https://app.chaggu.com/invite/x"))
        assertEquals(DeepLink.GuestCall("x"), DeepLinks.chatDestination("https://app.chaggu.com/llamada/x"))
    }

    @Test fun `la reparación de enlaces locales solo admite destinos compartibles`() {
        for (origin in listOf("tauri://localhost", "http://tauri.localhost", "https://tauri.localhost")) {
            for (path in listOf("/c/c1", "/w/w1", "/c/c1?m=2", "/c/c1?issue=t-1", "/asuntos?issue=t-1")) {
                assertEquals("${DeepLinks.APP_URL}$path", Fmt.linkParts("$origin$path").single().url)
            }
            for (path in listOf("/asuntos", "/c/c1#frag", "/w/w1?issue=i", "/w/w1?m=2", "/asuntos?m=2",
                "/c/c1?m=0", "/c/c1?m=-1", "/c/c1?m=01", "/c/c1?m=9007199254740992", "/c/c1?m=2#frag",
                "/c/c1?m=2&next=other", "/c/c1?m=2&m=3", "/c/c1?issue=t&secret=x", "/asuntos?issue=t#fragment",
                "/c/c1?token=local", "/c/c1?issue=", "/asuntos?issue=../x", "/c/../w/w1")) {
                val raw = "$origin$path"
                assertNull(raw, DeepLinks.publicDesktopUrl(raw))
                assertNull(raw, Fmt.linkParts(raw).single().url)
            }
        }
    }

    @Test fun `la tarea se abre tanto con chat como desde asuntos`() {
        assertEquals(DeepLink.Issue("i-1", "chat"), DeepLinks.chatDestination("https://app.chaggu.com/c/chat?issue=i-1"))
        assertEquals(DeepLink.Issue("i-1"), DeepLinks.chatDestination("https://app.chaggu.com/asuntos?issue=i-1"))
        assertNull(DeepLinks.chatDestination("https://app.chaggu.com/asuntos?issue=../x"))
    }

    @Test fun `solo rutas públicas y orígenes reconocidos se abren dentro de Chaggu`() {
        for (url in listOf("https://app.chaggu.com.evil.example/c/x", "https://user@app.chaggu.com/c/x",
            "https://app.chaggu.com:9000/c/x", "https://app.chaggu.com/call/x", "chaggu://call/x",
            "https://app.chaggu.com/auth/callback", "https://example.test/c/x", "https://app.chaggu.com/privacidad/")) {
            assertNull(url, DeepLinks.chatDestination(url))
        }
        for (url in listOf("tauri://localhost/auth/callback", "tauri://localhost/c/../x", "tauri://localhost.evil/c/x",
            "tauri://localhost/c/x%2Fy", "tauri://localhost/c/x?bad=%", "tauri://localhost/c/x/y")) {
            assertNull(url, DeepLinks.publicDesktopUrl(url))
            assertEquals(emptyList<String>(), Fmt.linkParts(url).mapNotNull { it.url })
        }
        assertNull(Fmt.linkParts("`tauri://localhost/c/x?m=3`").single().url)
    }

    @Test fun `esquema propio`() {
        assertEquals(DeepLink.Conversation("c1"), DeepLinks.parse("chaggu://c/c1"))
        assertEquals(DeepLink.Conversation("c1"), DeepLinks.parse("chaggu:///c/c1"))
        assertEquals(DeepLink.Invite("t"), DeepLinks.parse("chaggu://invite/t"))
        assertEquals(DeepLink.Signup("o"), DeepLinks.parse("chaggu://signup?org=o"))
    }

    @Test fun `hosts o rutas ajenas se rechazan`() {
        assertNull(DeepLinks.parse("https://evil.com/c/abc"))
        assertNull(DeepLinks.parse("https://chaggu.com.evil.com/c/abc"))
        assertNull(DeepLinks.parse("https://app.chaggu.com/otra/abc"))
        assertNull(DeepLinks.parse("https://app.tiecoms.com/otra/abc"))
        assertNull(DeepLinks.parse("https://app.tiecoms.com/c/"))
        assertNull(DeepLinks.parse("https://app.tiecoms.com/c/a%20b"))
        assertNull(DeepLinks.parse("javascript:alert(1)"))
        assertNull(DeepLinks.parse(null))
    }

    @Test fun `enlace de invitado a una llamada (https y chaggu)`() {
        assertEquals(DeepLink.GuestCall("tok_AbC-123"), DeepLinks.parse("https://app.chaggu.com/llamada/tok_AbC-123"))
        assertEquals(DeepLink.GuestCall("t1"), DeepLinks.parse("https://chaggu.com/llamada/t1/"))
        assertEquals(DeepLink.GuestCall("t1"), DeepLinks.parse("https://www.chaggu.com/llamada/t1?utm=x"))
        assertEquals(DeepLink.GuestCall("t2"), DeepLinks.parse("chaggu://llamada/t2"))
        assertEquals(DeepLink.GuestCall("t2"), DeepLinks.parse("chaggu:///llamada/t2"))
        assertEquals(DeepLink.GuestCall("tokenInvalidoDePrueba123"), DeepLinks.parse("https://app.chaggu.com/llamada/tokenInvalidoDePrueba123"))
        // Sin token, con caracteres raros o en otro host: nada.
        assertNull(DeepLinks.parse("https://app.chaggu.com/llamada/"))
        assertNull(DeepLinks.parse("https://app.chaggu.com/llamada/a%20b"))
        assertNull(DeepLinks.parse("https://evil.example.com/llamada/t1"))
    }
}
