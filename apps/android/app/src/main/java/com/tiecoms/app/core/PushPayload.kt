package com.tiecoms.app.core

/**
 * Mensaje de datos de FCM (SPEC-v3 §6): todos los valores llegan como texto. Tolerante: campos
 * desconocidos se ignoran; un `type` desconocido se descarta (null) para no mostrar basura.
 */
data class PushMessage(
    val type: String,
    val title: String,
    val subtitle: String,
    val body: String,
    val badge: Int,
    val threadId: String,
    val category: String,
    val conversationId: String,
    val messageId: String?,
    val authorId: String?,
    val authorName: String?,
    /** Ruta relativa /api/v1/avatars/… o null. */
    val authorAvatarUrl: String?,
    val reminderId: String?,
    val eventId: String?,
    /** Aviso de reunión «Empieza en 10 min» (null = convocatoria). */
    val minutes: Int? = null,
    /** Sidechat (TC_SIDE): el mensaje ancla en su conversación de origen. */
    val sideOfConversationId: String? = null,
    val sideOfMessageId: String? = null,
    val sideOfExcerpt: String? = null,
    /** Push «te asignó una tarea» (type issue, docs/TAREAS.md): el asunto y si puedo leer su chat. */
    val issueId: String? = null,
    val inChat: Boolean = true,
    /** Llamada entrante (type call, category TC_CALL, docs/LLAMADAS.md › Push). */
    val callId: String? = null,
    /** audio | video */
    val kind: String? = null,
    /** Push «📞 Llamada perdida» (type message): la llamada que me perdí; quita el aviso de llamada entrante si sigue. */
    val callMissed: String? = null,
    /** 1.7.5, opcionales: seq y tema del mensaje, si el servidor los manda (hoy solo manda messageId). */
    val seq: Long? = null,
    val topicId: String? = null,
)

object PushPayload {
    /**
     * reaction: reaccionaron a un mensaje mío (un aviso agrupado por mensaje; abre la conversación en él).
     * group_join, store (CH125, comunidades): alguien pide entrar a un grupo privado o ya lo aceptaron; un pago confirmado o pendiente.
     */
    val TYPES = setOf("message", "reminder", "event", "side", "mention", "reaction", "issue", "call", "group_join", "store")
    /** Llegan como «reminder», que las versiones anteriores sí muestran, con lo que son en `what`. */
    private val WHAT = setOf("group_join", "store")

    fun parse(data: Map<String, String?>): PushMessage? {
        fun s(k: String) = data[k]?.trim()?.takeIf { it.isNotEmpty() }
        val type = s("what")?.takeIf { it in WHAT } ?: s("type") ?: "message"
        if (type !in TYPES) return null
        val conv = s("conversationId") ?: return null
        if (type == "call" && s("callId") == null) return null
        return PushMessage(
            type = type,
            title = s("title") ?: s("authorName") ?: "chaggu",
            subtitle = s("subtitle") ?: "",
            body = s("body") ?: "",
            badge = s("badge")?.toIntOrNull()?.coerceAtLeast(0) ?: 0,
            threadId = s("threadId") ?: conv,
            category = s("category") ?: when (type) { "reminder" -> "TC_REMINDER"; "event" -> "TC_EVENT"; "side" -> "TC_SIDE"; "call" -> "TC_CALL"; else -> "TC_MESSAGE" },
            conversationId = conv,
            messageId = s("messageId"),
            authorId = s("authorId"),
            authorName = s("authorName"),
            authorAvatarUrl = s("authorAvatarUrl"),
            reminderId = s("reminderId"),
            eventId = s("eventId"),
            minutes = s("minutes")?.toIntOrNull(),
            sideOfConversationId = s("sideOfConversationId") ?: sideOf(s("sideOf"), "conversationId"),
            sideOfMessageId = s("sideOfMessageId") ?: sideOf(s("sideOf"), "messageId"),
            sideOfExcerpt = s("sideOfExcerpt") ?: sideOf(s("sideOf"), "excerpt"),
            issueId = s("issueId"),
            inChat = s("inChat")?.lowercase() != "false",
            callId = s("callId"),
            kind = s("kind"),
            callMissed = s("callMissed"),
            seq = s("seq")?.toLongOrNull()?.takeIf { it > 0 },
            topicId = s("topicId"),
        )
    }

    /** sideOf también llega como JSON en texto. */
    private fun sideOf(json: String?, key: String): String? = json?.let {
        runCatching { (TcJson.parseToJsonElement(it) as? kotlinx.serialization.json.JsonObject)?.get(key)?.let { v -> (v as? kotlinx.serialization.json.JsonPrimitive)?.content } }.getOrNull()
    }
}
