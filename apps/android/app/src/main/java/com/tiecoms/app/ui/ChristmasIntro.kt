package com.tiecoms.app.ui

import android.content.Context
import android.provider.Settings
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shadow
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tiecoms.app.R
import com.tiecoms.app.core.Seasonal
import java.time.LocalDate
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * CH102 Intro navideña (web: apps/web/src/seasonal.tsx + seasonal.css, aprobada): cielo nocturno con estrellas, nieve y
 * luna; Santa cruza en su trineo de derecha a izquierda; «Feliz Navidad» sube al centro; abajo, colinas de nieve y tres
 * pingüinos caminando. Todo dibujado en Canvas (sin imágenes). Se cierra sola (~6,2 s), al tocar o con «Saltar».
 * Con «quitar animaciones» (escala 0): escena quieta con el mensaje ~2,2 s.
 */
object ChristmasGate {
    private fun prefs(ctx: Context) = ctx.getSharedPreferences(Seasonal.PREFS, Context.MODE_PRIVATE)

    /** ¿Toca hoy? (temporada, sin apagar, no vista hoy en este dispositivo). No marca nada. */
    fun due(ctx: Context, today: LocalDate = LocalDate.now()): Boolean = runCatching {
        val p = prefs(ctx)
        Seasonal.shouldShowIntro(today, p.getString(Seasonal.KEY_SEEN, null), off(p))
    }.getOrDefault(false)

    /** "xmas_off" puede guardarse como booleano o como "1" (aún no hay ajuste en la app). */
    private fun off(p: android.content.SharedPreferences): Boolean =
        runCatching { p.getBoolean(Seasonal.KEY_OFF, false) }.getOrNull()
            ?: runCatching { p.getString(Seasonal.KEY_OFF, null) in setOf("1", "true") }.getOrDefault(false)

    fun markSeen(ctx: Context, today: LocalDate = LocalDate.now()) {
        runCatching { prefs(ctx).edit().putString(Seasonal.KEY_SEEN, Seasonal.seenValue(today)).apply() }
    }
}

// ---------- utilidades de animación (mismas curvas que el CSS) ----------
private val EaseInOut = CubicBezierEasing(0.42f, 0f, 0.58f, 1f)
private val Ease = CubicBezierEasing(0.25f, 0.1f, 0.25f, 1f)
private val FlyEase = CubicBezierEasing(0.35f, 0.05f, 0.4f, 1f)
private val RiseEase = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1f)

/** Mismo pseudoazar que la web: posiciones estables entre aperturas. */
private fun rnd(seed: Int): Float { val x = sin(seed * 9301.0 + 49297.0) * 233280.0; return (x - floor(x)).toFloat() }
private fun lerp(a: Float, b: Float, f: Float) = a + (b - a) * f

/** `animation: … ease-in-out infinite alternate` → 0..1..0. */
private fun alt(t: Float, period: Float, delay: Float = 0f, reverse: Boolean = false): Float {
    val ph = max(0f, t - delay) / period
    val c = floor(ph).toInt()
    val f = ph - c
    val v = EaseInOut.transform(if (c % 2 == 0) f else 1f - f)
    return if (reverse) 1f - v else v
}

private fun svg(d: String): Path = PathParser().parsePathString(d).toPath()

/** Trazos del SVG de la web (viewBox del trineo 340×110, del pingüino 60×80, de las colinas 1200×120). */
private object XmasPaths {
    val reins = svg("M118 62 C 150 50, 185 52, 210 58")
    val neck = svg("M40 16 l10 -12 l6 3 l-6 14z")
    val antlers = svg("M50 3 l-3 -9 M50 3 l3 -8 M47 -6 l-4 -2 M53 -5 l3 -4")
    val legsA = svg("M10 30 l-4 12 M18 31 l-1 12")
    val legsB = svg("M32 30 l4 12 M38 29 l6 11")
    val sleigh = svg("M20 58 h86 q16 0 16 -16 v-6 h-10 v6 q0 6 -6 6 h-80z")
    val runner = svg("M14 76 h100 q14 0 18 -10")
    val posts = svg("M30 60 v14 M96 60 v14")
    val beard = svg("M53 22 q9 16 18 0 q-2 10 -9 12 q-7 -2 -9 -12z")
    val hat = svg("M52 15 q10 -18 24 -4 l-4 2 q-8 -8 -18 4z")
    val wave = svg("M76 34 q10 -6 12 -16")
    val hills1 = svg("M0 70 Q 150 20 300 60 T 600 55 T 900 50 T 1200 60 V120 H0Z")
    val hills2 = svg("M0 90 Q 200 55 420 85 T 820 80 T 1200 88 V120 H0Z")
    val beak = svg("M27 27 l3 4 l3 -4z")
    val flipL = svg("M11 42 q-7 12 -3 20 q5 -6 6 -16z")
    val flipR = svg("M49 42 q7 12 3 20 q-5 -6 -6 -16z")
    val scarf = svg("M17 33 q13 7 26 0 v5 q-13 7 -26 0z")
    val pHat = svg("M17 14 q12 -20 27 -2 l2 3 q-14 -6 -29 -1z")
    val pTassel = svg("M42 12 q8 4 6 12")
}

