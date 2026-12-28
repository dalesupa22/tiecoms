package com.tiecoms.app.core

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** CH125: tocar el nombre de una empresa en una fila. Los mismos casos de la web (name-tap.test.ts): ante la duda, el chat. */
class NameTapTest {
    private val quick = NameTap.Touch(ms = 90, moved = 0f)
    /** Las letras miden 90 × 20. */
    private fun opens(touch: NameTap.Touch? = quick, x: Float = 40f, y: Float = 12f, width: Float = 90f, height: Float = 20f, lines: Int = 2) = NameTap.opens(touch, x, y, width, height, lines)

    @Test fun `un toque corto y quieto sobre las letras abre el perfil`() {
        assertTrue(opens())
        assertTrue(opens(NameTap.Touch(ms = 390, moved = 7.9f)))
        assertTrue("justo bajo la franja de arriba", opens(y = 6.1f))
        assertTrue(opens(NameTap.Touch(ms = 0, moved = 0f), x = 0f, y = 19.9f))
    }

    @Test fun `fuera de las letras manda el chat`() {
        assertFalse(opens(x = 91f)); assertFalse(opens(x = 90f)); assertFalse(opens(x = -1f))
        assertFalse(opens(y = 21f)); assertFalse(opens(y = 20f)); assertFalse(opens(y = -1f))
        assertFalse("pegado al título", opens(y = 5f))
        assertFalse("un nombre que no se alcanzó a medir", opens(width = 0f, height = 0f, x = 0f, y = 0f))
    }

    @Test fun `un dedo que se queda, que se mueve o que no se vio queria el chat`() {
        assertFalse("mantener apretado abre el menú de la fila", opens(NameTap.Touch(ms = 400, moved = 0f)))
        assertFalse("está desplazando la lista", opens(NameTap.Touch(ms = 90, moved = 8f)))
        assertFalse(opens(NameTap.Touch(ms = -1, moved = 0f)))
        assertFalse(opens(touch = null))
    }

    @Test fun `en una fila de un renglon el nombre queda en medio de todo y nunca abre`() {
        assertFalse(opens(lines = 1))
        assertTrue(opens(lines = 3))
    }
}
