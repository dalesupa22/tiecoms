package com.tiecoms.app.core

import java.time.Instant
import java.time.LocalDate
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull

/**
 * CH102 Comunicados (docs/COMUNICADOS.md): escenas y avisos que el equipo de chaggu prende, cambia y apaga desde el
 * panel, sin otra versión de la app. GET /announcements/active?platform=android&signedIn=0|1 (público, sin token).
 */
@Serializable
data class AnnouncementDTO(
    val id: String = "",
    /** Sube cuando el panel pide «volver a mostrarlo»: lo visto se guarda por id + revisión. */
    val revision: Int = 0,
    /** scene | html */
    val kind: String = "scene",
    val scene: String? = null,
    /** Completo (el servidor ya aplicó los valores por defecto); igual se vuelven a aplicar aquí. */
    val params: JsonObject? = null,
    /** Solo html: ruta relativa al API de la página aislada. */
    val frameUrl: String? = null,
    /** once | daily | every_open */
    val frequency: String = "daily",
    val startsAt: String? = null,
    val endsAt: String? = null,
    val priority: Int = 0,
    val signedOut: Boolean = false,
)

@Serializable
data class ActiveAnnouncementsDTO(val announcements: List<AnnouncementDTO> = emptyList())

/** Texto en español e inglés; un inglés vacío usa el español. */
data class LocalizedText(val es: String, val en: String) {
    fun pick(lang: String): String = if (lang == "en" && en.isNotBlank()) en else es
}

/** Parámetros de la escena `christmas` (packages/contracts ChristmasParams). Lo que falte o no sea válido toma el valor por defecto. */
data class ChristmasParams(
    val title: LocalizedText = LocalizedText("Feliz Navidad", "Merry Christmas"),
    val subtitle: LocalizedText = LocalizedText("de parte de todo el equipo de chaggu ✨", "from all of us at chaggu ✨"),
    val durationMs: Long = 6_200,
    /** Degradado del cielo (ARGB): arriba, medio, abajo. */
    val sky: List<Long> = listOf(0xFF1D3B6B, 0xFF0F2347, 0xFF08142B),
    val stars: Int = 46,
    val snow: Int = 60,
    val moon: Boolean = true,
    val sleigh: Boolean = true,
    /** 0 a 3, en este orden: gorro, bufanda, pequeño. */
    val penguins: Int = 3,
    val logoHat: Boolean = true,
) {
    companion object {
        val DEFAULT = ChristmasParams()
        private val HEX = Regex("^#[0-9a-fA-F]{6}$")

        fun parse(o: JsonObject?): ChristmasParams {
            val d = DEFAULT
            if (o == null) return d
            fun prim(k: String) = o[k] as? JsonPrimitive
            fun int(k: String, def: Int, min: Int, max: Int): Int =
                prim(k)?.takeIf { !it.isString }?.doubleOrNull?.toInt()?.coerceIn(min, max) ?: def
            fun bool(k: String, def: Boolean) = prim(k)?.takeIf { !it.isString }?.booleanOrNull ?: def
            fun text(k: String, def: LocalizedText): LocalizedText {
                val t = o[k] as? JsonObject ?: return def
                fun s(l: String) = (t[l] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.trim()?.take(160).orEmpty()
                val es = s("es").ifBlank { def.es }
                return LocalizedText(es, s("en"))
            }
            val sky = (o["sky"] as? JsonArray)?.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content?.takeIf(HEX::matches) }
                ?.takeIf { it.size == 3 }?.map { 0xFF000000L or it.substring(1).toLong(16) } ?: d.sky
            return ChristmasParams(
                title = text("title", d.title), subtitle = text("subtitle", d.subtitle),
                durationMs = int("durationMs", d.durationMs.toInt(), 2_500, 20_000).toLong(),
                sky = sky,
                stars = int("stars", d.stars, 0, 120), snow = int("snow", d.snow, 0, 150),
                moon = bool("moon", d.moon), sleigh = bool("sleigh", d.sleigh),
                penguins = int("penguins", d.penguins, 0, 3), logoHat = bool("logoHat", d.logoHat),
            )
        }
    }
}

object Announcements {
    /** SharedPreferences: lo visto (ann.<id>.<revision>), el apagado y la última respuesta. */
    const val PREFS = "chaggu_seasonal"
    const val KEY_OFF = "ann_off"
    /** Apagado anterior de la intro navideña (compatibilidad). */
    const val KEY_LEGACY_OFF = "xmas_off"
    const val KEY_CACHE = "ann_cache"
    const val FETCH_TIMEOUT_MS = 4_000L
    const val HTML_MAX_MS = 30_000L
    /** Con «quitar animaciones»: escena quieta, solo el mensaje. */
    const val STILL_MS = 2_200L
    const val FADE_OUT_MS = 500L

    /** Escenas que esta versión sabe dibujar; las demás se saltan (app vieja). */
    val SCENES = setOf("christmas")

    fun seenKey(a: AnnouncementDTO) = "ann.${a.id}.${a.revision}"
    fun seenValue(today: LocalDate): String = today.toString()

    fun parse(json: String?): List<AnnouncementDTO> =
        json?.let { runCatching { TcJson.decodeFromString(ActiveAnnouncementsDTO.serializer(), it).announcements }.getOrNull() }.orEmpty()

    fun canShow(a: AnnouncementDTO): Boolean = a.id.isNotBlank() && when (a.kind) {
        "scene" -> a.scene in SCENES
        "html" -> !a.frameUrl.isNullOrBlank()
        else -> false
    }

    /** ¿Vigente ahora? (para la respuesta guardada; la del servidor ya viene filtrada). Fechas inválidas = no. */
    fun inWindow(a: AnnouncementDTO, now: Instant): Boolean {
        val s = a.startsAt?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: return false
        val e = a.endsAt?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: return false
        return !now.isBefore(s) && now.isBefore(e)
    }

    /** Frecuencia: once = una sola vez; daily = una vez por día local; every_open = cada vez (desconocida = daily). */
    fun due(a: AnnouncementDTO, seen: String?, today: LocalDate): Boolean = when (a.frequency) {
        "every_open" -> true
        "once" -> seen == null
        else -> seen != seenValue(today)
    }

    /**
     * El primero (en el orden del servidor, por prioridad) que esta app sabe mostrar y que toca según su frecuencia.
     * Con [forceId] (vista previa del panel) se muestra ese aunque ya se haya visto o esté apagado.
     */
    fun pick(list: List<AnnouncementDTO>, today: LocalDate, off: Boolean, seen: (String) -> String?, forceId: String? = null): AnnouncementDTO? {
        if (!forceId.isNullOrBlank()) return list.firstOrNull { it.id == forceId && canShow(it) }
        if (off) return null
        return list.firstOrNull { canShow(it) && due(it, seen(seenKey(it)), today) }
    }

    /** Lista a usar: la del servidor si llegó; si no, la guardada filtrada por sus fechas. */
    fun choose(fresh: List<AnnouncementDTO>?, cachedJson: String?, now: Instant): List<AnnouncementDTO> =
        fresh ?: parse(cachedJson).filter { inWindow(it, now) }

    /** Fragmento que recibe una página html: idioma, plataforma, tema y movimiento. */
    fun frameFragment(lang: String, dark: Boolean, reducedMotion: Boolean): String =
        "#lang=$lang&platform=android&theme=${if (dark) "dark" else "light"}&reducedMotion=${if (reducedMotion) 1 else 0}"
}
