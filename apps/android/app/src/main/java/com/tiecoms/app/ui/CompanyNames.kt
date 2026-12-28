package com.tiecoms.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.AlignmentLine
import androidx.compose.ui.layout.FirstBaseline
import androidx.compose.ui.layout.IntrinsicMeasurable
import androidx.compose.ui.layout.IntrinsicMeasureScope
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.MeasurePolicy
import androidx.compose.ui.layout.MeasureResult
import androidx.compose.ui.layout.MeasureScope
import androidx.compose.ui.layout.Placeable
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.layout.onPlaced
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tiecoms.app.core.Companies
import com.tiecoms.app.core.Company
import com.tiecoms.app.core.NameTap
import com.tiecoms.app.core.WhoPiece
import com.tiecoms.app.core.WithWho
import kotlin.math.ceil
import kotlin.math.floor

// CH125 · El nombre de una empresa que se puede tocar (docs/GRUPOS.md, «Tocar una fila de la lista») y cómo se reparte su renglón.

/**
 * Decide si tocar una fila abre el chat o el perfil de una empresa. La fila es un solo botón: esto solo mira el dedo (no lo consume ni lo
 * retrasa, así que deslizar, mantener presionado y TalkBack siguen igual) y, cuando la fila responde, dice si cayó en un nombre. La regla
 * está en core/NameTap.kt.
 */
@Stable
internal class NameTouch {
    private class Letters(val company: Company, val at: LayoutCoordinates)
    private var row: LayoutCoordinates? = null
    private val names = LinkedHashMap<String, Letters>()
    /** Solo mientras el dedo se levanta: quien abre la fila sin tocarla (TalkBack, teclado) no hereda el toque de antes. */
    private var finger: NameTap.Touch? = null
    private var where = Offset.Zero

    /** La fila entera: aquí se mira el dedo. Va antes de su `clickable`. */
    fun row(): Modifier = Modifier.onPlaced { row = it }.pointerInput(this) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            var far = 0f
            do {
                val e = awaitPointerEvent(PointerEventPass.Initial)
                val me = e.changes.firstOrNull { it.id == down.id }
                // Un segundo dedo: ya no es un toque.
                far = if (me == null || e.changes.size > 1) Float.POSITIVE_INFINITY else maxOf(far, (me.position - down.position).getDistance() / density)
                if (me != null && !me.pressed) {
                    where = down.position
                    finger = NameTap.Touch(me.uptimeMillis - down.uptimeMillis, far)
                    // La fila responde entre la primera vuelta de este evento y la última.
                    try { awaitPointerEvent(PointerEventPass.Final) } finally { finger = null }
                }
            } while (me != null && me.pressed)
        }
    }

    /** Las letras de una empresa dentro de la fila. */
    fun letters(co: Company): Modifier = Modifier.onPlaced { names[co.id] = Letters(co, it) }

    /** Dónde están ahora, medido desde la esquina de la fila. */
    private fun rect(at: LayoutCoordinates): Rect? = row?.takeIf { it.isAttached && at.isAttached }?.localBoundingBoxOf(at, clipBounds = false)

    /** La empresa en cuyo nombre cayó el dedo, si el toque fue claro. null: se abre el chat. */
    fun company(): Company? = names.values.firstOrNull { l -> rect(l.at)?.let { r -> NameTap.opens(finger, where.x - r.left, where.y - r.top, r.width, r.height) } == true }?.company
}

// ---------- El renglón ----------
/** El segundo renglón de una fila: con quién es y lo último que se dijo. */
internal val secondLine: TextStyle @Composable @ReadOnlyComposable get() = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp, lineHeight = 18.sp)

