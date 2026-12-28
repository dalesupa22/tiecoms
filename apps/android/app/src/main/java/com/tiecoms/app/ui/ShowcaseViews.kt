package com.tiecoms.app.ui

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.outlined.Language
import androidx.compose.material.icons.outlined.Link
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import com.tiecoms.app.R
import com.tiecoms.app.core.AttachmentDTO
import com.tiecoms.app.core.OrgOfferDTO
import com.tiecoms.app.core.ShowPhotoDTO
import com.tiecoms.app.core.Showcase
import com.tiecoms.app.core.SocialNet
import com.tiecoms.app.core.WebLink
import kotlinx.coroutines.delay
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/*
 * CH125 · La vitrina: con qué se presenta una empresa o una comunidad (docs/GRUPOS.md; showcase-ui.tsx de la web, ShowcaseViews.swift de
 * iOS). La portada con la cara montada, su página y sus redes, lo que ofrece y sus fotos. Qué hay y qué falta lo dice core/Showcase.kt.
 */

// ---------- Fotos ----------
/** De a 16 píxeles: medio punto de diferencia no vale otra foto. */
private fun by16(px: Int) = (px + 15) / 16 * 16

/** Una foto que llena su lugar, leída a ese tamaño: abrir una ficha no espera por ellas. Mientras llega, o si no llega, se ve lo de detrás. */
@Composable
internal fun ShowPhoto(photo: ShowPhotoDTO, modifier: Modifier = Modifier) {
    val images = LocalContainer.current.images
    val url = LocalClient.current.mediaUrl(photo.url) ?: return
    var box by remember { mutableStateOf(IntSize.Zero) }
    var image by remember(url) { mutableStateOf<ImageBitmap?>(null) }
    val shown = remember(url) { Animatable(0f) }
    LaunchedEffect(url, box) {
        if (box.width == 0 || box.height == 0) return@LaunchedEffect
        images.cachedFill(url, box.width, box.height)?.let { shown.snapTo(1f); image = it; return@LaunchedEffect }
        // Un reintento, como las demás fotos.
        image = images.loadFill(url, box.width, box.height) ?: run { delay(2_000); images.loadFill(url, box.width, box.height, retry = true) } ?: return@LaunchedEffect
        shown.animateTo(1f, tween(200))
    }
    Canvas(modifier.onSizeChanged { box = IntSize(by16(it.width), by16(it.height)) }.clearAndSetSemantics {}) {
        val mine = image
        // La que ya se había visto sale en el primer cuadro.
        val img = mine ?: images.cachedFill(url, by16(size.width.roundToInt()), by16(size.height.roundToInt())) ?: return@Canvas
        val k = max(size.width / img.width, size.height / img.height)
        val w = (size.width / k).roundToInt().coerceIn(1, img.width); val h = (size.height / k).roundToInt().coerceIn(1, img.height)
        drawImage(img, IntOffset((img.width - w) / 2, (img.height - h) / 2), IntSize(w, h), dstSize = IntSize(size.width.roundToInt(), size.height.roundToInt()),
            alpha = if (mine == null) 1f else shown.value, filterQuality = FilterQuality.Medium)
    }
}

/** Las fotos abiertas en el visor de siempre. */
@Composable
internal fun ShowViewer(photos: List<ShowPhotoDTO>, start: Int, onClose: () -> Unit) {
    val ctx = LocalContext.current
    MediaViewer(remember(photos) { photos.mapIndexed { i, p -> AttachmentDTO(id = p.id, name = p.caption ?: ctx.getString(R.string.sw_photo_n, i + 1, photos.size), contentType = "image/jpeg", url = p.url) } }, start, plain = true, onClose = onClose)
}

