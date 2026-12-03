package com.tiecoms.app.core

import java.time.LocalDate

/**
 * CH102 Temporada navideña (web: apps/web/src/seasonal.tsx): del 1 de diciembre al 6 de enero (hora local), al abrir
 * chaggu sale la intro una vez al día por dispositivo. Lógica pura; las preferencias las lee la UI.
 */
object Seasonal {
    /** SharedPreferences de la intro: fecha (yyyy-MM-dd) de la última vez y el apagado ("1"/true). */
    const val PREFS = "chaggu_seasonal"
    const val KEY_SEEN = "xmas_seen"
    const val KEY_OFF = "xmas_off"

    /** Duraciones de la intro (ms): con movimiento ~6,2 s; con «quitar animaciones», escena quieta ~2,2 s; el fundido de salida dura 0,5 s. */
    const val INTRO_MS = 6_200L
    const val STILL_MS = 2_200L
    const val FADE_OUT_MS = 500L

    fun isChristmasSeason(d: LocalDate): Boolean =
        (d.monthValue == 12 && d.dayOfMonth >= 1) || (d.monthValue == 1 && d.dayOfMonth <= 6)

    /** ¿Toca la intro hoy? En temporada, sin apagar y si hoy no se vio todavía en este dispositivo. */
    fun shouldShowIntro(today: LocalDate, lastSeen: String?, off: Boolean): Boolean =
        !off && isChristmasSeason(today) && lastSeen != today.toString()

    /** Lo que se guarda en [KEY_SEEN] al mostrarla. */
    fun seenValue(today: LocalDate): String = today.toString()
}
