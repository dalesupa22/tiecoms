package com.tiecoms.app.ui

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.sp
import com.tiecoms.app.R
import kotlin.math.abs
import kotlin.math.roundToInt

/** La lista sigue dibujando solo las páginas visibles. El editor de firmas conserva su propia geometría. */
@Stable
internal class PdfZoom(private val list: LazyListState) {
    var scale by mutableFloatStateOf(1f)
        private set
    private var width by mutableFloatStateOf(0f)
    private var pan by mutableFloatStateOf(0f)

    fun change(requested: Float, focus: Offset? = null, movement: Offset = Offset.Zero) {
        if (!requested.isFinite()) return
        val next = requested.coerceIn(0.5f, 4f)
        val ratio = next / scale
        val info = list.layoutInfo
        val x = (focus?.x ?: width / 2) - width / 2
        val limit = (width * (next - 1) / 2).coerceAtLeast(0f)
        pan = (x + (pan - x) * ratio + movement.x).coerceIn(-limit, limit)
        if (scale != next || movement.y != 0f) {
            // Mantener bajo los dedos la misma fracción de la página al volver a medir la lista.
            val y = (focus?.y ?: info.viewportSize.height / 2f) - info.beforeContentPadding
            val page = info.visibleItemsInfo.minByOrNull { abs(it.offset + it.size / 2f - y) }
            if (focus == null && !list.canScrollBackward) list.requestScrollToItem(0)
            else if (page != null) list.requestScrollToItem(page.index, ((y - page.offset) * ratio - y - movement.y).roundToInt())
        }
        scale = next
    }

    fun viewport(): Modifier = Modifier.clipToBounds().onSizeChanged {
        width = it.width.toFloat()
        val limit = (width * (scale - 1) / 2).coerceAtLeast(0f)
        pan = pan.coerceIn(-limit, limit)
    }.pointerInput(this) {
        awaitEachGesture {
            awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            do {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                if (event.changes.count { it.pressed } >= 2) {
                    val focus = event.calculateCentroid(useCurrent = false)
                    if (focus.x.isFinite() && focus.y.isFinite()) change(scale * event.calculateZoom(), focus, event.calculatePan())
                    event.changes.forEach { it.consume() }
                } else if (scale > 1f) {
                    // El desplazamiento vertical de un dedo (incluida la inercia) sigue a cargo de LazyColumn.
                    val dx = event.calculatePan().x
                    if (dx != 0f) change(scale, movement = Offset(dx, 0f))
                }
            } while (event.changes.any { it.pressed })
        }
    }.layout { measurable, constraints ->
        val w = constraints.maxWidth
        val pageWidth = (w * scale).roundToInt().coerceAtLeast(1)
        val pages = measurable.measure(constraints.copy(minWidth = pageWidth, maxWidth = pageWidth))
        layout(w, pages.height) { pages.place((w - pageWidth) / 2 + pan.roundToInt(), 0) }
    }
}

@Composable
internal fun ZoomControls(zoom: PdfZoom) {
    Row(Modifier.fillMaxWidth().navigationBarsPadding(), horizontalArrangement = Arrangement.Center) {
        val out = stringResource(R.string.pdf_zoom_out)
        val fit = stringResource(R.string.pdf_fit_width)
        val inside = stringResource(R.string.pdf_zoom_in)
        val percentage = "${(zoom.scale * 100).roundToInt()}%"
        TextButton({ zoom.change(zoom.scale - 0.25f) }, enabled = zoom.scale > 0.5f,
            modifier = Modifier.testTag("pdfZoomOut").semantics { contentDescription = out }) { Text("−", fontSize = 22.sp) }
        TextButton({ zoom.change(1f) }, modifier = Modifier.testTag("pdfZoomReset").semantics { contentDescription = "$percentage, $fit" }) { Text(percentage) }
        TextButton({ zoom.change(zoom.scale + 0.25f) }, enabled = zoom.scale < 4f,
            modifier = Modifier.testTag("pdfZoomIn").semantics { contentDescription = inside }) { Text("+", fontSize = 22.sp) }
    }
}
