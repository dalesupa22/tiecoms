package com.tiecoms.app.ui

import android.content.Context
import android.graphics.BitmapFactory
import android.widget.Toast
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material.icons.outlined.Sell
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.tiecoms.app.AppContainer
import com.tiecoms.app.R
import com.tiecoms.app.core.BootstrapDTO
import com.tiecoms.app.core.ConversationDTO
import com.tiecoms.app.core.MemberTags
import com.tiecoms.app.core.PersonDTO
import com.tiecoms.app.core.TieComsClient
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File

// CH125 · Piezas de la info del grupo y de la ficha de persona: foto, acciones rápidas y rol.

// ---------- Foto del grupo ----------
/** Lado de la foto en la ficha; la misma medida con que se precarga al guardarla. */
internal val GROUP_PHOTO = 116.dp

/** La foto de un chat grupal es redonda; sin foto son las caras de quienes están, y un círculo las recortaría. */
private fun photoShape(c: ConversationDTO, size: Dp): Shape = if (c.kind == "multi" && c.avatarUrl != null) CircleShape else RoundedCornerShape(size * 0.24f)

/**
 * La foto grande de arriba. Con [onEdit] se nota que se puede tocar: lleva la camarita encima y, si todavía no hay foto,
 * «Agregar foto» escrito debajo. Sin [onEdit] (no la administro) es solo la foto.
 */
@Composable
fun GroupPhoto(c: ConversationDTO, data: BootstrapDTO, onEdit: (() -> Unit)?) {
    val action = stringResource(if (c.avatarUrl == null) R.string.group_add_photo else R.string.group_change_photo)
    val what = stringResource(R.string.group_photo)
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Box {
            Box(
                Modifier.padding(6.dp).size(GROUP_PHOTO).clip(photoShape(c, GROUP_PHOTO))
                    .then(if (onEdit != null) Modifier.clickable(onClickLabel = action, role = Role.Button, onClick = onEdit) else Modifier)
                    .semantics { contentDescription = what }.testTag("groupPhoto"),
                contentAlignment = Alignment.Center,
            ) { ConversationIcon(c, data, GROUP_PHOTO) }
            // La camarita también responde al toque; para el lector de pantalla el botón es la foto.
            if (onEdit != null) Box(
                Modifier.align(Alignment.BottomEnd).size(42.dp).clip(CircleShape).background(MaterialTheme.colorScheme.background)
                    .clickable(onClick = onEdit).clearAndSetSemantics { testTag = "groupPhotoCamera" }.padding(3.dp).background(MaterialTheme.colorScheme.primary, CircleShape),
                contentAlignment = Alignment.Center,
            ) { Icon(Icons.Filled.PhotoCamera, null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.onPrimary) }
        }
        if (onEdit != null && c.avatarUrl == null) TextButton(onClick = onEdit, modifier = Modifier.testTag("groupPhotoAdd")) { Text(action, fontWeight = FontWeight.SemiBold) }
    }
}

/** Sube la foto y la deja lista en memoria antes de cerrar el recorte: la ficha pasa de una a otra sin parpadeo. */
internal suspend fun saveGroupPhoto(client: TieComsClient, container: AppContainer, conversationId: String, jpeg: ByteArray, px: Int) {
    val url = client.setConversationAvatar(conversationId, jpeg)?.let { client.mediaUrl(it) } ?: return
    kotlinx.coroutines.withTimeoutOrNull(4_000) { container.images.load(url, px) }
}

// ---------- Foto al crear el grupo ----------
/** Elegir y recortar la foto del grupo nuevo, como siempre. El recorte se guarda en la caché ([path], aguanta girar el teléfono). */
@Composable
fun NewGroupPhotoFlow(open: Boolean, path: String?, onDismiss: () -> Unit, onChange: (String?) -> Unit) {
    val ctx = LocalContext.current
    PhotoFlow(open, onDismiss = onDismiss, upload = { jpeg -> onChange(keepNewGroupPhoto(ctx, jpeg, path)) }, onSaved = {}, group = true,
        title = stringResource(if (path == null) R.string.group_add_photo else R.string.group_change_photo), onRemove = if (path != null) ({ onChange(null) }) else null)
}

/** El cuadrito con cámara junto al nombre del grupo nuevo; con foto elegida, su vista previa. Se sube al crear ([uploadNewGroupPhoto]). */
@Composable
fun NewGroupPhoto(path: String?, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val preview by produceState<ImageBitmap?>(null, path) {
        value = path?.let { withContext(Dispatchers.IO) { runCatching { BitmapFactory.decodeFile(it)?.asImageBitmap() }.getOrNull() } }
    }
    val action = stringResource(if (path == null) R.string.group_add_photo else R.string.group_change_photo)
    Box(
        modifier.size(56.dp).clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.secondaryContainer)
            .clickable(onClickLabel = action, role = Role.Button, onClick = onClick)
            .semantics { contentDescription = action }.testTag("newGroupPhoto"),
        contentAlignment = Alignment.Center,
    ) {
        val img = preview
        if (img != null) Image(img, null, Modifier.matchParentSize().testTag("newGroupPhotoPreview"), contentScale = ContentScale.Crop)
        else Icon(Icons.Outlined.PhotoCamera, null, tint = MaterialTheme.colorScheme.onSecondaryContainer)
    }
}

