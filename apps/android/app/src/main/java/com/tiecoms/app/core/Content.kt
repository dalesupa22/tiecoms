package com.tiecoms.app.core

/** Enlaces del texto, reenvío a varios chats, rutas de fotos y recorte: lógica pura (probada en la JVM). */
object Links {
    /** Un tramo del texto: [url] no nulo si es un enlace. */
    data class Part(val text: String, val url: String? = null)

    private val URL = Regex("""\b(?:https?://|tauri://localhost/)[^\s<>"'`]+""", RegexOption.IGNORE_CASE)
    private val TRAIL = Regex("""[.,;:!?¿¡)\]}»”’]+$""")

    /** Parte el texto como Linkify de la web: la puntuación final no es parte del enlace. */
    fun split(text: String): List<Part> {
        val out = mutableListOf<Part>()
        var i = 0
        for (m in URL.findAll(text)) {
            if (m.range.first > i) out += Part(text.substring(i, m.range.first))
            val raw = m.value
            val trail = TRAIL.find(raw)?.value ?: ""
            val href = raw.dropLast(trail.length)
            val url = if (href.substringAfter("://").isEmpty()) null else DeepLinks.chatHref(href)
            out += Part(href, url)
            if (trail.isNotEmpty()) out += Part(trail)
            i = m.range.last + 1
        }
        if (i < text.length) out += Part(text.substring(i))
        return out
    }
}

/** Un mensaje a poner en la cola de envío. */
data class Outgoing(val conversationId: String, val body: String, val forwarded: ForwardedInfo? = null, val forwardAttachments: List<AttachmentDTO> = emptyList())

object Forwarding {
    /**
     * Reenvío a otros chats (como la web): hasta [MAX_FORWARD_TARGETS] destinos distintos, sin el chat de origen.
     * Por cada destino: primero el comentario (si hay) como mensaje normal y luego el texto original con
     * `forwarded {source: tiecoms, author, sentAt, fromConversationId}`.
     */
    fun plan(source: MessageDTO, targets: List<String>, comment: String?, author: String?): List<Outgoing> {
        val note = comment?.trim().orEmpty()
        val info = ForwardedInfo("tiecoms", author, source.createdAt.ifBlank { null }, source.conversationId.ifBlank { null })
        return targets.distinct().filter { it.isNotBlank() && it != source.conversationId }.take(MAX_FORWARD_TARGETS).flatMap { t ->
            // Los adjuntos viajan con el original (forwardAttachmentIds: el servidor copia la referencia).
            listOfNotNull(if (note.isNotEmpty()) Outgoing(t, note) else null, Outgoing(t, source.body, info, source.attachments.take(Attachments.MAX_PER_MESSAGE)))
        }
    }
}

object Media {
    /** Las fotos y miniaturas llegan relativas (/api/v1/avatars/…, /api/v1/previews/…): se les antepone el origen del API. */
    fun absolute(path: String?, baseUrl: String): String? {
        if (path.isNullOrBlank()) return null
        if (path.startsWith("http://") || path.startsWith("https://")) return path
        return baseUrl.trimEnd('/') + (if (path.startsWith("/")) path else "/$path")
    }

    /** Cuadrado centrado para recortar una foto de [w]×[h]: (x, y, lado). */
    fun centerSquare(w: Int, h: Int): Triple<Int, Int, Int> {
        val side = minOf(w, h).coerceAtLeast(1)
        return Triple(((w - side) / 2).coerceAtLeast(0), ((h - side) / 2).coerceAtLeast(0), side)
    }

    /** inSampleSize (potencia de 2) para decodificar una imagen sin pasar de [target] en su lado menor. */
    fun sampleSize(w: Int, h: Int, target: Int): Int {
        var s = 1
        while (minOf(w, h) / (s * 2) >= target) s *= 2
        return s
    }

