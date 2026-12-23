package com.tiecoms.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Campaign
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Tag
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.ReadOnlyComposable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.takeOrElse
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.tiecoms.app.core.AnonAliasDTO
import com.tiecoms.app.core.Companies
import com.tiecoms.app.core.Company
import com.tiecoms.app.core.ConversationDTO
import com.tiecoms.app.core.Corner
import com.tiecoms.app.core.Face
import com.tiecoms.app.core.GroupColors
import com.tiecoms.app.core.GroupWho
import com.tiecoms.app.core.MessageDTO
import com.tiecoms.app.core.Sign

/*
 * CH125 · Cómo se ve con quién es un grupo (companies-ui.tsx de la web, CompanyFaces.swift de iOS). Una sola idea en toda la app: lo
 * cuadrado es de una empresa y lo redondo, de una comunidad o de una persona; el logo es de la otra parte y el «#» de color es un grupo
 * de mi gente. Con dos o más empresas van sus logos juntos y, con foto, la foto y el logo en la esquina. Quién es quién lo dice
 * core/Companies.kt.
 */

/** Sobre qué está lo que se pinta: la pantalla o, dentro de una tarjeta, la tarjeta. De ese color son los anillos y lo que tapa una foto. */
internal val LocalGround = compositionLocalOf { Color.Unspecified }
internal val ground: Color @Composable @ReadOnlyComposable get() = LocalGround.current.takeOrElse { MaterialTheme.colorScheme.background }

// ---------- Su color ----------
/** El de su tema: el de la pantalla, no el del teléfono. */
@Composable @ReadOnlyComposable
internal fun Companies.Ink.now(): Color = Color(if (MaterialTheme.colorScheme.background.luminance() < .5f) dark else light)

private val Company.pair: Pair<String, String>? get() = org?.let { it.colorBg to it.colorFg } ?: communityColor?.let { it to it }
/** Para escribir su nombre, legible en claro y en oscuro. */
internal val Company.ink: Color @Composable @ReadOnlyComposable get() = pair?.let { Companies.ink(it.first, it.second) }?.now() ?: MaterialTheme.colorScheme.onSurfaceVariant
/** El fondo del encabezado de su tarjeta. */
internal val Company.tint: Color @Composable @ReadOnlyComposable get() = pair?.let { Companies.tint(it.first, it.second) }?.now() ?: MaterialTheme.colorScheme.surfaceVariant
/** Es redonda la cara de quien no es una empresa. */
private val Company.isRound: Boolean get() = isCommunity || personId != null
private fun Company.radius(side: Dp): Dp = if (isRound) side / 2 else side * .28f

// ---------- Una sola ----------
/** El logo de una empresa o sus letras, con borde punteado si aún no entra; la cara de la comunidad, o la de quien está a su nombre. */
@Composable
internal fun CompanyMark(co: Company, size: Dp, modifier: Modifier = Modifier) {
    val person = co.personId
    when {
        person != null -> {
            // Aparte: solo quien pinta una persona lee a la gente.
            val p by LocalClient.current.select(person) { st -> st.data?.people?.firstOrNull { it.id == person } }
            Avatar(p?.name ?: co.name, parseColor(co.org?.colorBg, MaterialTheme.colorScheme.surfaceVariant), parseColor(co.org?.colorFg, MaterialTheme.colorScheme.onSurfaceVariant),
                size = size, photo = p?.avatarUrl, modifier = modifier)
        }
        co.org != null -> OrgMark(co.org, size, modifier)
        co.isCommunity -> CommunityFace(co, size, modifier)
        else -> PendingOrgMark(co.name, size, modifier)
    }
}

/** La cara de una comunidad: su foto, su emoji o la primera letra, sobre su color. */
@Composable
internal fun CommunityFace(co: Company, size: Dp, modifier: Modifier = Modifier) {
    val css = co.communityColor.orEmpty()
    val color = parseColor(css, MaterialTheme.colorScheme.onSurfaceVariant)
    val icon = co.community?.icon
    Box(modifier.size(size).clip(CircleShape).then(if (icon != null) Modifier.emojiDisc(color) else Modifier.background(color)).clearAndSetSemantics {}, contentAlignment = Alignment.Center) {
        if (icon != null) FaceText(icon, size * .55f, Color.Black)
        else FaceText(co.name.trim().take(1).uppercase(), size * .44f, if (Companies.lightInk(css)) Color.White else Color.Black)
        co.community?.photoUrl?.let { RemoteImage(it, Modifier.matchParentSize().background(ground), sizeHint = size) }
    }
}

