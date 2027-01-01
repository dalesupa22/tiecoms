package com.tiecoms.app.ui

import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle

import androidx.compose.foundation.combinedClickable

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.widget.Toast
import androidx.annotation.OptIn
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.outlined.PlayCircle
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import androidx.media3.common.MediaItem
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.ui.PlayerView
import com.tiecoms.app.R
import com.tiecoms.app.core.ApiException
import com.tiecoms.app.core.Attachments
import com.tiecoms.app.core.AttachmentDTO
import com.tiecoms.app.core.TieComsClient
import kotlinx.coroutines.launch
import java.io.File

/** Imagen protegida de un adjunto (miniatura si hay; si no, la original), con Bearer y caché. */
@Composable
fun rememberAttachmentImage(a: AttachmentDTO, full: Boolean, px: Int): ImageBitmap? = rememberAttachmentImageState(a, full, px).image

/** 1.7.15: estado de la carga para no dejar un spinner eterno: [failed] tras reintentar; [retry] vuelve a intentar. */
class AttachmentImageState(val image: ImageBitmap?, val failed: Boolean, val retry: () -> Unit)

/**
 * Carga con reintentos (3 intentos: al instante, a los 1,5 s y a los 4 s; si había miniatura y no sirvió, el último
 * va por la original). Si nada funciona queda [AttachmentImageState.failed] y la vista ofrece «Reintentar».
 */
@Composable
fun rememberAttachmentImageState(a: AttachmentDTO, full: Boolean, px: Int): AttachmentImageState {
    val client = LocalClient.current
    val container = LocalContainer.current
    val path = if (full || a.thumbUrl == null) a.url else a.thumbUrl
    var attempt by remember(path) { mutableStateOf(0) }
    var failed by remember(path) { mutableStateOf(false) }
    // CH035: las miniaturas (no el tamaño completo del visor) quedan en memoria por sesión: al reaparecer la fila
    // se pintan en el primer fotograma, sin spinner ni otra descarga.
    val keep = if (full) null else client.sessionGeneration
    val ready = if (keep != null) client.mediaUrl(path)?.let { container.images.cachedPrivate(it, px, keep) } else null
    val img by produceState<ImageBitmap?>(ready, path, px, client.sessionGeneration, attempt) {
        failed = false
        // Un video nunca se baja para pintarlo como foto: sin miniatura queda el fondo con ▶.
        if (a.isVideo && a.thumbUrl == null) return@produceState
        val delays = listOf(0L, 1_500L, 4_000L)
        for ((n, wait) in delays.withIndex()) {
            if (wait > 0) kotlinx.coroutines.delay(wait)
            // Último intento: si la miniatura no carga, la original (la miniatura puede no existir todavía).
            val p = if (n == delays.lastIndex && !full && a.thumbUrl != null && !a.isVideo) a.url else path
            val url = client.mediaUrl(p) ?: break
            val got = runCatching { container.images.load(url, px, client.bearer(), keepSession = keep) }.getOrNull()
            if (got != null) { value = got; return@produceState }
        }
        failed = true
    }
    return AttachmentImageState(img, failed && img == null) { attempt++ }
}

/**
 * Adjuntos dentro de la burbuja: cuadrícula de fotos y videos (1–4 visibles y «+N» en la última) y chips de archivo
 * con ícono, nombre y tamaño. El chat y las copias compartidas abren los PDF dentro de la app.
 */
