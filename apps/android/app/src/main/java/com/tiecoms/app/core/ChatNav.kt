package com.tiecoms.app.core

/**
 * Navegar un chat largo (1.6.4, igual en web e iOS): abrir en el primer no leído con la línea «N mensajes nuevos»,
 * y las menciones a mí sin leer para el botón «@». Sin servidor: solo con los mensajes cargados.
 */
object ChatNav {
    private fun countable(m: MessageDTO, me: String, own: Set<String>) = !Alias.isMine(m, me, own) && m.deletedAt == null && !ReadProgress.isThreadMarker(m)

    /**
     * Seq del primer mensaje no leído de otra persona después de un prefijo continuo desde [lastReadSeq].
     * El conteo de pendientes y hasMore=false nunca permiten saltar secuencias ausentes.
     * [messages] en orden cronológico.
     */
    fun firstUnreadSeq(messages: List<MessageDTO>, lastReadSeq: Long, unread: Int, me: String, hasMore: Boolean = false): Long? {
        if (unread <= 0) return null
        return (position(messages, lastReadSeq, unread, me, messages.lastOrNull()?.seq ?: lastReadSeq) as? Position.Ready)?.seq
    }

    sealed interface Position {
        data class Ready(val seq: Long?) : Position
        data object Incomplete : Position
    }
    /** A terminal page is not proof that skipped sequence numbers were read. [own]: mis alias en este chat; lo que escribí con ellos no es nuevo para mí. */
    fun position(messages: List<MessageDTO>, floor: Long, unread: Int, me: String, lastMessageSeq: Long,
                 blocked: Set<String> = emptySet(), own: Set<String> = emptySet()): Position {
        if (unread <= 0) return Position.Ready(null)
        var cursor = floor
        for (message in messages) {
            if (message.seq <= floor) continue
            if (message.seq != cursor + 1) return Position.Incomplete
            cursor = message.seq
            if (countable(message, me, own) && message.authorId !in blocked) return Position.Ready(message.seq)
        }
        return if (cursor >= lastMessageSeq) Position.Ready(null) else Position.Incomplete
    }

    /** ¿Lo cargado ya llega hasta justo después de lastReadSeq (o antes)? */
    private fun loadedFrom(messages: List<MessageDTO>, lastReadSeq: Long): Boolean = (messages.firstOrNull()?.seq ?: Long.MAX_VALUE) <= lastReadSeq + 1

    /** Hay que cargar más antiguos para ver el primer no leído. */
    fun needsOlder(messages: List<MessageDTO>, lastReadSeq: Long, unread: Int, me: String, hasMore: Boolean): Boolean =
        unread > 0 && hasMore && !loadedFrom(messages, lastReadSeq)

    /**
     * Flechas de «sin leer»: a cuál saltar. [current] es el último al que llevó una flecha y se olvida si la persona
     * mueve la lista; entonces manda lo que está a la vista. Así cada toque mueve algo, también con mensajes largos.
     * [unread] en orden cronológico.
     */
    fun unreadStep(unread: List<Long>, current: Long?, visible: Set<Long>, forward: Boolean, atEnd: Boolean = false): Long? {
        val top = visible.minOrNull()
        val here = current?.takeIf { top == null || it in visible || top in (it - 1)..(it + 3) }
        // Ninguna flecha se queda muerta: desde el primero, ↑ salta al más nuevo; desde el final, ↓ vuelve al primero.
        if (forward) { val ref = here ?: top ?: return unread.firstOrNull(); return unread.firstOrNull { it > ref } ?: if (atEnd) unread.firstOrNull() else null }
        // Hacia atrás se sale de lo que está a la vista: al final del chat varios caben juntos y bajar uno no movía nada.
        if (here != null && (top == null || here <= top)) return unread.lastOrNull { it < here } ?: unread.lastOrNull()
        return (if (top == null) null else unread.lastOrNull { it <= top }) ?: unread.lastOrNull()
    }

    /** Menciones a mí (o a todos) sin leer, después de [afterSeq], en orden cronológico. */
    fun unreadMentionSeqs(messages: List<MessageDTO>, afterSeq: Long, me: String, own: Set<String> = emptySet()): List<Long> =
        messages.filter { it.seq > afterSeq && countable(it, me, own) && it.mentions.any { m -> m.userId == me || m.userId == "all" } }.map { it.seq }
}