// ---------- La portada y la cara ----------
/** La portada, tres de ancho por una de alto. Sin foto se arma con su color y su logo: nunca queda un hueco gris. */
@Composable
internal fun ShowCover(photo: ShowPhotoDTO?, color: Color, logo: String?, mark: String, modifier: Modifier = Modifier, onOpen: () -> Unit) {
    val see = stringResource(R.string.sw_see_cover)
    BoxWithConstraints(modifier.fillMaxWidth().aspectRatio(3f).clipToBounds().drawBehind {
        fun glow(c: Color, alpha: Float, at: Offset, radius: Float) = drawRect(Brush.radialGradient(listOf(c.copy(alpha = alpha), c.copy(alpha = 0f)), at, radius))
        drawRect(color)
        glow(Color.White, .38f, Offset(size.width * .08f, 0f), size.width * .62f)
        glow(NIGHT, .45f, Offset(size.width, size.height), size.width * .6f)
    }) {
        if (photo != null) ShowPhoto(photo, Modifier.matchParentSize().clickable(onClickLabel = see, role = Role.Image, onClick = onOpen).semantics { contentDescription = see }.testTag("show.cover"))
        else {
            val tall = maxHeight; val side = tall * 1.7f
            Box(Modifier.align(Alignment.CenterEnd).offset(x = maxWidth * .03f).requiredSize(side).rotate(-8f).background(Color.White.copy(alpha = .1f), RoundedCornerShape(side * .26f)).clearAndSetSemantics {}, contentAlignment = Alignment.Center) {
                if (logo != null) RemoteImage(logo, Modifier.size(side * .74f).alpha(.34f).clip(RoundedCornerShape(side * .16f)), sizeHint = side)
                else FaceText(mark, tall * (if (mark.length > 1) .6f else .86f), Color.White.copy(alpha = .3f), FontWeight.ExtraBold)
            }
        }
    }
}

/** El negro de las sombras sobre una foto o un color: igual en claro y en oscuro. */
internal val NIGHT = Color(0xFF05070D)

/**
 * La portada con la cara montada encima y, a su lado, lo que más se hace desde ahí. [round]: la de una comunidad. Con letra muy grande lo
 * de al lado baja a su propio renglón.
 */
@Composable
internal fun ShowHead(cover: @Composable () -> Unit, face: @Composable () -> Unit, size: Dp = 80.dp, round: Boolean = false, side: @Composable RowScope.() -> Unit) {
    val ring = 4.dp
    val lift = size * .38f + ring
    val big = LocalDensity.current.fontScale >= BIG_LETTERS
    Column(Modifier.fillMaxWidth()) {
        cover()
        Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp).lifted(lift), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.background(ground, if (round) CircleShape else RoundedCornerShape(size * .28f + ring)).padding(ring)) { face() }
            if (!big) { Spacer(Modifier.weight(1f)); side() }
        }
        if (big) Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) { side() }
    }
}

/** Sube y no deja el hueco. */
private fun Modifier.lifted(by: Dp) = layout { it, limits ->
    val p = it.measure(limits); val up = by.roundToPx()
    layout(p.width, max(0, p.height - up)) { p.place(0, -up) }
}