@Composable
fun AttachmentsBlock(list: List<AttachmentDTO>, fg: Color, onOpenMedia: (Int) -> Unit, onOpenFile: (AttachmentDTO) -> Unit,
                     mine: Boolean = false, onCreateIssue: ((String) -> Unit)? = {},
                     /** Mantener una foto, video o archivo abre el menú del mensaje (reacciones), como el resto de la burbuja. */
                     onLongPress: (() -> Unit)? = null,
                     /** PDFs: abrir el visor propio (false) o directo en modo firma (true). null delega en onOpenFile. */
                     onOpenPdf: ((AttachmentDTO, Boolean) -> Unit)? = null) {
    if (list.isEmpty()) return
    val media = list.filter { it.isImage || it.isVideo }
    val voices = list.filter { it.isVoice }
    val files = list.filter { !it.isImage && !it.isVideo && !it.isVoice }
    Column(Modifier.padding(bottom = 4.dp).testTag("attachments"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        voices.forEach { VoiceBubble(it, fg, mine, onCreateIssue) }
        if (media.size == 1) {
            val a = media[0]
            val ratio = if ((a.width ?: 0) > 0 && (a.height ?: 0) > 0) (a.width!!.toFloat() / a.height!!).coerceIn(0.6f, 1.8f) else 4f / 3f
            MediaTile(a, Modifier.widthIn(max = 260.dp).fillMaxWidth().aspectRatio(ratio), null, onLongPress) { onOpenMedia(0) }
        } else if (media.size > 1) {
            val shown = media.take(4)
            val extra = media.size - shown.size
            shown.chunked(2).forEachIndexed { r, pair ->
                Row(Modifier.widthIn(max = 260.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    pair.forEachIndexed { c, a ->
                        val i = r * 2 + c
                        MediaTile(a, Modifier.weight(1f).aspectRatio(1f), if (i == shown.lastIndex && extra > 0) extra else null, onLongPress) { onOpenMedia(i) }
                    }
                    if (pair.size == 1) Spacer(Modifier.weight(1f))
                }
            }
        }
        list.mapNotNull { it.provenance }.distinct().forEach { provenance ->
            var open by remember(provenance) { mutableStateOf(false) }
            androidx.compose.material3.TextButton(onClick = { open = true }, modifier = Modifier.heightIn(min = 40.dp).testTag("mediaCredits")) { Text(stringResource(R.string.media_credits), color = fg) }
            if (open) androidx.compose.material3.AlertDialog(onDismissRequest = { open = false }, title = { Text(provenance.title) },
                text = { androidx.compose.foundation.text.selection.SelectionContainer { Text(provenance.attribution) } },
                confirmButton = { androidx.compose.material3.TextButton(onClick = { open = false }) { Text(stringResource(R.string.close)) } })
        }
        val office = LocalOfficeEditor.current
        val client = LocalClient.current
        val ctx = LocalContext.current
        files.forEach { f ->
            if (onOpenPdf != null && com.tiecoms.app.core.Signing.isPdf(f)) PdfChip(f, fg, onLongPress) { sign -> onOpenPdf(f, sign) }
            else FileChip(f, fg, onLongPress,
                onEdit = office?.takeIf { it.available && com.tiecoms.app.core.Office.editable(f) }?.let { o -> { o.open(ctx, client, f) } }) { onOpenFile(f) }
        }
    }
}

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
private fun MediaTile(a: AttachmentDTO, modifier: Modifier, more: Int?, onLongPress: (() -> Unit)?, onClick: () -> Unit) {
    val st = if (!a.isGif) rememberAttachmentImageState(a, full = false, px = 480) else null
    val img = st?.image
    val label = if (a.isVideo) stringResource(R.string.att_video) else stringResource(R.string.att_photo)
    Box(modifier.clip(RoundedCornerShape(12.dp)).background(Color(0x22000000)).combinedClickable(onClick = onClick, onLongClick = onLongPress)
        .semantics { contentDescription = "$label ${a.name}" }.testTag("att-${a.id}"), contentAlignment = Alignment.Center) {
        if (a.isGif) AnimatedMediaImage(a.url, a.name, Modifier.fillMaxSize(), px = 480)
        else if (img != null) Image(img, null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize().testTag("attImg-${a.id}"))
        else if (!a.isVideo && st?.failed == true) ImageRetry(st.retry, Modifier.testTag("attRetry-${a.id}"))
        else if (!a.isVideo) CircularProgressIndicator(Modifier.size(22.dp), strokeWidth = 2.dp)
        if (a.isVideo) Icon(Icons.Outlined.PlayCircle, null, tint = Color.White, modifier = Modifier.size(44.dp))
        if (more != null) Box(Modifier.fillMaxSize().background(Color(0x99000000)), contentAlignment = Alignment.Center) {
            Text(stringResource(R.string.att_more, more), color = Color.White, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.Bold)
        }
    }
}

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
private fun FileChip(a: AttachmentDTO, fg: Color, onLongPress: (() -> Unit)?, onEdit: (() -> Unit)? = null, onClick: () -> Unit) {
    Surface(color = fg.copy(alpha = 0.10f), shape = RoundedCornerShape(12.dp),
        modifier = Modifier.widthIn(max = 280.dp).clip(RoundedCornerShape(12.dp)).combinedClickable(onClick = onClick, onLongClick = onLongPress).testTag("attFile-${a.id}")) {
        Row(Modifier.padding(horizontal = 10.dp, vertical = 8.dp).heightIn(min = 36.dp), verticalAlignment = Alignment.CenterVertically) {
            FileBadge(a.contentType, a.name, on = fg)
            Spacer(Modifier.width(8.dp))
            Column(Modifier.weight(1f, fill = false)) {
                Text(a.name, color = fg, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                Text(Attachments.size(a.sizeBytes), color = fg.copy(alpha = 0.75f), style = MaterialTheme.typography.labelSmall)
            }
            if (onEdit != null) androidx.compose.material3.TextButton(onClick = onEdit, modifier = Modifier.padding(start = 4.dp).testTag("attEdit-${a.id}"),
                contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 8.dp)) {
                Text(stringResource(R.string.att_edit), color = fg, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, maxLines = 1)
            }
        }
    }
}

internal suspend fun attachmentToast(ctx: Context, text: CharSequence) = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) { Toast.makeText(ctx, text, Toast.LENGTH_SHORT).show() }

/** Descarga (con caché) y abre con otra app: visor de PDF, hoja de cálculo, galería… */
suspend fun openAttachment(ctx: Context, client: TieComsClient, a: AttachmentDTO) {
    val dir = File(ctx.cacheDir, "att/${a.id}").apply { mkdirs() }
    val f = File(dir, com.tiecoms.app.platform.ShareIntake.safeName(a.name, a.contentType, 0))
    try {
        if (com.tiecoms.app.core.WaPrivacy.source(a.url) != null || com.tiecoms.app.core.Signing.isPdf(a) || !f.exists() || f.length() == 0L) {
            attachmentToast(ctx, ctx.getString(R.string.att_downloading))
            client.downloadAttachment(a.url, f)
        }
        val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".files", f)
        val view = Intent(Intent.ACTION_VIEW).setDataAndType(uri, a.contentType).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) { ctx.startActivity(Intent.createChooser(view, ctx.getString(R.string.att_open_with)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
    } catch (_: ActivityNotFoundException) {
        attachmentToast(ctx, ctx.getString(R.string.att_no_app))
    } catch (e: ApiException) {
        attachmentToast(ctx, ctx.getString(if (e.status == 403) R.string.att_out_of_history else R.string.att_unavailable))
    } catch (e: Exception) {
        attachmentToast(ctx, errorText(ctx, e))
    }
}

/**
 * Visor a pantalla completa: deslizar entre fotos y videos, pellizcar o doble toque para acercar, video con Media3. [plain]: fotos con las
 * que se presenta una empresa; no son de un chat, así que solo se ven, con su pie arriba, y se abren con otra app.
 */
@OptIn(UnstableApi::class)
@androidx.compose.runtime.Composable
fun MediaViewer(media: List<AttachmentDTO>, start: Int, plain: Boolean = false, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val scope = rememberCoroutineScope()
    val privacy = client.state.collectAsStateWithLifecycle().value.waPrivacy
    val sources = remember(media) { media.mapNotNull { com.tiecoms.app.core.WaPrivacy.source(it.url) }.distinct() }
    val epochs = remember(sources) { sources.associateWith(privacy::token) }
    val permitted = sources.all { privacy.allows(it) && epochs[it] == privacy.token(it) }
    LaunchedEffect(permitted) { if (!permitted) onClose() }
    if (!permitted) return
    val pager = rememberPagerState(initialPage = start.coerceIn(0, (media.size - 1).coerceAtLeast(0))) { media.size }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Box(Modifier.fillMaxSize().background(Color.Black).testTag("mediaViewer")) {
            HorizontalPager(pager, Modifier.fillMaxSize(), beyondViewportPageCount = 0) { i ->
                val a = media[i]
                if (a.isVideo) VideoPage(a, active = pager.currentPage == i) else ZoomImage(a, active = pager.currentPage == i)
            }
            Row(Modifier.fillMaxWidth().safeDrawingPadding().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onClose, modifier = Modifier.testTag("viewerClose")) { Icon(Icons.Filled.Close, stringResource(R.string.close), tint = Color.White) }
                Text(if (media.size > 1 && !plain) stringResource(R.string.att_count, pager.currentPage + 1, media.size) else media.getOrNull(pager.currentPage)?.name ?: "",
                    color = Color.White, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f).testTag("viewerCount"))
                if (!plain) androidx.compose.material3.TextButton(onClick = { media.getOrNull(pager.currentPage)?.takeIf { it.isImage }?.let { a -> scope.launch {
                    try { com.tiecoms.app.platform.AttachmentActions.copyImage(ctx, client, a); attachmentToast(ctx, ctx.getString(R.string.toast_copied)) }
                    catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException) throw e; attachmentToast(ctx, errorText(ctx, e)) }
                } } }, enabled = media.getOrNull(pager.currentPage)?.isImage == true, modifier = Modifier.testTag("viewerCopyImage")) { Text(stringResource(R.string.copy_image), color = Color.White) }
                IconButton(onClick = { media.getOrNull(pager.currentPage)?.let { a -> scope.launch { openAttachment(ctx, client, a) } } }) {
                    Icon(Icons.AutoMirrored.Outlined.OpenInNew, stringResource(R.string.att_open_with), tint = Color.White)
                }
                // 1.7.14: Preguntar a gg · Crear tarea · Compartir · Reenviar (lo que permita el chat de origen).
                if (!plain) FileActionsButton(media.getOrNull(pager.currentPage), Color.White, onClose)
            }
        }
    }
}

