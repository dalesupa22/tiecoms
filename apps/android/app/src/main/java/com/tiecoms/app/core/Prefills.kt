package com.tiecoms.app.core

import kotlinx.coroutines.flow.MutableStateFlow

/**
 * CH125 · Mensajes que esperan escritos en la caja de su chat («Me interesa» en el perfil de una empresa). Van después de lo que ya hubiera
 * ahí y nunca se envían solos: eso lo decide cada quien.
 */
object Prefills {
    val pending = MutableStateFlow<Map<String, String>>(emptyMap())
    fun put(conversationId: String, text: String) { if (text.isNotBlank()) pending.value = pending.value + (conversationId to text) }
    /** Una sola vez. [after]: lo que ya estaba escrito; el mensaje sigue en el renglón de abajo. */
    fun take(conversationId: String, after: String): String? {
        val text = pending.value[conversationId] ?: return null
        pending.value = pending.value - conversationId
        return after.trim().let { if (it.isEmpty()) text else it + "\n" + text }
    }
}
