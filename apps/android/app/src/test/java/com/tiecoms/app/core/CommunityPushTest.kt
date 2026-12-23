package com.tiecoms.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/** CH125: los avisos de comunidades llegan y se muestran aunque el grupo esté en silencio. */
class CommunityPushTest {
    private fun data(what: String) = mapOf("type" to "reminder", "what" to what, "reminderId" to "x", "title" to "Red de Registro", "body" to "Pago confirmado: Cuota 2027", "conversationId" to "c1", "authorId" to "u1", "communityId" to "w1")
    private fun ctx(foreground: Boolean) = Notices.PushContext(
        foreground = foreground, live = true, dnd = false, convKnown = true, convMutedUntil = "9999-12-31T00:00:00Z", openAndLoaded = false, nowMs = 0)

    @Test fun `una solicitud o un pago no se descartan`() {
        for (type in listOf("group_join", "store")) {
            val p = PushPayload.parse(data(type))
            assertNotNull(type, p)
            assertEquals(type, p!!.type)
            assertEquals("c1", p.conversationId)
            assertEquals(Notices.Outcome.SHOW, Notices.forPush(NoticeLedger(), p, ctx(foreground = false)))
        }
        // Lo que no se conoce: por `what` queda como el aviso sencillo que es; por `type` se descarta.
        assertEquals("reminder", PushPayload.parse(data("otra_cosa"))!!.type)
        assertNull(PushPayload.parse(data("store") - "what" + ("type" to "otra_cosa")))
    }

    @Test fun `el espacio de una comunidad se distingue del de una relación`() {
        val b = TcJson.decodeFromString(BootstrapDTO.serializer(), """{"workspaces":[{"id":"w1","community":{"description":"","icon":"🎓","joinPolicy":"org","announcementsId":"c1"}},{"id":"w2"}]}""")
        assertEquals(listOf("c1", null), b.workspaces.map { it.community?.announcementsId })
        assertNull(b.workspaces[1].community)
    }

    @Test fun `con la app abierta basta lo que ya se ve en vivo`() =
        assertEquals(Notices.Outcome.LIVE_ONLY, Notices.forPush(NoticeLedger(), PushPayload.parse(data("store"))!!, ctx(foreground = true)))
}
