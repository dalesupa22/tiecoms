package com.tiecoms.app.core

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.util.TreeSet

/** Each row has its own dwell time. A neighbour entering or leaving must not reset it. */
internal class ReadDwell(private val durationMs: Long = 350) {
    private val entered = mutableMapOf<Long, Long>()

    fun update(visible: Set<Long>, now: Long): Set<Long> {
        entered.keys.retainAll(visible)
        return visible.filterTo(mutableSetOf()) { now - entered.getOrPut(it) { now } >= durationMs }
    }

    /** Schedule just the next deadline. A stationary, fully observed viewport needs no polling. */
    fun nextDelay(now: Long): Long? =
        entered.values.mapNotNull { (it + durationMs - now).takeIf { ms -> ms > 0 } }.minOrNull()
}

/** Only advance over a contiguous prefix of messages actually seen during this chat visit. */
class ReadProgress {
    private val seen = TreeSet<Long>()

    /** The log is sorted by seq. Never manufacture a missing page or index the entire chat on scroll. */
    fun observe(cursor: Long, historyFrom: Long, loaded: List<MessageDTO>, visible: Set<Long>, myId: String, blocked: Set<String>, own: Set<String> = emptySet()): Long {
        val base = maxOf(cursor, historyFrom)
        seen.headSet(base, true).clear()
        for (seq in visible) if (seq > base && loaded.binarySearchBy(seq) { it.seq } >= 0) seen.add(seq)
        var next = base
        var index = loaded.binarySearchBy(base + 1) { it.seq }
        if (index < 0) return next
        while (index < loaded.size) {
            val message = loaded[index++]
            if (message.seq != next + 1) break
            if (message.seq !in seen && !Alias.isMine(message, myId, own) && message.authorId !in blocked &&
                message.deletedAt == null && !isThreadMarker(message)) break
            next = message.seq
        }
        return next
    }

    /** A deliberate "mark unread" invalidates the evidence collected before that action. */
    fun reset() = seen.clear()

    companion object {
        /** SystemRowContent replaces this invisible marker with a chip on the parent. */
        fun isThreadMarker(m: MessageDTO): Boolean {
            if (m.kind != "system" || m.body.length > 32_768 || !m.body.startsWith("{")) return false
            val body = runCatching { TcJson.parseToJsonElement(m.body) as? JsonObject }.getOrNull()
            return (body?.get("k") as? JsonPrimitive)?.content == "derived.from"
        }
    }
}