/** Lo que mide un renglón de piezas puestas una tras otra y alineadas por su letra. */
private fun MeasureScope.line(parts: List<Placeable>, gap: Int, limits: Constraints): MeasureResult {
    fun base(p: Placeable) = p[FirstBaseline].takeIf { it != AlignmentLine.Unspecified }
    val top = parts.mapNotNull { base(it) }.maxOrNull() ?: 0
    val height = parts.maxOfOrNull { p -> base(p)?.let { top - it + p.height } ?: p.height } ?: 0
    // Si midiera menos de lo que le dan, Compose lo centraría.
    return layout(maxOf(limits.minWidth, parts.sumOf { it.width } + gap * maxOf(0, parts.size - 1)), maxOf(limits.minHeight, height), mapOf(FirstBaseline to top)) {
        var x = 0
        for (p in parts) { p.placeRelative(x, base(p)?.let { top - it } ?: ((height - p.height) / 2)); x += p.width + gap }
    }
}
private fun List<IntrinsicMeasurable>.ideal(): List<Float> = map { it.maxIntrinsicWidth(Constraints.Infinity).toFloat() }

/**
 * El nombre de cada empresa con su color. Con varias se recorta cada nombre y nunca el «+ 2» ni el «· interno»: que son más de una, o que
 * ella no lo ve, es lo que hay que ver. [touch]: en una fila, tocar un nombre abre esa empresa; null: solo se leen.
 */
@Composable
internal fun WithWhoText(with: WithWho, touch: NameTouch?, modifier: Modifier = Modifier, style: TextStyle = secondLine) {
    val gray = MaterialTheme.colorScheme.onSurfaceVariant
    val bold = style.copy(fontWeight = FontWeight.SemiBold)
    val pieces = with.pieces
    val first = if (with.lock) 1 else 0
    Layout(modifier = modifier, content = {
        if (with.lock) Icon(Icons.Filled.Lock, null, Modifier.padding(end = 3.dp).size(12.dp), tint = gray)
        for (p in pieces) when (p) {
            is WhoPiece.Plain -> Text(p.text, color = gray, style = bold, maxLines = 1, softWrap = false)
            is WhoPiece.Of -> Text(p.text, color = if (with.lock) gray else p.company.ink, style = bold, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = (if (touch == null) Modifier else remember(touch, p.company) { touch.letters(p.company) }).testTag("name-" + p.company.id))
        }
    }, measurePolicy = object : MeasurePolicy {
        override fun MeasureScope.measure(measurables: List<Measurable>, constraints: Constraints): MeasureResult {
            val ideal = measurables.ideal()
            val names = ideal.indices.filter { pieces.getOrNull(it - first) is WhoPiece.Of }
            val widths = ideal.toFloatArray()
            if (constraints.hasBoundedWidth) {
                val room = constraints.maxWidth - ideal.indices.filter { it !in names }.sumOf { ideal[it].toDouble() }.toFloat()
                Companies.fit(room, names.map { ideal[it] }).forEachIndexed { i, w -> widths[names[i]] = w }
            }
            return line(measurables.mapIndexed { i, m -> m.measure(Constraints(maxWidth = floor(widths[i]).toInt())) }, 0, constraints)
        }
        override fun IntrinsicMeasureScope.maxIntrinsicWidth(measurables: List<IntrinsicMeasurable>, height: Int): Int = ceil(measurables.ideal().sum()).toInt()
    })
}

/**
 * La empresa y lo último que se dijo, en un renglón. La empresa usa lo que mida mientras el mensaje conserve su parte; si el mensaje es
 * corto, le cede lo que le sobra ([Companies.widths]). Con una sola pieza, todo el renglón es suyo.
 */
@Composable
internal fun WhoLine(share: Float, modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Layout(content, modifier) { parts, limits ->
        val gap = 4.dp.roundToPx()
        val ideal = parts.ideal()
        val total = if (limits.hasBoundedWidth) limits.maxWidth.toFloat() else ideal.sum() + gap
        val widths = if (parts.size == 2) Companies.widths(total, ideal[0], ideal[1], share, gap.toFloat()).toList() else ideal.map { minOf(it, total) }
        line(parts.mapIndexed { i, m -> m.measure(Constraints(maxWidth = floor(widths[i]).toInt())) }, gap, limits)
    }
}

/**
 * La primera de [n] versiones que cabe a lo ancho; si ninguna cabe, la última. Las que se prueban no existen para TalkBack ni para las
 * pruebas: solo queda la que se ve.
 */
