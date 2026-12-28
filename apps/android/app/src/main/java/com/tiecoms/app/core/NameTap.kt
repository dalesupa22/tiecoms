package com.tiecoms.app.core

/**
 * CH125 · Tocar el nombre de una empresa en una fila de la lista (docs/GRUPOS.md, «Tocar una fila»; name-tap.ts de la web y
 * NameTap.swift de iOS).
 *
 * Manda abrir el chat. Solo las letras del nombre abren su perfil, y solo con un toque corto y quieto: un dedo que se queda, que
 * se mueve o que cae pegado al título quería el chat. Ante la duda, el chat.
 */
object NameTap {
    /** Cuánto duró el dedo abajo y qué tan lejos llegó de donde cayó (dp). */
    data class Touch(val ms: Long, val moved: Float)

    const val LONGEST_MS = 400L
    const val FARTHEST_DP = 8f
    /** La parte de arriba de las letras, pegada al título, que sigue siendo del chat. */
    const val STRIP = .3f

    /**
     * ¿Ese toque abre el perfil? [x], [y]: dónde cayó, desde la esquina de las letras, que miden [width] × [height] en la misma
     * unidad. [touch] null: no se alcanzó a ver el dedo, así que el chat. [lines]: en una fila de un solo renglón el nombre queda en
     * medio de todo, y ahí un dedo nunca lo abre.
     */
    fun opens(touch: Touch?, x: Float, y: Float, width: Float, height: Float, lines: Int = 2): Boolean =
        touch != null && lines > 1 && x >= 0 && x < width && y >= height * STRIP && y < height && touch.ms in 0 until LONGEST_MS && touch.moved < FARTHEST_DP
}