/** Un emoji sobre su color en suave, siempre encima de blanco: se ve igual de bien en cualquier tono, claro u oscuro. */
private fun Modifier.emojiDisc(color: Color): Modifier =
    background(Color.White).background(color.copy(alpha = .22f)).border(1.5.dp, color.copy(alpha = .55f), CircleShape)

/** La cara de un alias: su animal sobre su color. No es la foto de nadie y tocarla no abre nada. */
@Composable
internal fun AliasFace(alias: AnonAliasDTO, size: Dp, modifier: Modifier = Modifier) =
    Box(modifier.size(size).clip(CircleShape).emojiDisc(parseColor(alias.color, MaterialTheme.colorScheme.onSurfaceVariant)).clearAndSetSemantics {}, contentAlignment = Alignment.Center) { FaceText(alias.emoji, size * .55f, Color.Black) }
/** El color del nombre de quien firma: el de su alias o el de la persona, legible en claro y en oscuro. */
@Composable
internal fun authorInk(m: MessageDTO): Color = m.anon?.let { Companies.ink(it.color, it.color)?.now() } ?: personColor(m.authorId)

/** Marca de una empresa que aún no entra (solo su nombre): inicial con borde punteado. */
@Composable
internal fun PendingOrgMark(name: String, size: Dp, modifier: Modifier = Modifier) {
    val color = MaterialTheme.colorScheme.outline
    Box(
        modifier.size(size).drawBehind {
            val w = (if (size < 30.dp) 1.dp else 1.5.dp).toPx(); val r = size.toPx() * .28f
            drawRoundRect(color, Offset(w / 2, w / 2), Size(this.size.width - w, this.size.height - w), CornerRadius(r, r),
                style = Stroke(w, pathEffect = PathEffect.dashPathEffect(floatArrayOf(w * 3.3f, w * 2.6f))))
        }.clearAndSetSemantics {},
        contentAlignment = Alignment.Center,
    ) { FaceText(name.trim().take(1).uppercase(), size * .42f, MaterialTheme.colorScheme.onSurfaceVariant) }
}

/** Una letra, un emoji o un «+2» del tamaño de su cuadro: son parte del dibujo y no crecen con la letra del teléfono. */
@Composable
internal fun FaceText(text: String, side: Dp, color: Color, weight: FontWeight = FontWeight.Bold) {
    val f = with(LocalDensity.current) { side.toSp() }
    Text(text, color = color, maxLines = 1, softWrap = false, style = TextStyle(fontSize = f, lineHeight = f * 1.2f, fontWeight = weight, textAlign = TextAlign.Center))
}

// ---------- Varias ----------
/** Varias empresas en el lugar de un logo: dos en diagonal; de tres en adelante, en cuadrícula de tres logos y «+N». */
@Composable
internal fun CompanyStack(list: List<Company>, size: Dp, modifier: Modifier = Modifier) {
    Box(modifier.size(size).clearAndSetSemantics {}) {
        if (list.size < 3) {
            val each = size * .66f
            list.forEachIndexed { i, co -> CompanyMark(co, each, if (i == 0) Modifier else Modifier.align(Alignment.BottomEnd).ringed(co.radius(each))) }
        } else {
            val each = (size - 2.dp) / 2
            fun at(i: Int) = Modifier.offset((each + 2.dp) * (i % 2), (each + 2.dp) * (i / 2))
            list.take(3).forEachIndexed { i, co -> CompanyMark(co, each, at(i)) }
            if (list.size > 3) Box(at(3).size(each).background(MaterialTheme.colorScheme.surfaceVariant, RoundedCornerShape(each * .3f)), contentAlignment = Alignment.Center) {
                FaceText("+${list.size - 3}", each * .5f, MaterialTheme.colorScheme.onSurfaceVariant, FontWeight.ExtraBold)
            }
        }
    }
}

/** Un anillo del color de la fila alrededor: separa una insignia de lo que tapa. */
@Composable
private fun Modifier.ringed(radius: Dp): Modifier {
    val color = ground
    return drawBehind {
        val w = 2.dp.toPx()
        drawRoundRect(color, Offset(-w, -w), Size(size.width + 2 * w, size.height + 2 * w), CornerRadius(radius.toPx() + w))
    }
}

