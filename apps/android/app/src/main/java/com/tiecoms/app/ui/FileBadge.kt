package com.tiecoms.app.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.tiecoms.app.core.FileLogos
import com.tiecoms.app.core.Media

/**
 * Insignia del archivo: hoja con la esquina doblada y la placa del tipo (W, X, P, PDF…), como en la web y el escritorio.
 * [on] es el color del texto de al lado: si es claro, el fondo es oscuro o de color y la hoja va blanca.
 */
@Composable
fun FileBadge(type: String, name: String, modifier: Modifier = Modifier, height: Dp = 40.dp, on: Color = MaterialTheme.colorScheme.onSurface) {
    val color = Color(Media.fileKind(type, name).argb)
    val label = Media.fileLabel(type, name)
    val page = if (on.luminance() > 0.5f) Color.White else color.copy(alpha = 0.16f)
    val u = height / 38
    val logo = if (Media.fileKind(type, name) == Media.FileKind.FILE) FileLogos.of(name) else null
    val mark = remember(logo) { logo?.let { PathParser().parsePathString(it.path).toPath() } }
    Box(modifier.size(u * 32, height).clearAndSetSemantics {}) {
        // Trazos del SVG de la web, en una caja de 32 × 38.
        Canvas(Modifier.fillMaxSize()) {
            val k = size.height / 38f
            val sheet = Path().apply {
                moveTo(5.5f * k, 1.5f * k); lineTo(19f * k, 1.5f * k); lineTo(27f * k, 9.5f * k); lineTo(27f * k, 34f * k)
                quadraticBezierTo(27f * k, 36.5f * k, 24.5f * k, 36.5f * k); lineTo(5.5f * k, 36.5f * k)
                quadraticBezierTo(3f * k, 36.5f * k, 3f * k, 34f * k); lineTo(3f * k, 4f * k)
                quadraticBezierTo(3f * k, 1.5f * k, 5.5f * k, 1.5f * k); close()
            }
            val fold = Path().apply { moveTo(19f * k, 2f * k); lineTo(19f * k, 10f * k); lineTo(27f * k, 10f * k) }
            val line = Stroke(1.5f * k, join = StrokeJoin.Round)
            drawPath(sheet, page)
            drawPath(sheet, color.copy(alpha = 0.55f), style = line)
            drawPath(fold, color.copy(alpha = 0.55f), style = line)
            // Símbolo del lenguaje (24 × 24) en vez de la placa. El de JavaScript es un cuadro amarillo con las letras caladas: van oscuras.
            if (logo != null && mark != null) translate(6.5f * k, 14.5f * k) { scale(17f * k / 24f, Offset.Zero) {
                if (logo.key == "javascript") drawRect(Color(0xFF333330), Offset(0.7f, 0.7f), Size(22.6f, 22.6f))
                drawPath(mark, Color(logo.argb))
            } }
        }
        if (logo == null) Box(Modifier.offset(y = u * 14).size(u * 25, u * 17).background(color, RoundedCornerShape(u * 4)), contentAlignment = Alignment.Center) {
            // Tamaño atado a la placa, no al tamaño de letra del teléfono: si crece, se sale.
            val font = with(LocalDensity.current) { (u * (if (label.length == 1) 13f else if (label.length < 4) 9.5f else 7.5f)).toSp() }
            Text(label, color = Color.White, fontSize = font, lineHeight = font, fontWeight = FontWeight.ExtraBold, maxLines = 1, softWrap = false)
        }
    }
}
