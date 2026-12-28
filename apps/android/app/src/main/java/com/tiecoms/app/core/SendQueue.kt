package com.tiecoms.app.core

/**
 * La cola de envíos (CH125; SendQueue de iOS). Se mira en cada vuelta, así lo que se escribe mientras otro va saliendo no se queda
 * en «Enviando…». Dentro de un chat nadie se adelanta: si el primero espera su reintento, los de ese chat lo esperan.
 */
object SendQueue {
    /** No salió y no va a salir solo: el servidor lo rechazó. */
    const val FAILED = "failed"
    /** Espera que yo diga que sí: en ese chat se puede escribir en anónimo (en la web) y desde el teléfono saldría con mi nombre. */
    const val NAMED = "named"

    private fun stopped(p: PendingMessage) = p.status == FAILED || p.status == NAMED

    /** El que sigue a esta hora (milisegundos), o null si ninguno está listo. */
    fun next(pending: List<PendingMessage>, now: Long): PendingMessage? {
        val waiting = HashSet<String>()
        for (p in pending) {
            if (stopped(p) || p.conversationId in waiting) continue
            if (p.nextAttemptAt <= now) return p
            waiting += p.conversationId
        }
        return null
    }

    /** A qué hora hay que volver a mirar: la del primer reintento que queda. */
    fun wake(pending: List<PendingMessage>): Long? = pending.filterNot(::stopped).minOfOrNull { it.nextAttemptAt }

    /** Los que esperaban su reintento salen ya: volvió la red, o se escribió otro en ese chat (y tienen que salir antes que él). */
    fun hurry(pending: List<PendingMessage>, conversationId: String? = null): List<PendingMessage> =
        pending.map { if (!stopped(it) && it.nextAttemptAt != 0L && (conversationId == null || it.conversationId == conversationId)) it.copy(nextAttemptAt = 0) else it }
}