private val Red = Color(0xFFD8352A)
private val Fur = Color(0xFF8A5A36)
private val Gold = Color(0xFFD9B45B)
private val Ink = Color(0xFF1F2430)
private val Orange = Color(0xFFF59E0B)

@Composable
fun ChristmasIntro(onDone: () -> Unit) {
    val ctx = LocalContext.current
    val still = remember {
        runCatching { Settings.Global.getFloat(ctx.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) }.getOrDefault(1f) == 0f
    }
    var t by remember { mutableFloatStateOf(0f) }
    var leaveAt by remember { mutableStateOf<Float?>(null) }
    val done by rememberUpdatedState(onDone)
    LaunchedEffect(Unit) {
        ChristmasGate.markSeen(ctx)
        val start = withFrameNanos { it }
        val auto = (if (still) Seasonal.STILL_MS else Seasonal.INTRO_MS) / 1000f
        val fade = Seasonal.FADE_OUT_MS / 1000f
        while (true) {
            t = (withFrameNanos { it } - start) / 1e9f
            if (leaveAt == null && t >= auto) leaveAt = auto
            val l = leaveAt
            if (l != null && t >= l + fade) { done(); break }
        }
    }
    val close = { if (leaveAt == null) leaveAt = t }
    BackHandler { close() }
    val a11y = stringResource(R.string.xmas_a11y)
    val skip = stringResource(R.string.xmas_skip)
    val density = LocalDensity.current

    BoxWithConstraints(
        Modifier.fillMaxSize()
            .graphicsLayer {
                val inA = if (still) 1f else Ease.transform((t / 0.6f).coerceIn(0f, 1f))
                val out = leaveAt?.let { Ease.transform(((t - it) / (Seasonal.FADE_OUT_MS / 1000f)).coerceIn(0f, 1f)) } ?: 0f
                alpha = inA * (1f - out)
                scaleX = 1f + 0.02f * out; scaleY = scaleX
            }
            .background(Color(0xFF08142B))
            .clickable(remember { MutableInteractionSource() }, indication = null, onClickLabel = skip) { close() }
            .semantics { paneTitle = a11y; contentDescription = a11y }
            .testTag("xmasIntro"),
    ) {
        val wDp = maxWidth.value
        val groundH = max(maxHeight.value * 0.26f, 150f).dp
        val messageTop = maxHeight * 0.42f
        // Cielo, luna, estrellas, nieve y el trineo (detrás del mensaje).
        Canvas(Modifier.fillMaxSize()) { drawSky(t, still); if (!still) drawSleighFlight(t) }
        // Mensaje: sube a los 1,2 s.
        Column(Modifier.fillMaxSize()) {
            Spacer(Modifier.fillMaxWidth().height(messageTop))
            Column(
                Modifier.fillMaxWidth().padding(horizontal = 16.dp).graphicsLayer {
                    val e = if (still) 1f else RiseEase.transform(((t - 1.2f) / 0.9f).coerceIn(0f, 1f))
                    alpha = e; translationY = (1f - e) * 14.dp.toPx(); scaleX = 0.96f + 0.04f * e; scaleY = scaleX
                },
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    stringResource(R.string.xmas_title), textAlign = TextAlign.Center, color = Color.White,
                    style = TextStyle(fontFamily = FontFamily.Serif, fontSize = (wDp * 0.07f).coerceIn(36f, 64f).sp, lineHeight = (wDp * 0.07f).coerceIn(36f, 64f).sp * 1.1f,
                        shadow = Shadow(Color(0x73FFDC8C), Offset(0f, with(density) { 2.dp.toPx() }), with(density) { 24.dp.toPx() })),
                )
                Text(
                    stringResource(R.string.xmas_sub), textAlign = TextAlign.Center, color = Color(0xFFCFE0FF),
                    fontSize = (wDp * 0.024f).coerceIn(14f, 18f).sp, modifier = Modifier.padding(top = 10.dp),
                )
            }
        }
        // Colinas de nieve y pingüinos (delante del mensaje).
        Canvas(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(groundH)) { drawGround(t, still) }
        Box(
            Modifier.align(Alignment.TopEnd).windowInsetsPadding(WindowInsets.statusBars).padding(top = 12.dp, end = 16.dp)
                .minimumInteractiveComponentSize()
                .clip(RoundedCornerShape(50)).background(Color.White.copy(alpha = 0.08f))
                .border(1.dp, Color.White.copy(alpha = 0.35f), RoundedCornerShape(50))
                .clickable(role = Role.Button) { close() }
                .padding(horizontal = 14.dp, vertical = 6.dp)
                .testTag("xmasSkip"),
        ) { Text(skip, color = Color.White, fontSize = 13.sp) }
    }
}