@Composable
private fun ZoomImage(a: AttachmentDTO, active: Boolean = true) {
    val thumb = if (!a.isGif) rememberAttachmentImage(a, full = false, px = 480) else null
    val fullSt = if (!a.isGif) rememberAttachmentImageState(a, full = true, px = 2048) else null
    val full = fullSt?.image
    ZoomBox(a.id) { zoomed ->
        val img = full ?: thumb
        if (a.isGif) AnimatedMediaImage(a.url, a.name, zoomed.testTag("viewerImage"), fit = true, px = 2048, active = active)
        else if (img != null) Image(img, a.name, contentScale = ContentScale.Fit, modifier = zoomed.testTag("viewerImage"))
        else if (fullSt?.failed == true) ImageRetry(fullSt.retry, tint = Color.White)
        else CircularProgressIndicator(color = Color.White)
    }
}

/** Pellizcar o doble toque para acercar: lo que se acerca se pinta con el modificador que recibe [content]. */
@Composable
internal fun ZoomBox(key: Any, content: @Composable (Modifier) -> Unit) {
    var zoom by remember { mutableFloatStateOf(1f) }
    var offset by remember { mutableStateOf(Offset.Zero) }
    Box(Modifier.fillMaxSize()
        .pointerInput(key) { detectTapGestures(onDoubleTap = { if (zoom > 1f) { zoom = 1f; offset = Offset.Zero } else zoom = 2.5f }) }
        .pointerInput(key) {
            detectTransformGestures { _, pan, gz, _ ->
                zoom = (zoom * gz).coerceIn(1f, 5f)
                offset = if (zoom == 1f) Offset.Zero else offset + pan
            }
        }, contentAlignment = Alignment.Center) {
        content(Modifier.fillMaxSize().graphicsLayer { scaleX = zoom; scaleY = zoom; translationX = offset.x; translationY = offset.y })
    }
}