private suspend fun keepNewGroupPhoto(ctx: Context, jpeg: ByteArray, previous: String?): String = withContext(Dispatchers.IO) {
    val f = File(File(ctx.cacheDir, "photos").apply { mkdirs() }, "group-${System.currentTimeMillis()}.jpg")
    f.writeBytes(jpeg)
    previous?.let { File(it).delete() }
    f.path
}

/**
 * La foto va después de crear el grupo y sin hacer esperar: el grupo se abre y la foto aparece cuando sube. Si falla, el
 * grupo queda creado y se avisa (con el aviso del sistema: el de la app quedaría tapado por la hoja del enlace).
 */
internal fun uploadNewGroupPhoto(ctx: Context, container: AppContainer, client: TieComsClient, conversationId: String, path: String?) {
    if (path == null) return
    val app = ctx.applicationContext
    val later = ctx.getString(R.string.group_photo_later)
    container.scope.launch {
        val file = File(path)
        try { client.setConversationAvatar(conversationId, withContext(Dispatchers.IO) { file.readBytes() }) }
        catch (e: CancellationException) { throw e }
        catch (_: Exception) { withContext(Dispatchers.Main) { Toast.makeText(app, later, Toast.LENGTH_LONG).show() } }
        withContext(Dispatchers.IO) { file.delete() }
    }
}

// ---------- Acciones rápidas ----------
data class QuickAction(val label: String, val icon: ImageVector, val tag: String, val enabled: Boolean = true, val onClick: () -> Unit)