// ---------- cielo ----------
private fun DrawScope.drawSky(t: Float, still: Boolean) {
    val w = size.width; val h = size.height
    // radial-gradient(120% 80% at 50% 0%, #1d3b6b, #0f2347 45%, #08142b): elipse = círculo estirado en x.
    val ry = h * 0.8f
    val sx = (w * 1.2f) / ry
    withTransform({ scale(sx, 1f, pivot = Offset(w / 2f, 0f)) }) {
        val half = w / 2f / sx
        drawRect(
            Brush.radialGradient(0f to Color(0xFF1D3B6B), 0.45f to Color(0xFF0F2347), 1f to Color(0xFF08142B), center = Offset(w / 2f, 0f), radius = ry),
            topLeft = Offset(w / 2f - half, 0f), size = Size(half * 2f, h),
        )
    }
    // Estrellas (una de cada cinco con destello en cruz).
    val px = 1.dp.toPx()
    for (i in 0 until 46) {
        val s = 0.5f + rnd(i + 7) * 1.2f
        val r = s * 2f * px
        val c = Offset(rnd(i) * w + r, rnd(i + 99) * 0.62f * h + r)
        val v = if (still) 0.6f else alt(t, 1.2f, rnd(i + 3) * 2.4f)
        val op = lerp(0.35f, 1f, v)
        val k = lerp(0.8f, 1.15f, v)
        val glow = r * k + s * 6f * px * k
        drawCircle(Brush.radialGradient(listOf(Color.White.copy(alpha = 0.9f * op), Color.Transparent), center = c, radius = glow), glow, c)
        drawCircle(Color.White.copy(alpha = op), r * k, c)
        if ((i + 1) % 5 == 0) {
            val l = s * 8f * px * k
            drawLine(Color.White.copy(alpha = op), Offset(c.x - l, c.y), Offset(c.x + l, c.y), 1.5f * px, StrokeCap.Round)
            drawLine(Color.White.copy(alpha = op), Offset(c.x, c.y - l), Offset(c.x, c.y + l), 1.5f * px, StrokeCap.Round)
        }
    }
    // Luna arriba a la derecha, con halo.
    val d = 74.dp.toPx()
    val tl = Offset(w - w * 0.12f - d, h * 0.09f)
    val mc = tl + Offset(d / 2f, d / 2f)
    val halo = d / 2f + 78.dp.toPx()
    drawCircle(Brush.radialGradient(0.3f to Color(0x40FFF0B4), 1f to Color.Transparent, center = mc, radius = halo), halo, mc)
    drawCircle(Brush.radialGradient(0f to Color(0xFFFFFBE6), 0.6f to Color(0xFFF3E3A1), 1f to Color(0xFFE8D27A), center = tl + Offset(d * 0.35f, d * 0.35f), radius = d * 0.92f), d / 2f, mc)
    // Nieve.
    if (!still) for (i in 0 until 60) {
        val dur = 5f + rnd(i + 11) * 6f
        val p = ((t + rnd(i + 21) * 8f) / dur).let { it - floor(it) }
        val z = (2f + rnd(i + 17) * 4f) * px
        val x = rnd(i + 300) * w + p * (rnd(i + 5) - 0.5f) * 80f * px
        val y = -10f * px + p * (h * 1.1f)
        drawCircle(Color.White.copy(alpha = 0.85f), z / 2f, Offset(x + z / 2f, y + z / 2f))
    }
}