/** «No se pudo cargar · Reintentar»: en vez de un spinner que nunca termina. */
@Composable
fun ImageRetry(onRetry: () -> Unit, modifier: Modifier = Modifier, tint: Color = MaterialTheme.colorScheme.onSurfaceVariant) {
    Column(modifier.clip(RoundedCornerShape(10.dp)).clickable(onClick = onRetry).padding(8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text("↻", color = tint, style = MaterialTheme.typography.titleLarge)
        Text(stringResource(R.string.img_retry), color = tint, style = MaterialTheme.typography.labelSmall)
    }
}

@OptIn(UnstableApi::class)
@Composable
private fun VideoPage(a: AttachmentDTO, active: Boolean) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val container = LocalContainer.current
    val url = remember(a.url) { client.mediaUrl(a.url) } ?: return
    // Bearer en la cabecera y Range (206) para que el reproductor pueda buscar sin bajar todo el archivo.
    val token by produceState<String?>(null, a.id) { value = client.bearer() }
    val t = token ?: return Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Color.White) }
    val player = remember(a.id, t) {
        val http = OkHttpDataSource.Factory(container.okHttp).setDefaultRequestProperties(mapOf("authorization" to "Bearer $t"))
        ExoPlayer.Builder(ctx).setMediaSourceFactory(DefaultMediaSourceFactory(http)).build().apply {
            addListener(object : androidx.media3.common.Player.Listener {
                override fun onPlayerError(error: androidx.media3.common.PlaybackException) {
                    val denied = generateSequence<Throwable>(error) { it.cause }.filterIsInstance<androidx.media3.datasource.HttpDataSource.InvalidResponseCodeException>().any { it.responseCode in listOf(403, 404) }
                    if (denied) com.tiecoms.app.core.WaPrivacy.source(a.url)?.let(client::denyWaSource)
                }
            })
            setMediaItem(MediaItem.fromUri(url)); prepare()
        }
    }
    DisposableEffect(player) { onDispose { player.release() } }
    androidx.compose.runtime.LaunchedEffect(active) { player.playWhenReady = active; if (!active) player.pause() }
    AndroidView(factory = { PlayerView(it).apply { this.player = player; useController = true } }, modifier = Modifier.fillMaxSize().testTag("viewerVideo"))
}


