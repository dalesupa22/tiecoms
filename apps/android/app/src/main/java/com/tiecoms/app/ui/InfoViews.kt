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
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.PhotoCamera
import androidx.compose.material.icons.outlined.Sell
import androidx.compose.material3.Button
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SuggestionChip
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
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
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.tiecoms.app.AppContainer
import com.tiecoms.app.R
import com.tiecoms.app.core.AgendaRules
import com.tiecoms.app.core.BootstrapDTO
import com.tiecoms.app.core.CalendarEventDTO
import com.tiecoms.app.core.Company
import com.tiecoms.app.core.ConversationDTO
import com.tiecoms.app.core.IssueDTO
import com.tiecoms.app.core.MemberTags
import com.tiecoms.app.core.Names
import com.tiecoms.app.core.OrganizationDTO
import com.tiecoms.app.core.PersonDTO
import com.tiecoms.app.core.TieComsClient
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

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
            ) { ConversationIcon(c, data, GROUP_PHOTO, badge = false) }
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

/** Con quién es, bajo su nombre: cada empresa abre su perfil y la comunidad, su página. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun GroupWith(c: ConversationDTO, data: BootstrapDTO, modifier: Modifier = Modifier) {
    val companies = LocalCompanyDesk.current
    val who = rememberWho(c, data)
    val chat = c.isChat || c.isSide
    val all = remember(c, data.people, data.organizations, who) { if (chat) Names.participantOrgs(c, data).map { Company(it) } else who.places.ifEmpty { listOfNotNull(Names.org(data, who.place)?.let { Company(it) }) } }
    val gray = MaterialTheme.colorScheme.onSurfaceVariant
    Column(modifier, verticalArrangement = Arrangement.spacedBy(8.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        who.inside?.takeIf { !chat }?.let { mine ->
            Row(Modifier.semantics(mergeDescendants = true) {}.testTag("details-inside"), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Filled.Lock, null, Modifier.size(15.dp), tint = gray)
                Text(stringResource(R.string.co_only_mine, mine), Modifier.padding(start = 5.dp), style = MaterialTheme.typography.bodyMedium, color = gray)
            }
        }
        if (all.isNotEmpty()) FlowRow(Modifier.testTag("details-companies"), horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            all.take(CHIPS).forEach { co -> CompanyChip(co, Modifier.testTag("details-company-" + co.id), onOpen = companies?.let { d -> { d.open(co, c.id) } }) }
            if (all.size > CHIPS) Text(stringResource(R.string.co_and_more, all.size - CHIPS), Modifier.align(Alignment.CenterVertically), style = MaterialTheme.typography.bodySmall, color = gray)
        }
    }
}
private const val CHIPS = 6

/** Una empresa encima de su gente: tocarla abre su perfil. */
@Composable
internal fun CompanyHead(org: OrganizationDTO?, count: Int, from: String?, modifier: Modifier = Modifier) {
    val companies = LocalCompanyDesk.current
    val open = if (org != null && companies != null) Modifier.clickable(onClickLabel = Company(org).viewLabel, role = Role.Button) { companies.open(org.id, from) } else Modifier
    Row(modifier.fillMaxWidth().then(open).semantics(mergeDescendants = true) { heading() }.heightIn(min = 44.dp).padding(start = 16.dp, end = 12.dp, top = 6.dp).testTag("members-" + (org?.id ?: "none")), verticalAlignment = Alignment.CenterVertically) {
        if (org != null) { OrgMark(org, 20.dp, Modifier.clearAndSetSemantics {}); Spacer(Modifier.width(8.dp)) }
        Row(Modifier.weight(1f)) {
            Text(org?.name ?: stringResource(R.string.no_company), Modifier.weight(1f, fill = false), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(" · $count", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (org != null && companies != null) Chevron()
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
                AuthorHeader(person.name, Names.org(client.state.value.data, person.orgId)?.name ?: if (person.guest) stringResource(R.string.common_guest) else null, clean, personColor(person.id))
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

// ---------- Avisos ----------
/** Los avisos de la app («Listo», «No se pudo», «Deshacer») también dentro de una hoja, que tapa los de la pantalla. */
@Composable
internal fun BoxScope.SheetToasts() = SnackbarHost(LocalSnackbar.current, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().imePadding().padding(8.dp))

// ---------- Escribirle a alguien ----------
/** Lo que se hace en el directo con alguien: se busca o se crea. [busy]: ya se está pidiendo uno. */
@Stable
internal class Directs(private val ctx: Context, private val client: TieComsClient, private val container: AppContainer) {
    var busy by mutableStateOf(false)
        private set
    /** [then] recibe el chat, en el hilo principal. */
    fun with(userId: String, then: suspend (String) -> Unit) {
        val data = client.state.value.data
        if (busy || data == null) return
        busy = true
        container.scope.launch {
            try { val cid = openDirect(client, data, userId); withContext(Dispatchers.Main) { then(cid) } }
            catch (e: CancellationException) { throw e } catch (e: Exception) { container.toast(errorText(ctx, e)) } finally { busy = false }
        }
    }
}

@Composable
internal fun rememberDirects(): Directs {
    val ctx = LocalContext.current; val client = LocalClient.current; val container = LocalContainer.current
    return remember(ctx, client, container) { Directs(ctx, client, container) }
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

/** Pide lo de una sección y dice cómo le fue. */
private suspend fun asked(block: suspend () -> Unit): Ask = try { block(); Ask.READY } catch (e: CancellationException) { throw e } catch (_: Exception) { Ask.FAILED }

/**
 * Las reuniones que vienen con una persona o con una empresa ([id]) y las que ya pasaron. Sale al instante con lo que ya se sabe y luego se
 * refresca. [pick] escoge cuáles son suyas; vuelve a hacerlo si cambia [from].
 */
@Composable
internal fun MeetingsTogether(id: String, title: String, none: String, tag: String, from: Any, data: BootstrapDTO, onOpen: (String) -> Unit, pick: (Collection<CalendarEventDTO>, Long) -> AgendaRules.Meetings) {
    val client = LocalClient.current
    val events by client.selectRef { it.events }
    val now = rememberMinute()
    var ask by remember(id) { mutableStateOf(Ask.LOADING) }
    var tries by remember(id) { mutableStateOf(0) }
    LaunchedEffect(id, tries) {
        ask = Ask.LOADING
        val t = java.time.Instant.now()
        ask = asked { client.loadEvents(t.minusSeconds(45L * 86400), t.plusSeconds(60L * 86400)) }
    }
    val meets = remember(events, from, now) { pick(events.values, now) }
    var all by rememberSaveable(id) { mutableStateOf(false) }
    var past by rememberSaveable(id) { mutableStateOf(false) }
    InfoHeader(title + if (meets.next.isNotEmpty()) " · ${meets.next.size}" else "")
    Column(Modifier.fillMaxWidth().testTag(tag)) {
        if (meets.next.isEmpty()) Nothing(ask, none, { tries++ })
        (if (all) meets.next else meets.next.take(4)).forEach { key(it.id) { EventRow(it, data, onOpen = onOpen) } }
        if (meets.next.size > 4) MoreButton(if (all) stringResource(R.string.info_less) else stringResource(R.string.info_all_meetings, meets.next.size), "moreMeetings") { all = !all }
        if (past) meets.past.take(6).forEach { key("p" + it.id) { EventRow(it, data, onOpen = onOpen) } }
        if (meets.past.isNotEmpty()) MoreButton(stringResource(if (past) R.string.info_less else R.string.info_past_meetings), "pastMeetings") { past = !past }
    }
}

/** Unas tareas y de quién son: «Te toca a ti», «Le toca a Kiggu». [top]: cuántas se ven sin pedir el resto. [owner]: dice quién la tiene. */
internal class TaskShare(val label: String, val list: List<IssueDTO>, val top: Int = 4, val owner: Boolean = false)

/** Las tareas abiertas con una persona o con una empresa, repartidas por a quién le tocan. Lo demás, como en [MeetingsTogether]. */
@Composable
internal fun TasksTogether(id: String, title: String, none: String, tag: String, from: Any, data: BootstrapDTO, onOpen: (String) -> Unit, pick: (Collection<IssueDTO>) -> List<TaskShare>) {
    val client = LocalClient.current
    val issues by client.selectRef { it.issues }
    var ask by remember(id) { mutableStateOf(Ask.LOADING) }
    var tries by remember(id) { mutableStateOf(0) }
    LaunchedEffect(id, tries) { ask = Ask.LOADING; ask = asked { client.loadIssues(open = true) } }
    val shares = remember(issues, from) { pick(issues.values).filter { it.list.isNotEmpty() } }
    val n = shares.sumOf { it.list.size }
    var all by rememberSaveable(id) { mutableStateOf(false) }
    InfoHeader(title + if (n > 0) " · $n" else "")
    Column(Modifier.fillMaxWidth().testTag(tag)) {
        if (n == 0) Nothing(ask, none, { tries++ })
        shares.forEach { s ->
            Text(s.label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
            (if (all) s.list else s.list.take(s.top)).forEach { key(s.label, it.id) { IssueRow(it, data, showOwner = s.owner, onOpen = onOpen) } }
        }
        if (shares.any { it.list.size > it.top }) MoreButton(if (all) stringResource(R.string.info_less) else stringResource(R.string.info_all_tasks, n), "moreTasks") { all = !all }
    }
}