@Composable
internal fun FirstThatFits(n: Int, modifier: Modifier = Modifier, content: @Composable (Int) -> Unit) {
    SubcomposeLayout(modifier) { limits ->
        val pick = if (n < 2 || !limits.hasBoundedWidth) 0 else (0 until n - 1).firstOrNull { i ->
            subcompose("try$i") { Row(Modifier.clearAndSetSemantics {}) { content(i) } }.maxOf { it.maxIntrinsicWidth(Constraints.Infinity) } <= limits.maxWidth
        } ?: (n - 1)
        val parts = subcompose("shown") { content(pick) }.map { it.measure(limits) }
        layout(maxOf(limits.minWidth, parts.maxOfOrNull { it.width } ?: 0), maxOf(limits.minHeight, parts.maxOfOrNull { it.height } ?: 0)) { parts.forEach { it.placeRelative(0, 0) } }
    }
}

// ---------- Fuera de una lista ----------
/** Una empresa o una comunidad nombrada en una ficha: su cara, su nombre y, al tocarla, su perfil o su página. [label]: como la escribió la persona. [onOpen]: null, solo se lee. */
@Composable
internal fun CompanyChip(co: Company, modifier: Modifier = Modifier, onOpen: (() -> Unit)?) {
    Row(
        modifier.clip(CircleShape).background(MaterialTheme.colorScheme.surfaceVariant).then(if (onOpen != null) Modifier.clickable(onClickLabel = co.viewLabel, role = Role.Button, onClick = onOpen) else Modifier)
            .heightIn(min = 32.dp).padding(start = 7.dp, end = if (onOpen != null) 4.dp else 11.dp, top = 4.dp, bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        CompanyMark(co, 18.dp)
        Text(co.name, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false).widthIn(max = 240.dp))
        if (onOpen != null) Icon(Icons.AutoMirrored.Filled.KeyboardArrowRight, null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/**
 * Bajo el nombre del chat abierto: con quién es. Cada empresa abre su perfil, y la comunidad, su página; lo demás («+ 2», el cargo) abre
 * la info del chat, como su nombre. [wide]: con más empresas por su nombre, si caben.
 */
@Composable
internal fun ChatWithLine(pieces: List<WhoPiece>, wide: List<WhoPiece>, onCompany: (Company) -> Unit, onInfo: () -> Unit, modifier: Modifier = Modifier, color: Color = MaterialTheme.colorScheme.onSurfaceVariant) {
    val style = MaterialTheme.typography.labelSmall
    FirstThatFits(if (wide.isEmpty() || wide == pieces) 1 else 2, modifier) { i ->
        val shown = if (i == 0 && wide.isNotEmpty()) wide else pieces
        Layout(content = {
            for (p in shown) when (p) {
                is WhoPiece.Plain -> Text(p.text, style = style, color = color, maxLines = 1, softWrap = false, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.clickable(interactionSource = null, indication = null, onClick = onInfo).padding(bottom = 6.dp).clearAndSetSemantics {})
                is WhoPiece.Of -> Text(p.text, style = style, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.clip(MaterialTheme.shapes.extraSmall).clickable(onClickLabel = p.company.viewLabel, role = Role.Button) { onCompany(p.company) }.padding(bottom = 6.dp)
                        .semantics { contentDescription = p.company.name }.testTag("header-company-" + p.company.id))
            }
        }) { parts, limits ->
            // Lo último que se mira antes de enviar: si no cabe todo, se recorta el cargo y no la empresa.
            val ideal = parts.ideal()
            val names = ideal.indices.filter { shown[it] is WhoPiece.Of }
            val total = if (limits.hasBoundedWidth) limits.maxWidth.toFloat() else ideal.sum()
            val widths = ideal.toFloatArray()
            Companies.fit(total, names.map { ideal[it] }).forEachIndexed { k, w -> widths[names[k]] = w }
            val rest = ideal.indices.filter { it !in names }
            Companies.fit(total - names.sumOf { widths[it].toDouble() }.toFloat(), rest.map { ideal[it] }).forEachIndexed { k, w -> widths[rest[k]] = w }
            line(parts.mapIndexed { k, m -> m.measure(Constraints(maxWidth = floor(widths[k]).toInt())) }, 0, limits)
        }
    }
}