// ---------- trineo ----------
private fun DrawScope.drawSleighFlight(t: Float) {
    val w = size.width; val h = size.height
    val sw = min(340.dp.toPx(), w * 0.46f)
    val sc = sw / 340f
    val sh = 110f * sc
    // xmas-fly: 5,6 s desde 0,3 s; 0 % → 50 % → 100 % (la curva va por tramo, como en CSS).
    val fly = ((t - 0.3f) / 5.6f).coerceIn(0f, 1f)
    val xs = floatArrayOf(w * 1.05f, w * 0.40f, -380.dp.toPx())
    val ys = floatArrayOf(40.dp.toPx(), -10.dp.toPx(), 30.dp.toPx())
    val rs = floatArrayOf(-4f, 2f, -3f)
    val seg = if (fly < 0.5f) 0 else 1
    val e = FlyEase.transform(if (seg == 0) fly / 0.5f else (fly - 0.5f) / 0.5f)
    val x = lerp(xs[seg], xs[seg + 1], e)
    val y = h * 0.18f + lerp(ys[seg], ys[seg + 1], e)
    val rot = lerp(rs[seg], rs[seg + 1], e)
    withTransform({
        translate(x, y)
        rotate(rot, pivot = Offset(sw / 2f, sh / 2f))
        // scaleX(-1): los renos van adelante (a la izquierda).
        scale(-sc, sc, pivot = Offset.Zero)
        translate(-340f, 0f)
    }) { drawSleigh(t) }
}

private fun DrawScope.drawSleigh(t: Float) {
    drawPath(XmasPaths.reins, Color(0xFF7A4B2A), style = Stroke(1.6f))
    for (i in 0..1) {
        val bob = -4f * alt(t, 0.5f, i * 0.25f)
        translate(200f + i * 70f, 38f + i * 4f + bob) {
            drawOval(Fur, Offset(2f, 12f), Size(44f, 20f))
            drawPath(XmasPaths.neck, Fur)
            drawCircle(Fur, 6f, Offset(54f, 8f))
            drawCircle(if (i == 1) Color(0xFFFF3B30) else Color(0xFF3B2414), 2.4f, Offset(59f, 9f))
            drawPath(XmasPaths.antlers, Color(0xFF5A3A20), style = Stroke(1.8f, cap = StrokeCap.Round))
            rotate(lerp(-18f, 18f, alt(t, 0.35f)), pivot = Offset(12f, 30f)) {
                drawPath(XmasPaths.legsA, Color(0xFF6B4428), style = Stroke(3f, cap = StrokeCap.Round))
            }
            rotate(lerp(-18f, 18f, alt(t, 0.35f, reverse = true)), pivot = Offset(38f, 29f)) {
                drawPath(XmasPaths.legsB, Color(0xFF6B4428), style = Stroke(3f, cap = StrokeCap.Round))
            }
        }
    }
    drawPath(XmasPaths.sleigh, Brush.verticalGradient(listOf(Color(0xFFE2473A), Color(0xFFA8231A)), startY = 36f, endY = 58f))
    drawPath(XmasPaths.runner, Gold, style = Stroke(4f, cap = StrokeCap.Round))
    drawPath(XmasPaths.posts, Gold, style = Stroke(3f))
    // Santa saludando.
    drawCircle(Red, 17f, Offset(62f, 36f))
    drawCircle(Color(0xFFF6D2B5), 10f, Offset(62f, 18f))
    drawPath(XmasPaths.beard, Color.White)
    drawPath(XmasPaths.hat, Red)
    drawCircle(Color.White, 3.4f, Offset(78f, 12f))
    drawRoundRect(Color.White, Offset(51f, 13f), Size(22f, 4f), androidx.compose.ui.geometry.CornerRadius(2f))
    rotate(lerp(0f, -25f, alt(t, 0.4f)), pivot = Offset(76f, 34f)) {
        drawPath(XmasPaths.wave, Red, style = Stroke(6f, cap = StrokeCap.Round))
    }
    // Saco de regalos.
    drawCircle(Color(0xFF6B4D2E), 13f, Offset(32f, 38f))
    drawRoundRect(Color(0xFF2F9E6A), Offset(24f, 22f), Size(10f, 9f), androidx.compose.ui.geometry.CornerRadius(1.5f))
    drawRoundRect(Color(0xFFF2B632), Offset(34f, 20f), Size(9f, 10f), androidx.compose.ui.geometry.CornerRadius(1.5f))
    // Estela de destellos.
    for (i in 0..5) {
        drawCircle(Color(0xFFFFE9A8).copy(alpha = lerp(0.2f, 1f, alt(t, 0.6f, i * 0.08f))), 2.6f - i * 0.3f, Offset(-6f - i * 14f, 62f + (i % 2) * 6f))
    }
}

