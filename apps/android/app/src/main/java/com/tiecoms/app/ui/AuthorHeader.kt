package com.tiecoms.app.ui

import androidx.compose.foundation.clickable
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.Measurable
import androidx.compose.ui.layout.MeasurePolicy
import androidx.compose.ui.layout.MeasureResult
import androidx.compose.ui.layout.MeasureScope
import androidx.compose.ui.layout.layoutId
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.tiecoms.app.R
import com.tiecoms.app.core.Companies

/**
 * Quién escribe, de dónde es y qué hace en el grupo: su nombre, su institución y su rol, siempre los tres (CH125). Antes el rol
 * tapaba la institución, que va en corto («U. de los Andes») como en las listas.
 *
 * Si no caben en un renglón, el nombre se queda arriba y lo demás baja junto; un rol muy largo se corta. Con la letra muy
 * grande, cada parte a su renglón.
 */
@Composable
fun AuthorHeader(
    name: String, org: String?, role: String?, color: Color, modifier: Modifier = Modifier,
    nameModifier: Modifier = Modifier, orgModifier: Modifier = Modifier, roleModifier: Modifier = Modifier,
    /** Mensaje fijado en el chat: la chinche va después del nombre. */
    pinned: Boolean = false,
    /** Tocar la institución abre su perfil. null: solo se lee. */
    onOrg: (() -> Unit)? = null,
) {
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    val style = MaterialTheme.typography.labelMedium
    Layout(modifier = modifier, measurePolicy = AuthorFlow, content = {
        Text(name, style = style, fontWeight = FontWeight.SemiBold, color = color, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.layoutId(AuthorPart.NAME).then(nameModifier))
        if (pinned) Text("📌", style = style, maxLines = 1, modifier = Modifier.layoutId(AuthorPart.PIN))
        if (org != null) {
            Text("·", style = style, color = quiet, modifier = Modifier.layoutId(AuthorPart.DOT).clearAndSetSemantics {})
            Text(Companies.short(org), style = style, color = quiet, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.layoutId(AuthorPart.ORG)
                    .then(if (onOrg != null) Modifier.clickable(onClickLabel = stringResource(R.string.co_view, org), onClick = onOrg) else Modifier).then(orgModifier))
        }
        if (role != null) RolePill(role, Modifier.layoutId(AuthorPart.ROLE).then(roleModifier))
    })
}

private enum class AuthorPart { NAME, PIN, DOT, ORG, ROLE }

/** Acomoda ese renglón midiendo cada parte una sola vez: son las filas del chat. */
private object AuthorFlow : MeasurePolicy {
    override fun MeasureScope.measure(measurables: List<Measurable>, constraints: Constraints): MeasureResult {
        val gap = 4.dp.roundToPx(); val line = 2.dp.roundToPx(); val max = constraints.maxWidth
        val ideal = measurables.map { it.maxIntrinsicWidth(Constraints.Infinity) }
        fun part(p: AuthorPart) = measurables.indexOfFirst { it.layoutId == p }.takeIf { it >= 0 }
        fun wide(row: List<Int>) = row.sumOf { ideal[it] } + gap * (row.size - 1)
        val all = measurables.indices.toList()
        val top = listOfNotNull(part(AuthorPart.NAME), part(AuthorPart.PIN)); val org = part(AuthorPart.ORG); val role = part(AuthorPart.ROLE)
        val rows: List<List<Int>> = when {
            wide(all) <= max -> listOf(all)
            // El rol se corta solo si aun así se leen unas 25 letras (150 sp, con el tamaño que tenga); si no, a su renglón.
            org != null && role != null -> if (max - ideal[org] - gap >= minOf(ideal[role], 150.sp.roundToPx())) listOf(top, listOf(org, role)) else listOf(top, listOf(org), listOf(role))
            // Sin las dos cosas no vale otro renglón: el nombre manda y lo demás se corta, como siempre.
            org != null || role != null -> (org ?: role!!).let { last -> if (max - (wide(all) - ideal[last]) >= 40.dp.roundToPx()) listOf(all) else listOf(top, listOf(last)) }
            else -> listOf(all)
        }
        val placed = rows.map { row ->
            // Lo que cede si no cabe: el nombre cuando va solo; si no, lo último del renglón.
            val gives = if (org in row || role in row) row.last() else row.first()
            val room = (max - (wide(row) - ideal[gives])).coerceAtLeast(0)
            row.map { measurables[it].measure(Constraints(maxWidth = if (it == gives) minOf(ideal[it], room) else ideal[it])) }
        }
        val width = placed.maxOf { row -> row.sumOf { it.width } + gap * (row.size - 1) }
        val height = placed.sumOf { row -> row.maxOf { it.height } } + line * (placed.size - 1)
        return layout(width.coerceIn(constraints.minWidth, max), height.coerceAtLeast(constraints.minHeight)) {
            var y = 0
            for (row in placed) {
                val tall = row.maxOf { it.height }
                var x = 0
                for (p in row) { p.placeRelative(x, y + (tall - p.height) / 2); x += p.width + gap }
                y += tall + line
            }
        }
    }
}
