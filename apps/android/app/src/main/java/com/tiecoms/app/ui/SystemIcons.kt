package com.tiecoms.app.ui

import android.app.Activity
import android.content.res.Configuration
import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.core.view.WindowCompat

/**
 * CH125 · La hora y los íconos del teléfono: blancos mientras haya una pantalla oscura completa (la animación de entrada,
 * una llamada, un comunicado) y, al cerrarse, otra vez según el tema. El splash del sistema vuelve a poner lo del tema al
 * quitarse: por eso MainActivity llama a [apply] justo después.
 */
object SystemIcons {
    private var dark = 0

    internal fun enter(a: Activity) { dark++; apply(a) }
    internal fun leave(a: Activity) { dark = (dark - 1).coerceAtLeast(0); apply(a) }

    fun apply(a: Activity) {
        val night = a.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
        val onLight = dark == 0 && !night
        WindowCompat.getInsetsController(a.window, a.window.decorView).run { isAppearanceLightStatusBars = onLight; isAppearanceLightNavigationBars = onLight }
    }
}

/** Va dentro de una pantalla oscura completa de la propia actividad (los diálogos tienen su ventana). */
@Composable
internal fun WhiteSystemIcons() {
    val activity = LocalActivity.current ?: return
    DisposableEffect(activity) { SystemIcons.enter(activity); onDispose { SystemIcons.leave(activity) } }
}