// ---------- Su página y sus redes ----------
/** Un enlace de una vitrina: el de una red se abre en su app, si la tiene; lo demás, en el navegador de siempre. */
internal fun openSite(ctx: Context, link: WebLink) {
    if (link.net != SocialNet.WEB) try { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(link.url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return } catch (_: ActivityNotFoundException) { }
    openUrl(ctx, link.url)
}

/** Su página, con su dirección a la vista, y un botón por red. [name]: de quién son. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ShowSites(show: Showcase, name: String, modifier: Modifier = Modifier) {
    val ctx = LocalContext.current
    val site = remember(show.website) { show.site }
    val nets = remember(show.links) { show.nets }
    if (site == null && nets.isEmpty()) return
    val back = MaterialTheme.colorScheme.surfaceVariant
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (site != null) Row(
            Modifier.clip(CircleShape).background(back).clickable(role = Role.Button) { openSite(ctx, site) }.heightIn(min = 38.dp).padding(horizontal = 13.dp, vertical = 6.dp).semantics(mergeDescendants = true) {}.testTag("show.site"),
            verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            Icon(Icons.Outlined.Language, null, Modifier.size(18.dp))
            Text(site.label, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.MiddleEllipsis, modifier = Modifier.weight(1f, fill = false))
            Icon(Icons.AutoMirrored.Outlined.OpenInNew, null, Modifier.size(13.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        nets.forEach { l ->
            val cd = l.spoken(name)
            Box(Modifier.size(38.dp).clip(CircleShape).background(back).clickable(role = Role.Button) { openSite(ctx, l) }.semantics { contentDescription = cd }.testTag("show.net." + l.net.name.lowercase()), contentAlignment = Alignment.Center) {
                Icon(NET_GLYPHS[l.net] ?: Icons.Outlined.Link, null, Modifier.size(18.dp))
            }
        }
    }
}

/** Cada red con un trazo propio y sencillo, los mismos de la web: se reconoce sin depender de su logo. */
private val NET_GLYPHS: Map<SocialNet, ImageVector> by lazy {
    fun glyph(net: SocialNet, vararg lines: Pair<Float, String>, solid: String? = null) = net to ImageVector.Builder(net.name, 24.dp, 24.dp, 24f, 24f).apply {
        lines.forEach { (width, d) -> addPath(addPathNodes(d), stroke = SolidColor(Color.Black), strokeLineWidth = width, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round) }
        solid?.let { addPath(addPathNodes(it), fill = SolidColor(Color.Black)) }
    }.build()
    mapOf(
        glyph(SocialNet.LINKEDIN, 2.6f to "M6 10v8M11 18v-8M11 13.5c0-2 1.4-3.6 3.5-3.6S18 11.3 18 13.5V18", solid = "M4.3 6a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0-3.4 0z"),
        glyph(SocialNet.INSTAGRAM, 2f to "M9 4h6a5 5 0 0 1 5 5v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9a5 5 0 0 1 5-5zM8.4 12a3.6 3.6 0 1 0 7.2 0a3.6 3.6 0 1 0-7.2 0z", solid = "M15.5 7.3a1.2 1.2 0 1 0 2.4 0a1.2 1.2 0 1 0-2.4 0z"),
        glyph(SocialNet.FACEBOOK, 2.8f to "M15.5 5H14a3 3 0 0 0-3 3v12M8 12.5h6.5"),
        glyph(SocialNet.X, 2.4f to "M5 5l14 14M19 5L5 19"),
        glyph(SocialNet.YOUTUBE, 2f to "M7 6h10a4 4 0 0 1 4 4v4a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4v-4a4 4 0 0 1 4-4z", solid = "M10.5 9.5v5l4-2.5z"),
        glyph(SocialNet.TIKTOK, 2.4f to "M13 4v11.2a3.4 3.4 0 1 1-3.4-3.4M13 4c.3 2.7 2.2 4.5 5 4.7"),
        glyph(SocialNet.WHATSAPP, 1.9f to "M4.3 19.7L5.5 15.6A7.8 7.8 0 1 1 8.5 18.6z", 1.7f to "M9.3 9.3c0 3 2.6 5.6 5.6 5.6l.9-1.2-1.7-1-1 .8q-1.6-.7-2.3-2.3l.8-1-1-1.7z"),
    )
}

// ---------- Texto largo ----------
/** Tres renglones y «Leer más», solo si de verdad queda algo escondido. */
@Composable
internal fun ShowText(text: String, modifier: Modifier = Modifier) {
    var all by rememberSaveable(text) { mutableStateOf(false) }
    var cut by rememberSaveable(text) { mutableStateOf(false) }
    Column(modifier) {
        SelectionContainer {
            Text(text, style = MaterialTheme.typography.bodyMedium, maxLines = if (all) Int.MAX_VALUE else 3, overflow = TextOverflow.Ellipsis, onTextLayout = { if (!all) cut = it.hasVisualOverflow })
        }
        if (cut) MoreButton(stringResource(if (all) R.string.sw_read_less else R.string.sw_read_more), "show.more", Modifier.offset(x = (-12).dp)) { all = !all }
    }
}

// ---------- Lo que ofrece ----------
/** Su foto o, si no tiene, su emoji sobre el color de la empresa. */
@Composable
private fun OfferPicture(o: OrgOfferDTO, color: Color, emoji: Dp, modifier: Modifier = Modifier) {
    Box(modifier.background(MaterialTheme.colorScheme.surfaceVariant).background(color.copy(alpha = .2f)), contentAlignment = Alignment.Center) {
        if (o.photo != null) ShowPhoto(o.photo, Modifier.matchParentSize()) else FaceText(o.emoji, emoji, MaterialTheme.colorScheme.onSurface)
    }
}

/** «Nuevo», «Desde $2.000», encima de la foto. */
@Composable
private fun BoxScope.OfferTag(text: String?) {
    if (text != null) Text(text, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = Color.White, maxLines = 1, overflow = TextOverflow.Ellipsis,
        modifier = Modifier.align(Alignment.TopStart).padding(8.dp).background(NIGHT.copy(alpha = .68f), CircleShape).padding(horizontal = 8.dp, vertical = 3.dp))
}

/** Un solo botón que se lee de corrido: «Diplomas digitales, Más pedido, Con firma y validación». */
@Composable
private fun Modifier.offerButton(o: OrgOfferDTO, radius: Dp, onOpen: () -> Unit): Modifier {
    val shape = RoundedCornerShape(radius)
    return clip(shape).background(MaterialTheme.colorScheme.surfaceContainerHigh).border(1.dp, MaterialTheme.colorScheme.outlineVariant.copy(alpha = .6f), shape).clickable(role = Role.Button, onClick = onOpen)
        .clearAndSetSemantics { contentDescription = listOfNotNull(o.name, o.tag, o.desc).joinToString(", "); testTag = "show.offer" }
}

/** Lo que ofrece, en tarjetas de a dos. Una sola, o con letra muy grande, va acostada. */
@Composable
internal fun OfferCards(list: List<OrgOfferDTO>, color: Color, modifier: Modifier = Modifier, onOpen: (Int) -> Unit) {
    val big = LocalDensity.current.fontScale >= BIG_LETTERS
    var all by rememberSaveable { mutableStateOf(false) }
    val shown = if (all) list else list.take(4)
    val words: @Composable (OrgOfferDTO, Modifier) -> Unit = { o, m ->
        Column(m.padding(start = 12.dp, end = 12.dp, top = 9.dp, bottom = 12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(o.name, style = MaterialTheme.typography.titleSmall, maxLines = if (big) 4 else 2, overflow = TextOverflow.Ellipsis)
            o.desc?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = if (big) 4 else 2, overflow = TextOverflow.Ellipsis) }
        }
    }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (list.size == 1 || big) shown.forEachIndexed { i, o ->
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).offerButton(o, 16.dp) { onOpen(i) }, verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.width(132.dp).heightIn(min = 99.dp).fillMaxHeight()) { OfferPicture(o, color, 34.dp, Modifier.matchParentSize()); OfferTag(o.tag) }
                words(o, Modifier.weight(1f))
            }
        } else shown.chunked(2).forEachIndexed { row, pair ->
            // Las dos del renglón miden lo mismo.
            Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                pair.forEachIndexed { i, o ->
                    Column(Modifier.weight(1f).fillMaxHeight().offerButton(o, 16.dp) { onOpen(row * 2 + i) }) {
                        Box(Modifier.fillMaxWidth().aspectRatio(16f / 9)) { OfferPicture(o, color, 34.dp, Modifier.matchParentSize()); OfferTag(o.tag) }
                        words(o, Modifier)
                    }
                }
                if (pair.size == 1) Spacer(Modifier.weight(1f))
            }
        }
        if (list.size > 4) MoreButton(if (all) stringResource(R.string.info_less) else stringResource(R.string.info_see_all_f, list.size), "show.offers.more") { all = !all }
    }
}