/** Clip del compositor: Fotos y videos (selector del sistema, hasta 10), Cámara o Archivos. */
@Composable
fun AttachPicker(open: Boolean, onDismiss: () -> Unit, onPicked: (List<android.net.Uri>) -> Unit, onEvent: (() -> Unit)? = null, onIssue: (() -> Unit)? = null,
                 /** Sidechat que salió de un asunto: «Tarea del asunto». */
                 onTask: (() -> Unit)? = null,
                 /** 1.6.6: «📹 Reunión ahora» y «📅 Agendar reunión con enlace» (Meet, Teams o Zoom). */
                 onMeetNow: (() -> Unit)? = null, onMeetSchedule: (() -> Unit)? = null,
                 /** Correo en el chat (docs/CORREO.md): «Correo» y «Mensaje de WhatsApp». */
                 onMail: (() -> Unit)? = null, onWhatsApp: (() -> Unit)? = null,
                 onWhatsAppShare: (() -> Unit)? = null,
                 /** 1.7.13: «✨ Responder por mí» de gg (antes una ✨ suelta en la barra de escribir). */
                 onGgReply: (() -> Unit)? = null,
                 /**
                  * 1.7.17: lo que antes iba suelto en la barra de escribir y le quitaba espacio al texto (Josué, 14-oct-2026:
                  * «para escribir me toca copiar el texto en otro chat y pegarlo»): GIF, Traer, Programar y Una vista.
                  */
                 onGif: (() -> Unit)? = null, onBring: (() -> Unit)? = null, onSchedule: (() -> Unit)? = null,
                 viewOnce: Boolean? = null, onViewOnce: (() -> Unit)? = null) {
    val ctx = LocalContext.current
    // Saveable: si el sistema recrea la actividad mientras la cámara está abierta, la foto no se pierde.
    var cameraUri by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf<android.net.Uri?>(null) }
    var cameraFile by androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf<String?>(null) }
    val container = LocalContainer.current
    val media = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia(Attachments.MAX_PER_MESSAGE)) { onPicked(it) }
    val camera = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.TakePicture()) { ok ->
        // Algunas apps de cámara devuelven «cancelado» aunque guardaron la foto: vale si el archivo tiene contenido.
        val wrote = cameraFile?.let { File(it).length() > 0 } == true
        cameraUri?.takeIf { ok || wrote }?.let { onPicked(listOf(it)) }
        if (!ok && !wrote) cameraFile?.let { File(it).delete() }
        cameraUri = null; cameraFile = null
    }
    val cameraGate = rememberCameraGate()
    val docs = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.OpenMultipleDocuments()) { onPicked(it.take(Attachments.MAX_PER_MESSAGE)) }
    // El «＋» del compositor (docs/GRUPOS.md): fotos, cámara y archivos; luego Evento y Asunto, creados a mano.
    if (open) ComposerActionSheet(stringResource(R.string.bar_plus), listOfNotNull<SheetItem>(
        onGgReply?.let { SheetItem(ctx.getString(R.string.ggs_reply_for_me), "✨", tag = "plusGgReply", onClick = it) },
    ) + (if (onGgReply != null) listOf(null) else emptyList()) + listOf<SheetItem?>(
        SheetItem(ctx.getString(R.string.att_photos_pick), "🖼", tag = "attPhotos") {
            media.launch(androidx.activity.result.PickVisualMediaRequest(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageAndVideo))
        },
        SheetItem(ctx.getString(R.string.att_camera), "📷", tag = "attCamera") { cameraGate {
            val f = File(ctx.cacheDir, "photos/att-" + java.util.UUID.randomUUID().toString().take(8) + ".jpg").apply { parentFile?.mkdirs() }
            val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".files", f)
            cameraUri = uri; cameraFile = f.absolutePath
            runCatching { camera.launch(uri) }.onFailure { container.toast(ctx.getString(R.string.att_camera_unavailable)) }
        } },
        SheetItem(ctx.getString(R.string.att_files_pick), "📎", tag = "attFiles") { docs.launch(arrayOf("*/*")) },
    ) + listOfNotNull(
        onGif?.let { SheetItem(ctx.getString(R.string.creative_title), "GIF", tag = "plusGif", onClick = it) },
        onSchedule?.let { SheetItem(ctx.getString(R.string.sched_button), "🕒", tag = "plusSchedule", onClick = it) },
        onViewOnce?.let { SheetItem(ctx.getString(if (viewOnce == true) R.string.vo_toggle_off else R.string.vo_toggle_on), "①", tag = "plusViewOnce", onClick = it) },
        onBring?.let { SheetItem(ctx.getString(R.string.imp_action), "⤓", tag = "plusBring", onClick = it) },
    ) + (if (onMeetNow != null || onMeetSchedule != null) listOf(null) else emptyList()) + listOfNotNull(
        onMeetNow?.let { SheetItem(ctx.getString(R.string.meet_now), "", tag = "plusMeetNow", onClick = it) },
        onMeetSchedule?.let { SheetItem(ctx.getString(R.string.meet_schedule), "", tag = "plusMeetSchedule", onClick = it) },
    ) + (if (onMail != null || onWhatsApp != null) listOf(null) else emptyList()) + listOfNotNull(
        onMail?.let { SheetItem(ctx.getString(R.string.web_mail_fromChat), "✉", tag = "plusMail", onClick = it) },
        onWhatsApp?.let { SheetItem(ctx.getString(R.string.motion_whatsapp_import), "✆", tag = "plusWhatsApp", onClick = it) },
        onWhatsAppShare?.let { SheetItem(ctx.getString(R.string.motion_whatsapp_share), "✆", tag = "plusWhatsAppShare", onClick = it) },
    ) + (if (onEvent != null || onIssue != null || onTask != null) listOf(null) else emptyList()) + listOfNotNull(
        onTask?.let { SheetItem(ctx.getString(R.string.task_add_here), "☑", tag = "plusTask", onClick = it) },
        onEvent?.let { SheetItem(ctx.getString(R.string.bar_new_event), "📅", tag = "plusEvent", onClick = it) },
        onIssue?.let { SheetItem(ctx.getString(R.string.bar_new_issue), "◆", tag = "plusIssue", onClick = it) },
    ), onDismiss)
}

