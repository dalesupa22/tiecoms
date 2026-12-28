package com.tiecoms.app.core

import kotlinx.serialization.Serializable
import java.util.Locale

/**
 * CH125 · Escribir con un alias en un grupo (docs/CH125-COMUNIDADES-Y-RESPUESTAS.md; Alias de iOS y ui.tsx de la web). Aquí
 * solo se lee: escribir en anónimo se hace en la web.
 *
 * El servidor manda una sola cuenta para todas esas personas y, en cada mensaje, el alias con el que firmó. Se ve el alias
 * y nada más: no abre perfil, directo ni llamada, y dos alias seguidos son dos personas.
 */
@Serializable
data class AnonAliasDTO(val key: String = "", val name: String = "", val nameEn: String = "", val emoji: String = "", val color: String = "") {
    /** Su nombre en el idioma de la app; sin traducción, el que hay. */
    val shown: String get() = if (nameEn.isBlank() || Locale.getDefault().language == "es") name else nameEn
    /** Como firma en un aviso, donde no va su cara (igual que el push del servidor): «🐺 Lobo coral». */
    val signature: String get() = listOf(emoji, shown).filter { it.isNotBlank() }.joinToString(" ")
}

/** GET /anon/conversations/:id/me. De aquí solo se usan las claves de mis alias de estos días: los que ya usé y el de hoy, que es el mismo aunque todavía no haya escrito con él. */
@Serializable
data class AnonMineDTO(val mine: List<String> = emptyList(), val alias: AnonAliasDTO? = null) {
    val keys: Set<String> get() = (mine + alias?.key.orEmpty()).filterTo(LinkedHashSet()) { it.isNotEmpty() }
}

object Alias {
    /** Autor de todos los mensajes anónimos. Es uno solo para todas las personas: no es nadie, no tiene perfil ni directo. */
    const val USER_ID = "0a9a9a9a-0000-4000-8000-0000000000a0"
    /** Los dos avisos que el servidor escribe en español cuando el grupo permite escribir en anónimo o lo quita. */
    const val NOTICE_ON = "Ahora aquí puedes escoger si escribes con tu nombre o en anónimo."
    const val NOTICE_OFF = "Aquí ya no se puede escribir en anónimo."

    /** ¿Lo escribí yo? También con un alias: [own] son las claves de los míos en ese chat. */
    fun isMine(m: MessageDTO, me: String?, own: Set<String>): Boolean = m.authorId == me || m.anon != null && m.anon.key in own
    /** Quién firma un mensaje: su alias o la persona; null si ya no está. */
    fun author(d: BootstrapDTO?, m: MessageDTO): String? = m.anon?.shown ?: Names.person(d, m.authorId)?.name
    /** Para la segunda línea de una lista: el alias completo («Lobo» a secas no dice cuál) o el primer nombre. */
    fun authorShort(d: BootstrapDTO?, h: LastHumanPreviewDTO): String? = h.anon?.shown ?: Names.person(d, h.authorId)?.name?.let { CompanySetup.firstName(it) }
    /** De quién es una notificación para el sistema: cada alias es otra persona aunque la cuenta sea la misma. */
    fun senderKey(authorId: String?, name: String): String = authorId?.takeIf { it.isNotBlank() }?.let { if (it == USER_ID) "$it|$name" else it } ?: name
}
