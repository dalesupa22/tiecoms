package com.tiecoms.app.core

import com.tiecoms.app.core.GgSide.DraftState
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** CH125 · Los borradores de «Responder por mí» sirven solo para el mensaje al que responden. */
class GgDraftStateTest {
    private fun m(id: String, by: String, kind: String = "text", deleted: Boolean = false) =
        MessageDTO(id = id, authorId = by, kind = kind, body = id, createdAt = "2026-12-21T10:00:0${id.last()}Z", deletedAt = if (deleted) "x" else null)
    private fun target(vararg list: MessageDTO) = GgSide.target(list.toList(), "yo")

    @Test fun `a que mensaje se responde`() {
        assertEquals("m1", target(m("m1", "ana"))?.id)
        assertEquals("m1", target(m("m1", "ana"), m("m2", "ana", kind = "system"), m("m3", "ana", deleted = true))?.id)
        assertNull("ya contesté", target(m("m1", "ana"), m("m2", "yo")))
        assertNull(target())
    }

    @Test fun `un mensaje nuevo deja viejos los borradores y contestar los quita`() {
        val written = target(m("m1", "ana"))
        assertEquals(DraftState.FRESH, GgSide.draftState(written, target(m("m1", "ana"))))
        assertEquals("un aviso del sistema no cuenta", DraftState.FRESH, GgSide.draftState(written, target(m("m1", "ana"), m("m2", "ana", kind = "system"))))
        assertEquals(DraftState.NEWER, GgSide.draftState(written, target(m("m1", "ana"), m("m2", "beto"))))
        assertEquals(DraftState.ANSWERED, GgSide.draftState(written, target(m("m1", "ana"), m("m2", "yo"))))
        // Si no se supo para cuál eran, no se dan por viejos.
        assertEquals(DraftState.FRESH, GgSide.draftState(null, target(m("m1", "ana"))))
    }

    @Test fun `borradores guardados en el hilo de gg`() {
        val now = target(m("m5", "ana"))
        assertTrue(GgSide.writtenBefore("2026-12-21T10:00:04Z", now)); assertFalse(GgSide.writtenBefore("2026-12-21T10:00:06Z", now))
        assertFalse("sin fecha no se da por viejo", GgSide.writtenBefore("", now)); assertFalse(GgSide.writtenBefore("2026-12-21T10:00:04Z", null))
    }
}