/** Vista previa de lo adjuntado, antes de enviar: miniaturas con «Quitar» y la barra de subida de cada archivo. */
@Composable
fun PendingFiles(files: List<Attachments.Shared>, uploading: Pair<Int, Float>?, onRemove: (Attachments.Shared) -> Unit) {
    val removeLabel = stringResource(R.string.att_remove)
    androidx.compose.foundation.lazy.LazyRow(
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 12.dp, vertical = 6.dp),
        modifier = Modifier.testTag("pendingFiles"),
    ) {
        items(files.size) { i ->
            val f = files[i]
            Column(Modifier.width(84.dp)) {
                Box {
                    SharedThumb(f)
                    if (uploading == null) Surface(shape = androidx.compose.foundation.shape.CircleShape, color = Color(0xCC000000),
                        modifier = Modifier.align(Alignment.TopEnd).padding(4.dp).size(26.dp).clickable { onRemove(f) }
                            .semantics { contentDescription = "$removeLabel ${f.name}" }.testTag("attRemove-$i")) {
                        Icon(Icons.Filled.Close, null, tint = Color.White, modifier = Modifier.padding(4.dp))
                    }
                }
                if (uploading != null) androidx.compose.material3.LinearProgressIndicator(
                    progress = { if (i < uploading.first) 1f else if (i == uploading.first) uploading.second else 0f },
                    modifier = Modifier.fillMaxWidth().padding(top = 4.dp).testTag("attProgress-$i"))
            }
        }
    }
}