    /** Cómo se lee una foto que va a llenar una caja: de a cuántos píxeles se salta y el tamaño en que queda. */
    data class Fill(val sample: Int, val width: Int, val height: Int)
    /** CH125: lo justo para cubrir una caja de [boxW]×[boxH] (lo que sobre se recorta), y nunca más grande de lo que vino. */
    fun fill(w: Int, h: Int, boxW: Int, boxH: Int): Fill {
        val k = maxOf(boxW.toDouble() / w, boxH.toDouble() / h).coerceAtMost(1.0)
        var s = 1
        while (1.0 / (s * 2) >= k) s *= 2
        return Fill(s, Math.ceil(w * k).toInt(), Math.ceil(h * k).toInt())
    }

    /** Tamaño legible (como la web): B, KB o MB. */
    fun sizeText(n: Long): String = when {
        n < 1024 -> "$n B"
        n < 1024 * 1024 -> "${Math.round(n / 1024.0)} KB"
        n < 10L * 1024 * 1024 -> String.format(java.util.Locale.ROOT, "%.1f MB", n / 1024.0 / 1024.0)
        else -> "${Math.round(n / 1024.0 / 1024.0)} MB"
    }

    /** Tipo de documento para la insignia del archivo (los mismos colores que la web y el escritorio). */
    enum class FileKind(val argb: Long) { WORD(0xFF245FAF), EXCEL(0xFF167044), POWERPOINT(0xFFC24E1C), PDF(0xFFBD4438), ARCHIVE(0xFF97702D), FILE(0xFF617487) }

    private val archives = setOf("zip", "rar", "7z", "gz", "tar")
    private fun ext(name: String) = name.substringAfterLast('.', "").lowercase()

    fun fileKind(type: String, name: String): FileKind {
        when (ext(name)) {
            "doc", "docx", "docm", "dot", "dotx", "odt" -> return FileKind.WORD
            "xls", "xlsx", "xlsm", "xlt", "xltx", "ods", "csv" -> return FileKind.EXCEL
            "ppt", "pptx", "pptm", "pps", "ppsx", "odp" -> return FileKind.POWERPOINT
            "pdf" -> return FileKind.PDF
            in archives -> return FileKind.ARCHIVE
        }
        val mime = type.substringBefore(';').trim().lowercase()
        return when {
            mime == "application/pdf" -> FileKind.PDF
            mime == "application/msword" || "wordprocessingml" in mime || mime.endsWith("opendocument.text") -> FileKind.WORD
            mime == "application/vnd.ms-excel" || "spreadsheet" in mime || mime == "text/csv" -> FileKind.EXCEL
            mime == "application/vnd.ms-powerpoint" || "presentation" in mime -> FileKind.POWERPOINT
            mime == "application/zip" || mime == "application/x-zip-compressed" -> FileKind.ARCHIVE
            else -> FileKind.FILE
        }
    }

    /** Texto de la placa: W, X y P para Office; en los demás, la extensión. */
    fun fileLabel(type: String, name: String): String {
        val e = ext(name)
        if (e in setOf("odt", "ods", "odp", "csv")) return e.uppercase()
        return when (fileKind(type, name)) {
            FileKind.WORD -> "W"
            FileKind.EXCEL -> "X"
            FileKind.POWERPOINT -> "P"
            FileKind.PDF -> "PDF"
            FileKind.ARCHIVE -> if (e in archives) e.uppercase() else "ZIP"
            FileKind.FILE -> if (e.length in 1..4) e.uppercase() else "•"
        }
    }

    /** Ícono por tipo de archivo (fileIcon de la web). */
    fun fileIcon(type: String, name: String): String {
        val n = name.lowercase()
        return when {
            type.startsWith("image/") -> "🖼"
            type.startsWith("video/") -> "🎞"
            type.startsWith("audio/") -> "🎵"
            type == "application/pdf" || n.endsWith(".pdf") -> "📕"
            Regex("sheet|excel|csv").containsMatchIn(type) || Regex("""\.(xlsx?|csv)$""").containsMatchIn(n) -> "📊"
            Regex("presentation|powerpoint").containsMatchIn(type) || Regex("""\.pptx?$""").containsMatchIn(n) -> "📽"
            Regex("word|document|rtf|text/").containsMatchIn(type) || Regex("""\.(docx?|txt|md)$""").containsMatchIn(n) -> "📄"
            Regex("zip|compressed|tar|rar").containsMatchIn(type) -> "🗜"
            else -> "📎"
        }
    }
}