// ---------- suelo y pingüinos ----------
private fun DrawScope.drawGround(t: Float, still: Boolean) {
    val w = size.width; val h = size.height
    scale(w / 1200f, h / 120f, pivot = Offset.Zero) {
        drawPath(XmasPaths.hills1, Color(0xFFEEF4FB))
        drawPath(XmasPaths.hills2, Color.White)
    }
    if (still) return
    val px = 1.dp.toPx()
    // xmas-walk: 6,2 s lineal desde 0,4 s, de -200 px a min(78 vw, 900 px).
    val walk = ((t - 0.4f) / 6.2f).coerceIn(0f, 1f)
    val x0 = lerp(-200f * px, min(w * 0.78f, 900f * px), walk)
    val bottom = h - h * 0.08f
    data class P(val hat: Boolean, val scarf: Boolean, val delay: Float, val k: Float)
    listOf(P(true, false, 0f, 1f), P(false, true, 0.35f, 0.85f), P(false, false, 0.7f, 0.7f)).forEachIndexed { i, p ->
        withTransform({
            translate(x0 + i * 66f * px, bottom - 80f * px)
            scale(px, px, pivot = Offset.Zero)
            scale(p.k, p.k, pivot = Offset(30f, 80f))
        }) { drawPenguin(t, p.delay, p.hat, p.scarf) }
    }
}

private fun DrawScope.drawPenguin(t: Float, delay: Float, hat: Boolean, scarf: Boolean) {
    rotate(lerp(-7f, 7f, alt(t, 0.42f, delay)), pivot = Offset(30f, 74f)) {
        drawOval(Ink, Offset(10f, 22f), Size(40f, 52f))
        drawOval(Color.White, Offset(17f, 32f), Size(26f, 40f))
        drawCircle(Ink, 15f, Offset(30f, 22f))
        drawOval(Color.White, Offset(20f, 16f), Size(20f, 18f))
        drawCircle(Ink, 2.2f, Offset(25.5f, 22f)); drawCircle(Ink, 2.2f, Offset(34.5f, 22f))
        drawCircle(Color.White, 0.7f, Offset(26.2f, 21.3f)); drawCircle(Color.White, 0.7f, Offset(35.2f, 21.3f))
        drawPath(XmasPaths.beak, Orange)
        drawOval(Color(0xFFFFB4B4).copy(alpha = 0.7f), Offset(19.4f, 27.4f), Size(5.2f, 3.2f))
        drawOval(Color(0xFFFFB4B4).copy(alpha = 0.7f), Offset(35.4f, 27.4f), Size(5.2f, 3.2f))
        rotate(lerp(-12f, 14f, alt(t, 0.42f, delay)), pivot = Offset(10f, 42f)) { drawPath(XmasPaths.flipL, Ink) }
        rotate(lerp(-12f, 14f, alt(t, 0.42f, delay, reverse = true)), pivot = Offset(50f, 42f)) { drawPath(XmasPaths.flipR, Ink) }
        if (scarf) {
            drawPath(XmasPaths.scarf, Red)
            drawRoundRect(Red, Offset(34f, 36f), Size(6f, 12f), androidx.compose.ui.geometry.CornerRadius(2f))
        }
        if (hat) {
            drawPath(XmasPaths.pHat, Red)
            drawPath(XmasPaths.pTassel, Red, style = Stroke(5f, cap = StrokeCap.Round))
            drawCircle(Color.White, 3.6f, Offset(48f, 25f))
            drawRoundRect(Color.White, Offset(15f, 12f), Size(30f, 5f), androidx.compose.ui.geometry.CornerRadius(2.5f))
        }
    }
    drawOval(Orange, Offset(17f, 72.4f - 3f * alt(t, 0.42f, delay)), Size(12f, 5.2f))
    drawOval(Orange, Offset(31f, 72.4f - 3f * alt(t, 0.42f, delay, reverse = true)), Size(12f, 5.2f))
}