/** Fila de botones con ícono y texto, como la de WhatsApp. Con letra muy grande se desliza en vez de cortar los textos. */
@Composable
fun QuickActionsRow(actions: List<QuickAction>, modifier: Modifier = Modifier) {
    if (actions.isEmpty()) return
    val big = LocalDensity.current.fontScale > 1.3f
    Row(modifier.fillMaxWidth().then(if (big) Modifier.horizontalScroll(rememberScrollState()) else Modifier), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        actions.forEach { a ->
            Column(
                (if (big) Modifier.widthIn(min = 96.dp) else Modifier.weight(1f)).clip(RoundedCornerShape(16.dp)).background(MaterialTheme.colorScheme.surfaceContainerHigh)
                    .clickable(enabled = a.enabled, role = Role.Button, onClick = a.onClick).heightIn(min = 64.dp).padding(horizontal = 4.dp, vertical = 10.dp)
                    .semantics(mergeDescendants = true) {}.testTag(a.tag),
                horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
            ) {
                Icon(a.icon, null, Modifier.size(24.dp), tint = if (a.enabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline)
                Text(a.label, style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    color = if (a.enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.outline)
            }
        }
    }
}

// ---------- Rol en el grupo ----------
/** El rol de alguien junto a su nombre. */
@Composable
fun RolePill(text: String, modifier: Modifier = Modifier) {
    Surface(color = MaterialTheme.colorScheme.secondaryContainer, contentColor = MaterialTheme.colorScheme.onSecondaryContainer, shape = CircleShape, modifier = modifier) {
        Text(text, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp))
    }
}

/** «Tu rol aquí · Residente»: una línea que se toca para cambiarlo; sin [onEdit] solo se lee. */
@Composable
fun RoleLine(title: String, role: String?, empty: String, tag: String, modifier: Modifier = Modifier, onEdit: (() -> Unit)? = null) {
    Row(
        modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(MaterialTheme.colorScheme.surfaceContainerHigh)
            .then(if (onEdit != null) Modifier.clickable(role = Role.Button, onClick = onEdit) else Modifier)
            .heightIn(min = 56.dp).padding(horizontal = 14.dp, vertical = 8.dp).semantics(mergeDescendants = true) {}.testTag(tag),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Outlined.Sell, null, Modifier.size(20.dp), tint = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(role ?: empty, style = MaterialTheme.typography.bodyLarge, fontWeight = if (role != null) FontWeight.SemiBold else null, maxLines = 2, overflow = TextOverflow.Ellipsis,
                color = if (role != null) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (onEdit != null) Icon(Icons.Outlined.Edit, null, Modifier.padding(start = 8.dp).size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** Poner, cambiar o quitar el rol de alguien en el grupo: el mío, o el de otra persona si lo administro ([MemberTags.canEdit]). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun MemberTagSheet(c: ConversationDTO, person: PersonDTO, data: BootstrapDTO, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val container = LocalContainer.current
    val scope = rememberCoroutineScope()
    val mine = person.id == data.me.id
    val firstName = person.name.substringBefore(' ')
    val current = MemberTags.of(c, person.id)
    var text by rememberSaveable(c.id, person.id) { mutableStateOf(current ?: "") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val clean = MemberTags.clean(text)
    val usual = stringResource(R.string.mtag_ideas).split('|')
    val ideas = remember(person, clean) { MemberTags.ideas(person, usual, clean) }
    val left = MemberTags.MAX - MemberTags.length(text)

    fun save(tag: String?) {
        if (busy) return
        if (tag == current) { onClose(); return }
        busy = true; error = null
        scope.launch {
            try {
                client.setMemberTag(c.id, person.id, tag)
                container.toast(ctx.getString(if (tag == null) R.string.mtag_removed else R.string.mtag_saved))
                withContext(Dispatchers.Main) { onClose() }
            } catch (e: CancellationException) { throw e } catch (e: Exception) { error = errorText(ctx, e) } finally { busy = false }
        }
    }

    FormSheet(if (mine) stringResource(R.string.mtag_mine) else stringResource(R.string.mtag_of, firstName), onClose, tag = "roleSheet") {
        Text(stringResource(R.string.mtag_in, titleOf(ctx, c, data)), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        OutlinedTextField(
            text, { text = MemberTags.typed(it); error = null }, singleLine = true, placeholder = { Text(stringResource(R.string.mtag_ph)) },
            supportingText = if (left <= 12) ({ Text(stringResource(R.string.mtag_left, left)) }) else null, isError = error != null,
            keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(capitalization = androidx.compose.ui.text.input.KeyboardCapitalization.Sentences, imeAction = androidx.compose.ui.text.input.ImeAction.Done),
            keyboardActions = androidx.compose.foundation.text.KeyboardActions(onDone = { save(clean) }),
            modifier = Modifier.fillMaxWidth().testTag("roleField"),
        )
        if (ideas.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            ideas.forEach { idea -> SuggestionChip(onClick = { text = idea; error = null }, label = { Text(idea) }, modifier = Modifier.testTag("roleIdea-$idea")) }
        }
        Text(if (mine) stringResource(R.string.mtag_help) else stringResource(R.string.mtag_help_for, firstName), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        // Así lo verá el grupo: el nombre con su rol y lo último que esa persona escribió ahí.
        val last = client.state.value.conversations[c.id]?.messages?.lastOrNull { it.authorId == person.id && it.kind == "text" && it.deletedAt == null && !it.viewOnce && it.body.isNotBlank() }
        Text(stringResource(R.string.mtag_preview), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(MaterialTheme.colorScheme.surfaceContainerHigh).padding(12.dp).testTag("rolePreview")) {
            AuthorAvatar(person, person.id, size = 32.dp)
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(person.name, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, color = personColor(person.id), maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                    if (clean != null) RolePill(clean, Modifier.padding(start = 6.dp))
                }
                if (last != null) Text(excerpt(quoteText(ctx, last), 90), style = MaterialTheme.typography.bodyMedium, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 2.dp))
            }
        }
        ErrorText(error)
        Row(Modifier.fillMaxWidth().padding(top = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            if (current != null) TextButton(onClick = { save(null) }, enabled = !busy, modifier = Modifier.testTag("roleRemove")) { Text(stringResource(R.string.common_remove), color = MaterialTheme.colorScheme.error) }
            Spacer(Modifier.weight(1f))
            TextButton(onClick = onClose, enabled = !busy) { Text(stringResource(R.string.cancel)) }
            Spacer(Modifier.width(8.dp))
            // Con el campo vacío, «Guardar» no quita el rol por accidente: para eso está «Quitar».
            Button(onClick = { save(clean) }, enabled = !busy && clean != null && clean != current, modifier = Modifier.testTag("roleSave")) { Text(stringResource(R.string.save)) }
        }
        Spacer(Modifier.height(4.dp))
    }
}

// ---------- Listas dentro de una ficha ----------
/** Cómo va lo que se le pidió al servidor para llenar una sección. */
enum class Ask { LOADING, READY, FAILED }

/** Lo que se lee cuando una sección no tiene nada: cargando, no se pudo (con Reintentar) o de verdad no hay. */
@Composable
internal fun Nothing(ask: Ask, empty: String, onRetry: () -> Unit, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth().heightIn(min = 40.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(when (ask) { Ask.LOADING -> stringResource(R.string.loading); Ask.FAILED -> stringResource(R.string.info_failed); Ask.READY -> empty },
            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (ask == Ask.FAILED) TextButton(onClick = onRetry) { Text(stringResource(R.string.retry)) }
    }
}

/** «Ver los 12» / «Ver menos» al final de una lista recortada. */
@Composable
internal fun MoreButton(text: String, tag: String, modifier: Modifier = Modifier, onClick: () -> Unit) {
    TextButton(onClick = onClick, modifier = modifier.testTag(tag)) { Text(text, fontWeight = FontWeight.SemiBold) }
}