/** Lo que ofrece una comunidad, en una tira de un renglón: sus grupos siguen a la vista. */
@Composable
internal fun OfferStrip(list: List<OrgOfferDTO>, color: Color, modifier: Modifier = Modifier, onOpen: (Int) -> Unit) {
    Row(modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        list.forEachIndexed { i, o ->
            Row(Modifier.offerButton(o, 15.dp) { onOpen(i) }.heightIn(min = 48.dp).padding(start = 6.dp, end = 13.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
                OfferPicture(o, color, 18.dp, Modifier.size(36.dp).clip(RoundedCornerShape(10.dp)))
                Column(Modifier.widthIn(max = 180.dp)) {
                    Text(o.name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    (o.desc ?: o.tag)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                }
            }
        }
    }
}

/**
 * Una de esas tarjetas abierta: todo el texto, dónde leer más y qué hacer si me interesa. [actions]: la primera es la principal; en lo
 * mío, ninguna. [busy]: buscando con quién es el chat.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun OfferSheet(offer: OrgOfferDTO, color: Color, actions: List<QuickAction>, busy: Boolean, onDismiss: () -> Unit) {
    val ctx = LocalContext.current
    val link = remember(offer.url) { WebLink.of(offer.url) }
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), modifier = Modifier.testTag("offer.card")) {
        Box {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(horizontal = 20.dp).padding(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                OfferPicture(offer, color, 62.dp, Modifier.wide(if (offer.photo == null) 2.6f else 1.5f, 320.dp).clip(RoundedCornerShape(20.dp)))
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        Text(offer.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, modifier = Modifier.semantics { heading() }.testTag("offer.name"))
                        offer.tag?.let { BoxTag(it, Modifier.align(Alignment.CenterVertically)) }
                    }
                    offer.desc?.let { SelectionContainer { Text(it, style = MaterialTheme.typography.bodyLarge) } }
                }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    actions.firstOrNull()?.let { a ->
                        Button(onClick = a.onClick, enabled = !busy, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag(a.tag)) {
                            if (busy) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp) else Icon(a.icon, null, Modifier.size(18.dp))
                            Text(a.label, Modifier.padding(start = 8.dp))
                        }
                    }
                    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        actions.drop(1).forEach { a -> QuietButton(a.label, a.icon, a.tag, Modifier.weight(1f), !busy, a.onClick) }
                        if (link != null) QuietButton(stringResource(R.string.sw_visit), Icons.AutoMirrored.Outlined.OpenInNew, "offer.visit", Modifier.weight(1f)) { openSite(ctx, link) }
                    }
                    if (actions.isNotEmpty()) Text(stringResource(R.string.sw_ask_how), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
                }
            }
            SheetToasts()
        }
    }
}

/** Un botón que acompaña: el principal es otro, o es lo que uno vino a leer. */
@Composable
internal fun QuietButton(text: String, icon: ImageVector, tag: String, modifier: Modifier = Modifier, enabled: Boolean = true, onClick: () -> Unit) = FilledTonalButton(
    onClick, modifier.heightIn(min = 44.dp).testTag(tag), enabled, contentPadding = PaddingValues(horizontal = 16.dp),
    colors = ButtonDefaults.filledTonalButtonColors(containerColor = MaterialTheme.colorScheme.surfaceVariant, contentColor = MaterialTheme.colorScheme.onSurface),
) { Icon(icon, null, Modifier.size(18.dp)); Text(text, Modifier.padding(start = 8.dp), maxLines = 1, softWrap = false) }

/** Todo el ancho y el alto que le toca, sin pasar de [top]. */
private fun Modifier.wide(ratio: Float, top: Dp) = layout { it, limits ->
    val h = min((limits.maxWidth / ratio).roundToInt(), top.roundToPx())
    val p = it.measure(Constraints.fixed(limits.maxWidth, h))
    layout(p.width, p.height) { p.place(0, 0) }
}

// ---------- Fotos y casos ----------
/** Hasta cinco: la primera en grande y las que no caben, detrás del «+N». */
@Composable
internal fun ShowGallery(photos: List<ShowPhotoDTO>, modifier: Modifier = Modifier, onOpen: (Int) -> Unit) {
    if (photos.isEmpty()) return
    val n = min(5, photos.size)
    val hidden = photos.size - 5
    val tile: @Composable (Int, Float, Boolean, Modifier) -> Unit = { i, ratio, caption, m ->
        val p = photos[i]; val last = i == 4 && hidden > 0
        val cd = if (last) stringResource(R.string.sw_more_photos, hidden + 1) else p.caption ?: stringResource(R.string.sw_photo_n, i + 1, photos.size)
        Box(m.aspectRatio(ratio).background(MaterialTheme.colorScheme.surfaceVariant).clickable(role = Role.Image) { onOpen(i) }.clearAndSetSemantics { contentDescription = cd; testTag = "show.photo.$i" }) {
            ShowPhoto(p, Modifier.matchParentSize())
            if (last) Box(Modifier.matchParentSize().background(NIGHT.copy(alpha = .5f)), contentAlignment = Alignment.Center) { Text("+${hidden + 1}", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, color = Color.White) }
            else if (caption && p.caption != null) Text(p.caption, style = MaterialTheme.typography.labelLarge, color = Color.White, maxLines = 2, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.align(Alignment.BottomStart).fillMaxWidth().background(Brush.verticalGradient(listOf(NIGHT.copy(alpha = 0f), NIGHT.copy(alpha = .76f)))).padding(start = 12.dp, end = 12.dp, top = 26.dp, bottom = 10.dp))
        }
    }
    Column(modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        if (n != 2) tile(0, 16f / 9, true, Modifier.fillMaxWidth())
        if (n > 1) Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) { for (i in (if (n == 2) 0 else 1) until n) tile(i, if (n < 4) 4f / 3 else 1f, n == 2, Modifier.weight(1f)) }
    }
}
