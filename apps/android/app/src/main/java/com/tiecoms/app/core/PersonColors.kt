package com.tiecoms.app.core

/**
 * Color estable por persona (quién escribió qué en grupos): se deriva del id con FNV-1a 32 bits,
 * así es el mismo en cada sesión y en cada plataforma. Paleta de 8 colores accesibles con texto blanco,
 * sin naranja (el naranja es de mis burbujas).
 */
object PersonColors {
    /** ARGB, idéntica a PERSON_COLORS de la web (apps/web/src/ui.tsx): avatares con iniciales blancas. */
    val LIGHT = longArrayOf(0xFF2F6FDB, 0xFF1A7F51, 0xFF7C4DDB, 0xFF0A7C87, 0xFFB83280, 0xFF4C51BF, 0xFF52606D, 0xFFC53030)
    /** Mismo tono aclarado (mezcla 45 % con blanco) para el nombre del autor sobre fondo oscuro. */
    val DARK = LongArray(LIGHT.size) { i -> lighten(LIGHT[i], 0.45) }

    /** FNV-1a de 32 bits sobre el id en minúsculas, módulo 8 (como personColor de la web). */
    fun index(id: String): Int {
        var h = 0x811C9DC5L
        for (ch in id.lowercase()) { h = h xor ch.code.toLong(); h = (h * 0x01000193L) and 0xFFFFFFFFL }
        return (h % LIGHT.size).toInt()
    }

    fun light(id: String): Long = LIGHT[index(id)]
    fun dark(id: String): Long = DARK[index(id)]

    private fun lighten(argb: Long, t: Double): Long {
        fun ch(shift: Int): Long { val c = (argb shr shift) and 0xFF; return Math.round(c + (255 - c) * t) and 0xFF }
        return (0xFFL shl 24) or (ch(16) shl 16) or (ch(8) shl 8) or ch(0)
    }
}

/** Color de un grupo, el mismo en web, iOS y Android (docs/AGENDA-COLORES.md): el «#» de un grupo de mi gente. */
object GroupColors {
    /** Fondo y letra. */
    data class Tone(val fill: Long, val ink: Long)
    val LIGHT = listOf(Tone(0xFFDCE8FB, 0xFF1E4E9C), Tone(0xFFD7F0E2, 0xFF17603D), Tone(0xFFE9DEFB, 0xFF5B32A8), Tone(0xFFD3EEF0, 0xFF0A5F67), Tone(0xFFFBDDEB, 0xFF962868),
        Tone(0xFFFDE8CF, 0xFF8A4B0B), Tone(0xFFE2E4F8, 0xFF3C4196), Tone(0xFFF9DADA, 0xFF9B2525), Tone(0xFFEEF3C9, 0xFF5B6412), Tone(0xFFF6EDC4, 0xFF735600))
    /** Los mismos diez tonos para el tema oscuro. */
    val DARK = listOf(Tone(0xFF1F2C42, 0xFF98AED1), Tone(0xFF1D3125, 0xFF90B3A2), Tone(0xFF312345, 0xFFB4A1D7), Tone(0xFF193132, 0xFF8EB5B9), Tone(0xFF432032, 0xFFCF9CBA),
        Tone(0xFF3F2B16, 0xFFC7A98A), Tone(0xFF282840, 0xFFA5A8CF), Tone(0xFF441F1E, 0xFFD19B9B), Tone(0xFF313218, 0xFFB0B58D), Tone(0xFF382E13, 0xFFBCAE85))

    /** h = h·31 + cada carácter (UTF-16) del id, en 32 bits sin signo, módulo 10. */
    fun index(id: String): Int = (id.fold(0) { h, ch -> h * 31 + ch.code }.toUInt() % LIGHT.size.toUInt()).toInt()
}

/** Agrupado de rachas: nombre y avatar solo en el primer mensaje de una racha del mismo autor (< 5 min). */
object Runs {
    const val WINDOW_MS = 5 * 60_000L

    /** [prevAlias] y [alias]: con qué alias firmaron. Quienes escriben en anónimo comparten autor: dos alias seguidos son dos personas. */
    fun startsRun(prevAuthor: String?, prevKind: String?, prevAtMs: Long?, author: String, kind: String, atMs: Long, reply: Boolean, forwarded: Boolean,
                  prevAlias: String? = null, alias: String? = null): Boolean {
        if (kind == "system") return false
        if (prevAuthor == null || prevKind == "system" || prevKind == null || prevAtMs == null) return true
        if (prevAuthor != author || prevAlias != alias || reply || forwarded) return true
        return atMs - prevAtMs >= WINDOW_MS
    }
}