// ---------- Un grupo ----------
/** La cara de un grupo según con quién es; con foto, su foto. [badge]: lo que la esquina aclara (no va donde la esquina ya es de otra cosa). */
@Composable
internal fun GroupFace(c: ConversationDTO, who: GroupWho, size: Dp, modifier: Modifier = Modifier, badge: Boolean = true) {
    Box(modifier.size(size).clearAndSetSemantics {}) {
        PhotoTile(c.avatarUrl, size) { FaceView(who.face, c, size) }
        // En una cara muy pequeña la insignia taparía el logo.
        if (badge && size >= 30.dp) who.corner(c)?.let { CornerView(it, size * .44f, Modifier.align(Alignment.BottomEnd).offset(4.dp, 4.dp)) }
    }
}

/** En el perfil de su empresa o en la página de su comunidad ([company]), donde el nombre ya está arriba: el mismo «#» en su tono, o la foto. */
@Composable
internal fun InsideFace(c: ConversationDTO, who: GroupWho, company: Company, size: Dp, modifier: Modifier = Modifier) {
    Box(modifier.size(size).clearAndSetSemantics {}) {
        PhotoTile(c.avatarUrl, size) { TintedTile(who.sign(c).icon, size, company.tint, company.ink) }
    }
}

/** En la tarjeta de la empresa [within] no se repite el logo: una seña pequeña y gris. Si hay alguien más adentro, su logo. */
@Composable
internal fun RowGlyph(c: ConversationDTO, who: GroupWho, within: String, size: Dp, modifier: Modifier = Modifier) {
    Box(modifier.size(size).clearAndSetSemantics {}) { PhotoTile(c.avatarUrl, size) { FaceView(who.glyph(c, within), c, size) } }
}

@Composable
private fun FaceView(face: Face, c: ConversationDTO, size: Dp) = when (face) {
    is Face.Mark -> CompanyMark(face.company, size)
    is Face.Stack -> CompanyStack(face.list, size)
    Face.Own -> {
        val i = GroupColors.index(c.id)
        val light = GroupColors.LIGHT[i]; val dark = GroupColors.DARK[i]
        TintedTile(Sign.GROUP.icon, size, Companies.Ink(light.fill, dark.fill).now(), Companies.Ink(light.ink, dark.ink).now())
    }
    is Face.Plain -> Box(Modifier.size(size), contentAlignment = Alignment.Center) { Icon(face.sign.icon, null, Modifier.size(size * .68f), tint = MaterialTheme.colorScheme.onSurfaceVariant) }
}

@Composable
private fun CornerView(corner: Corner, side: Dp, modifier: Modifier) = when (corner) {
    is Corner.Mark -> CompanyMark(corner.company, side, modifier.ringed(corner.company.radius(side)))
    is Corner.Signed -> Box(modifier.ringed(side / 2).size(side).background(MaterialTheme.colorScheme.surfaceVariant, CircleShape), contentAlignment = Alignment.Center) {
        Icon(corner.sign.icon, null, Modifier.size(side * .62f), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    is Corner.More -> Box(modifier.ringed(side / 2).size(side).background(MaterialTheme.colorScheme.onSurfaceVariant, CircleShape), contentAlignment = Alignment.Center) {
        FaceText("+${corner.n}", side * .52f, MaterialTheme.colorScheme.background, FontWeight.ExtraBold)
    }
}

private val Sign.icon: ImageVector get() = when (this) { Sign.ANNOUNCEMENTS -> Icons.Filled.Campaign; Sign.LOCK -> Icons.Filled.Lock; Sign.GROUP -> Icons.Filled.Tag }

/** «#», megáfono o candado sobre un cuadro de color. */
@Composable
private fun TintedTile(icon: ImageVector, size: Dp, fill: Color, ink: Color) {
    Box(Modifier.size(size).background(fill, RoundedCornerShape(size * .28f)), contentAlignment = Alignment.Center) { Icon(icon, null, Modifier.size(size * .52f), tint = ink) }
}

/** La foto del grupo, en cuadro (las personas van en círculo). Sin foto, o mientras carga, [face]. */
@Composable
private fun PhotoTile(photo: String?, size: Dp, face: @Composable () -> Unit) {
    Box(Modifier.size(size)) {
        face()
        // Ya cargada, el fondo de la fila tapa la cara de atrás: si no, se asoma por las esquinas.
        if (!photo.isNullOrBlank()) RemoteImage(photo, Modifier.matchParentSize().background(ground).clip(RoundedCornerShape(size * .28f)), sizeHint = size)
    }
}
