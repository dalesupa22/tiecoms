package com.tiecoms.app.ui

import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup

import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.text.style.TextOverflow
import kotlin.math.roundToInt
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tiecoms.app.BuildConfig
import com.tiecoms.app.R
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.outlined.Business
import androidx.compose.material.icons.outlined.Call
import androidx.compose.material.icons.outlined.Edit
import androidx.compose.material.icons.outlined.Event
import androidx.compose.material.icons.outlined.PersonAdd
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Sell
import androidx.compose.material.icons.outlined.TaskAlt
import androidx.compose.material.icons.outlined.Videocam
import androidx.compose.ui.draw.clip
import com.tiecoms.app.core.AgendaRules
import com.tiecoms.app.core.ApiException
import com.tiecoms.app.core.GroupInfo
import com.tiecoms.app.core.GroupAdmins
import com.tiecoms.app.core.InvitationPreviewDTO
import com.tiecoms.app.core.Names
import com.tiecoms.app.ui.theme.Brand
import kotlinx.coroutines.launch

// ---------- Info del chat ----------
/**
 * Se abre al tocar el nombre del chat. En un grupo (CH125, como la de la web): foto y nombre que se cambian ahí mismo,
 * acciones rápidas, mi rol, quiénes están y qué hacen, reuniones, tareas, ajustes y salir. En un directo, la ficha de la
 * otra persona.
 */
@Composable
fun DetailsScreen(
    id: String, onBack: () -> Unit, onOpenIssue: (String) -> Unit, onOpenEvent: (String) -> Unit, onOpenConversation: (String) -> Unit,
    onAddMembers: (String) -> Unit = {}, onLeft: () -> Unit = onBack,
    /** Buscar en el chat: vuelve a él con el buscador abierto. */
    onSearch: (String) -> Unit = {},
) {
    val client = LocalClient.current
    val container = LocalContainer.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val state by client.state.collectAsStateWithLifecycle()
    val data = state.data
    val meta = data?.conversations?.firstOrNull { it.id == id }
    val other = meta?.takeIf { it.kind == "direct" && !it.isSide }?.let { Names.otherInDirect(it, data) }
    var newIssue by rememberSaveable { mutableStateOf(false) }
    var newEvent by rememberSaveable { mutableStateOf(false) }
    var confirmLeave by rememberSaveable { mutableStateOf(false) }
    SimpleScaffold(title = stringResource(if (meta == null) R.string.details else if (meta.kind == "direct" && !meta.isSide) R.string.info_person else R.string.info_group), onBack = onBack) {
        if (meta == null) {
            Text(stringResource(R.string.chat_not_found), Modifier.padding(24.dp))
            return@SimpleScaffold
        }
        var ask by remember(id) { mutableStateOf(Ask.LOADING) }
        var tries by remember(id) { mutableStateOf(0) }
        LaunchedEffect(id, tries) {
            ask = Ask.LOADING
            runCatching { client.loadBlocks() }
            // La ficha de un directo pide lo que tienen en común; un grupo, lo suyo.
            if (other == null) ask = try {
                client.loadEvents(java.time.Instant.now().minusSeconds(3600), java.time.Instant.now().plusSeconds(60L * 86400), id)
                client.loadIssues(conversationId = id); Ask.READY
            } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (_: Exception) { Ask.FAILED }
        }
        PersonActionsHost(id, onOpenConversation) { actions ->
            if (other != null) LazyColumn(Modifier.fillMaxWidth().testTag("participants")) {
                item(key = "person") {
                    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 8.dp, bottom = 16.dp)) {
                        PersonBody(other, id, actions, onOpenConversation, onOpenEvent, onOpenIssue, onSearch = { onSearch(id) })
                    }
                }
                item(key = "mute") { HorizontalDivider(); MuteSwitchRow(meta); HorizontalDivider(); ChatSoundRow(meta); HorizontalDivider() }
                item(key = "about") { ScopeText(meta, data, Modifier.padding(16.dp)) }
            } else GroupInfoList(
                meta, state, data, actions, ask, onRetry = { tries++ }, onOpenIssue = onOpenIssue, onOpenEvent = onOpenEvent, onOpenConversation = onOpenConversation,
                onAddMembers = { onAddMembers(id) }, onSearch = { onSearch(id) }, onNewEvent = { newEvent = true }, onNewIssue = { newIssue = true }, onLeave = { confirmLeave = true },
            )
        }
        if (newIssue) NewIssueDialog(id, null, "", onClose = { newIssue = false }, onCreated = onOpenIssue)
        if (newEvent) EventDialog(id, onClose = { newEvent = false })
        if (confirmLeave) AlertDialog(
            onDismissRequest = { confirmLeave = false }, text = { Text(stringResource(R.string.chat_leave_confirm)) },
            confirmButton = { TextButton(onClick = {
                confirmLeave = false
                scope.launch { runCatching { client.removeMember(id, data.me.id) }.onSuccess { onLeft() }.onFailure { e -> container.toast(errorText(ctx, e)) } }
            }, modifier = Modifier.testTag("confirmLeave")) { Text(stringResource(R.string.menu_leave)) } },
            dismissButton = { TextButton(onClick = { confirmLeave = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

/** Cuántas personas, reuniones y tareas se ven antes de «Ver los N»: así todo lo del grupo queda a un par de gestos. */
private const val PEOPLE_SHOWN = 8
private const val ROWS_SHOWN = 3

@Composable
private fun GroupInfoList(
    meta: com.tiecoms.app.core.ConversationDTO, state: com.tiecoms.app.core.ClientState, data: com.tiecoms.app.core.BootstrapDTO, actions: PersonActions, ask: Ask, onRetry: () -> Unit,
    onOpenIssue: (String) -> Unit, onOpenEvent: (String) -> Unit, onOpenConversation: (String) -> Unit, onAddMembers: () -> Unit, onSearch: () -> Unit,
    onNewEvent: () -> Unit, onNewIssue: () -> Unit, onLeave: () -> Unit,
) {
    val client = LocalClient.current
    val container = LocalContainer.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val id = meta.id
    val title = titleOf(ctx, meta, data)
    val ws = data.workspaces.firstOrNull { it.id == meta.workspaceId }
    // Reuniones y tareas también en directos y chats grupales (SPEC-v4 §E). Los terceros participan en las tareas pero no
    // las crean ni invitan (docs/GRUPOS.md).
    val canWork = meta.canPost
    val guest = ws?.myRole == "guest"
    val me = data.me.id
    val launcher = rememberCallLauncher()
    var reportUser by remember { mutableStateOf<String?>(null) }
    var blockUser by remember { mutableStateOf<com.tiecoms.app.core.PersonDTO?>(null) }
    val adminSession = client.sessionGeneration
    var adminAction by remember(client, id, adminSession) { mutableStateOf<Pair<GroupAdmins.Action, com.tiecoms.app.core.PersonDTO>?>(null) }
    var inviting by rememberSaveable { mutableStateOf(false) }
    if (inviting && ws != null) InviteSheet(InviteTarget.Group(ws, meta), onClose = { inviting = false })
    val companies = LocalCompanyDesk.current
    var profileOf by rememberSaveable { mutableStateOf<String?>(null) }
    profileOf?.let { pid -> Names.person(data, pid)?.let { p ->
        PersonProfileSheet(p, id, onDismiss = { profileOf = null }, onOpenConversation = onOpenConversation, onOpenEvent = onOpenEvent, onOpenIssue = onOpenIssue)
    } }

    // Nombre y foto: quien administra; en un chat grupal, cualquiera que pueda escribir ([GroupInfo.canEditFace]).
    val canEdit = GroupInfo.canEditFace(meta)
    var renaming by rememberSaveable { mutableStateOf(false) }
    var photoFlow by rememberSaveable { mutableStateOf(false) }
    var confirmRemove by rememberSaveable { mutableStateOf(false) }
    var photoError by remember { mutableStateOf<String?>(null) }
    val photoPx = with(androidx.compose.ui.platform.LocalDensity.current) { GROUP_PHOTO.roundToPx() }
    if (renaming && canEdit) RenameGroupDialog(id, meta.name ?: title, onClose = { renaming = false })
    PhotoFlow(photoFlow && canEdit, onDismiss = { photoFlow = false }, upload = { saveGroupPhoto(client, container, id, it, photoPx) },
        onSaved = { photoError = null; container.toast(ctx.getString(R.string.group_photo_saved)) }, group = true,
        title = stringResource(if (meta.avatarUrl == null) R.string.group_add_photo else R.string.group_change_photo),
        onRemove = if (meta.avatarUrl != null) ({ confirmRemove = true }) else null)
    if (confirmRemove) RemovePhotoDialog(onConfirm = {
        scope.launch { runCatching { client.removeConversationAvatar(id) }.onSuccess { photoError = null; container.toast(ctx.getString(R.string.group_photo_removed)) }.onFailure { photoError = errorText(ctx, it) } }
    }, onDismiss = { confirmRemove = false }, group = true)

    val people = remember(data, meta.memberIds, meta.adminIds) { GroupInfo.people(data, meta) }
    var query by rememberSaveable(id) { mutableStateOf("") }
    var allPeople by rememberSaveable(id) { mutableStateOf(false) }
    val searching = query.isNotBlank()
    val found = remember(people, query, meta.memberTags) { GroupInfo.find(data, meta, people, query) }
    // Por empresa: con más de una, cada quien queda debajo de la suya.
    val sides = remember(found, data.organizations) { GroupInfo.byCompany(data, found) }
    val shown = remember(sides, searching, allPeople) { if (searching || allPeople || people.size <= PEOPLE_SHOWN + 1) sides else GroupInfo.first(sides, PEOPLE_SHOWN) }
    val now = rememberMinute()
    val upcoming = remember(state.events, now) { state.events.values.filter { it.conversationId == id && it.cancelledAt == null && AgendaRules.end(it) > now }.sortedWith(AgendaRules.byStart) }
    val issues = remember(state.issues) { state.issues.values.filter { it.conversationId == id && !it.closed && it.parentIssueId == null }.sortedWith(compareBy({ it.dueDate ?: "9" }, { it.title })) }
    var allEvents by rememberSaveable(id) { mutableStateOf(false) }
    var allIssues by rememberSaveable(id) { mutableStateOf(false) }

    val row: @Composable (com.tiecoms.app.core.PersonDTO) -> Unit = { p ->
        PersonRow(p, data, meta, under = sides.size > 1, blocked = p.id in state.blockedUserIds, actions = actions, canTask = canWork && !guest, onOpen = { if (companies != null) companies.person(p.id, id) else profileOf = p.id },
            onCompany = companies?.let { d -> { org -> d.open(org, id) } }, onReport = { reportUser = p.id }, onBlock = { blockUser = p }, onAdmin = { a -> adminAction = a to p })
    }
    LazyColumn(Modifier.fillMaxWidth().testTag("participants"), contentPadding = androidx.compose.foundation.layout.PaddingValues(bottom = 32.dp)) {
        item(key = "hero") {
            Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                GroupPhoto(meta, data, onEdit = if (canEdit) ({ photoFlow = true }) else null)
                Row(
                    Modifier.clip(RoundedCornerShape(12.dp))
                        .then(if (canEdit) Modifier.clickable(onClickLabel = stringResource(R.string.group_rename), role = Role.Button) { renaming = true }.heightIn(min = 48.dp).testTag("groupRename") else Modifier.padding(top = 8.dp))
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(title, style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.Center, maxLines = 3, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false).semantics { heading() })
                    if (canEdit) androidx.compose.material3.Icon(Icons.Outlined.Edit, null, Modifier.padding(start = 8.dp).size(18.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                val count = stringResource(R.string.participants_n, people.size)
                Text(listOfNotNull(if (meta.kind == "multi") Names.labels.groupChat else null, count).joinToString(" · "), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
                GroupWith(meta, data, Modifier.padding(top = 10.dp))
                ErrorText(photoError)
                QuickActionsRow(buildList {
                    if (data.callsEnabled && meta.canPost && !meta.isSide) {
                        add(QuickAction(stringResource(R.string.person_call), Icons.Outlined.Call, "infoCall") { launcher.launch(false) { container.calls.start(id, "audio") } })
                        add(QuickAction(stringResource(R.string.person_video), Icons.Outlined.Videocam, "infoVideo") { launcher.launch(true) { cam -> container.calls.start(id, if (cam) "video" else "audio") } })
                    }
                    if (canWork) {
                        add(QuickAction(stringResource(R.string.info_meeting), Icons.Outlined.Event, "infoMeeting", onClick = onNewEvent))
                        if (!guest) add(QuickAction(stringResource(R.string.info_task), Icons.Outlined.TaskAlt, "infoTask", onClick = onNewIssue))
                    }
                    add(QuickAction(stringResource(R.string.info_search), Icons.Outlined.Search, "infoSearch", onClick = onSearch))
                }, Modifier.padding(top = 16.dp))
                if (com.tiecoms.app.core.MemberTags.canEdit(meta, me, me)) Names.person(data, me)?.let { mine ->
                    RoleLine(stringResource(R.string.mtag_mine), com.tiecoms.app.core.MemberTags.of(meta, me), stringResource(R.string.mtag_empty), "myRole", Modifier.padding(top = 10.dp), onEdit = { actions.role(mine) })
                }
                if (meta.anonAllowed) Column(Modifier.fillMaxWidth().padding(top = 14.dp).semantics(mergeDescendants = true) {}.testTag("details-anon")) {
                    Text(stringResource(R.string.cm_can_anon), style = MaterialTheme.typography.bodyMedium)
                    Text(stringResource(R.string.cm_anon_phone), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
        // CH028: participantes arriba (antes iban al fondo, tras agenda y asuntos): tocar el título del chat los muestra a la vista.
        item(key = "peopleHead") {
            Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                SectionHeader("${stringResource(R.string.participants)} · ${people.size}", Modifier.weight(1f).semantics { heading() })
                // SPEC-invitar: «Agregar» reúne sumar a quien ya está e invitar por correo o enlace. Quien no puede sumar, invita.
                if (!meta.isSide && meta.kind != "direct" && meta.canPost) TextButton(onClick = onAddMembers, modifier = Modifier.testTag("addPeople")) { AddPeopleLabel(stringResource(R.string.info_add_people)) }
                else if (ws != null && !meta.isSide && !meta.isChat && !guest) TextButton(onClick = { inviting = true }, modifier = Modifier.testTag("inviteGroup")) { Text("✉ " + stringResource(R.string.menu_invite_group)) }
            }
        }
        if (people.size >= GroupInfo.SEARCH_FROM) item(key = "peopleSearch") {
            androidx.compose.material3.OutlinedTextField(query, { query = it.take(80) }, singleLine = true, placeholder = { Text(stringResource(R.string.info_find_people)) },
                leadingIcon = { androidx.compose.material3.Icon(Icons.Outlined.Search, null) }, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp).testTag("peopleSearch"))
        }
        shown.forEach { side ->
            if (sides.size > 1) item(key = "org|" + side.org?.id) { CompanyHead(side.org, sides.first { it.org?.id == side.org?.id }.people.size, id) }
            items(side.people, key = { it.id }) { row(it) }
        }
        if (!searching && people.size > PEOPLE_SHOWN + 1) item(key = "peopleMore") {
            MoreButton(if (allPeople) stringResource(R.string.info_less) else stringResource(R.string.info_see_all, people.size), "morePeople", Modifier.padding(horizontal = 8.dp)) { allPeople = !allPeople }
        }
        if (searching && found.isEmpty()) item(key = "peopleNone") { Text(stringResource(R.string.info_nobody, query.trim()), Modifier.padding(16.dp), color = MaterialTheme.colorScheme.onSurfaceVariant) }
        if (canWork) {
            item(key = "eventsHead") {
                InfoListHead("${stringResource(R.string.cal_upcoming)} · ${upcoming.size}", stringResource(R.string.cal_new), "detailsNewEvent", onNewEvent)
                if (upcoming.isEmpty()) Nothing(ask, stringResource(R.string.cal_no_upcoming), onRetry, Modifier.padding(horizontal = 16.dp))
            }
            items(if (allEvents) upcoming else upcoming.take(ROWS_SHOWN), key = { "e" + it.id }) { Box(Modifier.padding(horizontal = 16.dp)) { EventRow(it, data, showConv = false, onOpen = onOpenEvent) } }
            if (upcoming.size > ROWS_SHOWN) item(key = "eventsMore") {
                MoreButton(if (allEvents) stringResource(R.string.info_less) else stringResource(R.string.info_all_meetings, upcoming.size), "moreEvents", Modifier.padding(horizontal = 8.dp)) { allEvents = !allEvents }
            }
            item(key = "issuesHead") {
                InfoListHead("${stringResource(R.string.nav_issues)} · ${issues.size}", if (guest) null else stringResource(R.string.issue_new), "detailsNewIssue", onNewIssue)
                if (issues.isEmpty()) Nothing(ask, stringResource(R.string.info_no_tasks), onRetry, Modifier.padding(horizontal = 16.dp))
            }
            items(if (allIssues) issues else issues.take(ROWS_SHOWN), key = { "i" + it.id }) { Box(Modifier.padding(horizontal = 16.dp)) { IssueRow(it, data, showWhere = false, onOpen = onOpenIssue) } }
            if (issues.size > ROWS_SHOWN) item(key = "issuesMore") {
                MoreButton(if (allIssues) stringResource(R.string.info_less) else stringResource(R.string.info_all_tasks, issues.size), "moreIssues", Modifier.padding(horizontal = 8.dp)) { allIssues = !allIssues }
            }
        }
        // SPEC-silencio §2: interruptor «Silenciar» con el tiempo restante.
        item(key = "mute") { Spacer(Modifier.height(12.dp)); HorizontalDivider(); MuteSwitchRow(meta); HorizontalDivider(); ChatSoundRow(meta); HorizontalDivider() }
        item(key = "about") {
            Column(Modifier.padding(16.dp)) {
                ScopeText(meta, data)
                if (ws != null && ws.community == null && !meta.isSide && !meta.isChat) Text(stringResource(R.string.ov_note), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.padding(top = 12.dp).testTag("oversightNote"))
                // Como en el menú ⋯ del chat: de cualquier grupo se puede salir.
                if (meta.kind != "direct") TextButton(onClick = onLeave, modifier = Modifier.padding(top = 8.dp).testTag("leaveChat")) { Text(stringResource(R.string.menu_leave), color = MaterialTheme.colorScheme.error) }
            }
        }
    }
    adminAction?.let { (action, person) ->
        AdminActionDialog(action, person.name, onDismiss = { adminAction = null }, onConfirm = {
            adminAction = null
            scope.launch {
                if (client.sessionGeneration != adminSession || action !in GroupAdmins.actionsFor(client.meta(id) ?: return@launch, person, client.myId ?: return@launch)) return@launch
                runCatching {
                    when (action) {
                        GroupAdmins.Action.MAKE_ADMIN -> client.setMemberAdmin(id, person.id, true, adminSession)
                        GroupAdmins.Action.REMOVE_ADMIN, GroupAdmins.Action.LEAVE_ADMIN -> client.setMemberAdmin(id, person.id, false, adminSession)
                        GroupAdmins.Action.REMOVE_FROM_GROUP -> client.removeMember(id, person.id, adminSession)
                    }
                }.onFailure { e ->
                    if (client.sessionGeneration == adminSession && e !is kotlinx.coroutines.CancellationException) container.toast(apiErrorMessage(ctx, e))
                }
            }
        })
    }
    reportUser?.let { ReportDialog(it, onClose = { reportUser = null }) }
    blockUser?.let { BlockUserDialog(it.id, it.name, it.id in state.blockedUserIds, onClose = { blockUser = null }) }
}

@Composable
private fun AddPeopleLabel(text: String) {
    androidx.compose.material3.Icon(Icons.Outlined.PersonAdd, null, Modifier.size(18.dp))
    Spacer(Modifier.width(6.dp))
    Text(text, fontWeight = FontWeight.SemiBold)
}

@Composable
private fun InfoListHead(title: String, add: String?, tag: String, onAdd: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        SectionHeader(title, Modifier.weight(1f).semantics { heading() })
        if (add != null) TextButton(onClick = onAdd, modifier = Modifier.testTag(tag)) { Text(add) }
    }
}

/** Quién puede leer este chat. */
@Composable
private fun ScopeText(meta: com.tiecoms.app.core.ConversationDTO, data: com.tiecoms.app.core.BootstrapDTO, modifier: Modifier = Modifier) {
    Column(modifier) {
        SectionHeader(stringResource(R.string.scope))
        Text(
            when (meta.kind) {
                "internal" -> stringResource(R.string.scope_internal, Names.org(data, meta.internalOrgId)?.name ?: "")
                "direct" -> stringResource(R.string.scope_direct)
                "multi" -> stringResource(R.string.chat_scope_multi)
                else -> stringResource(R.string.scope_group)
            },
            style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp),
        )
    }
}

/** Confirmación de las acciones de admin del grupo (docs/ADMINS-INTEGRACIONES.md §1). */
@Composable
private fun AdminActionDialog(action: GroupAdmins.Action, name: String, onDismiss: () -> Unit, onConfirm: () -> Unit) {
    val (text, button) = when (action) {
        GroupAdmins.Action.MAKE_ADMIN -> stringResource(R.string.admin_make_confirm, name) to stringResource(R.string.admin_make)
        GroupAdmins.Action.REMOVE_ADMIN -> stringResource(R.string.admin_remove_confirm, name) to stringResource(R.string.admin_remove)
        GroupAdmins.Action.REMOVE_FROM_GROUP -> stringResource(R.string.admin_kick_confirm, name) to stringResource(R.string.admin_kick)
        GroupAdmins.Action.LEAVE_ADMIN -> stringResource(R.string.admin_leave_confirm) to stringResource(R.string.admin_leave)
    }
    val destructive = action != GroupAdmins.Action.MAKE_ADMIN
    AlertDialog(
        onDismissRequest = onDismiss, text = { Text(text) },
        confirmButton = { TextButton(onClick = onConfirm, modifier = Modifier.testTag("confirmAdminAction")) {
            Text(button, color = if (destructive) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary)
        } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    )
}

/** Mensaje del API tal cual (p. ej. «Un bot no puede ser admin»); si no trae uno legible, el texto genérico. */
private fun apiErrorMessage(ctx: android.content.Context, e: Throwable): String =
    (e as? com.tiecoms.app.core.ApiException)?.message?.takeIf { it.isNotBlank() && !it.startsWith("HTTP ") } ?: errorText(ctx, e)

@Composable
private fun AdminActionLabel(a: GroupAdmins.Action): String = stringResource(when (a) {
    GroupAdmins.Action.MAKE_ADMIN -> R.string.admin_make
    GroupAdmins.Action.REMOVE_ADMIN -> R.string.admin_remove
    GroupAdmins.Action.REMOVE_FROM_GROUP -> R.string.admin_kick
    GroupAdmins.Action.LEAVE_ADMIN -> R.string.admin_leave
})

/**
 * CH125 · Una persona del grupo: su rol aquí si lo tiene, su cargo y su empresa ([under]: la empresa ya está escrita encima).
 * Tocarla abre su ficha; ⋮ o mantener presionado, lo que puedo hacer con ella (escribirle, llamarla, reunirnos, ver su empresa…).
 */
@Composable
private fun PersonRow(
    p: com.tiecoms.app.core.PersonDTO, data: com.tiecoms.app.core.BootstrapDTO, meta: com.tiecoms.app.core.ConversationDTO, under: Boolean, blocked: Boolean, actions: PersonActions, canTask: Boolean,
    onOpen: () -> Unit, onCompany: ((String) -> Unit)?, onReport: () -> Unit, onBlock: () -> Unit, onAdmin: (GroupAdmins.Action) -> Unit,
) {
    val org = Names.org(data, p.orgId)
    val from = fromText(p, data)
    val haptic = androidx.compose.ui.platform.LocalHapticFeedback.current
    val isMe = p.id == data.me.id
    val bot = GroupAdmins.isBot(p)
    val role = com.tiecoms.app.core.MemberTags.of(meta, p.id)
    val canRole = !bot && com.tiecoms.app.core.MemberTags.canEdit(meta, p.id, data.me.id)
    val admin = GroupAdmins.actionsFor(meta, p, data.me.id)
    val reach = !isMe && !bot && !blocked
    val hasMenu = reach || canRole || admin.isNotEmpty() || !isMe || (org != null && onCompany != null)
    var menu by remember { mutableStateOf(false) }
    Box {
        Row(
            Modifier.fillMaxWidth().combinedClickable(onClick = onOpen, onClickLabel = stringResource(R.string.person_view),
                onLongClick = if (hasMenu) ({ haptic.performHapticFeedback(androidx.compose.ui.hapticfeedback.HapticFeedbackType.LongPress); menu = true }) else null,
                onLongClickLabel = if (hasMenu) stringResource(R.string.menu_more) else null)
                .heightIn(min = 64.dp).padding(start = 16.dp, end = 4.dp, top = 6.dp, bottom = 6.dp).semantics(mergeDescendants = true) {}.testTag("person-${p.id}"),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            PersonAvatar(p, data, size = 44.dp, orgBadge = true)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    val name = p.name + if (isMe) " " + stringResource(R.string.you) else ""
                    Text(name, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false).then(if (under && org != null) Modifier.semantics { contentDescription = "$name, $from" } else Modifier))
                    if (GroupAdmins.isAdmin(meta, p.id)) RoleTag(stringResource(R.string.admin_tag), Modifier.testTag("adminTag-${p.id}"))
                    if (bot) RoleTag(stringResource(R.string.bot_tag), Modifier.testTag("botTag-${p.id}"))
                }
                if (role != null) RolePill(role, Modifier.padding(top = 2.dp).testTag("role-${p.id}"))
                val line = listOfNotNull(p.title?.takeIf { it.isNotBlank() }, p.area?.takeIf { it.isNotBlank() && role == null }, from.takeIf { !under || (org == null && it != stringResource(R.string.common_no_company)) }).joinToString(" · ")
                if (line.isNotEmpty()) Text(line,
                    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 2.dp),
                )
                if (p.guest) Text(
                    if (p.guestUntil != null) stringResource(R.string.guest_until, dateText(p.guestUntil)) else stringResource(R.string.guest),
                    style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary, modifier = Modifier.testTag("guest-${p.id}"),
                )
            }
            if (hasMenu) Box {
                androidx.compose.material3.IconButton(onClick = { menu = true }, modifier = Modifier.testTag("personMore-${p.id}")) {
                    androidx.compose.material3.Icon(Icons.Filled.MoreVert, stringResource(R.string.menu_more), tint = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }, modifier = Modifier.testTag("personMenu-${p.id}")) {
                    @Composable
                    fun item(text: String, icon: androidx.compose.ui.graphics.vector.ImageVector?, tag: String, danger: Boolean = false, onClick: () -> Unit) {
                        val tint = if (danger) MaterialTheme.colorScheme.error else Color.Unspecified
                        DropdownMenuItem(text = { Text(text, color = tint) }, leadingIcon = icon?.let { i -> { androidx.compose.material3.Icon(i, null, tint = if (danger) tint else MaterialTheme.colorScheme.onSurfaceVariant) } },
                            onClick = { menu = false; onClick() }, modifier = Modifier.testTag(tag))
                    }
                    if (reach) {
                        item(stringResource(R.string.person_message), Icons.AutoMirrored.Outlined.Chat, "personMessage-${p.id}") { actions.message(p) }
                        if (data.callsEnabled) item(stringResource(R.string.person_call), Icons.Outlined.Call, "personCall-${p.id}") { actions.call(p, false) }
                        item(stringResource(R.string.info_meet_with, p.name.substringBefore(' ')), Icons.Outlined.Event, "personMeeting-${p.id}") { actions.meeting(p) }
                        if (canTask) item(stringResource(R.string.info_give_task), Icons.Outlined.TaskAlt, "personTask-${p.id}") { actions.task(p) }
                    }
                    if (org != null && onCompany != null) item(com.tiecoms.app.core.Company(org).viewLabel, Icons.Outlined.Business, "personCompany-${p.id}") { onCompany(org.id) }
                    if (canRole) item(stringResource(if (role != null) R.string.mtag_change else if (isMe) R.string.mtag_add_mine else R.string.mtag_add), Icons.Outlined.Sell, "personRole-${p.id}") { actions.role(p) }
                    if (admin.isNotEmpty() && (reach || canRole)) HorizontalDivider()
                    admin.forEach { a -> item(AdminActionLabel(a), null, "adminAction-${a.name}", danger = a != GroupAdmins.Action.MAKE_ADMIN) { onAdmin(a) } }
                    if (!isMe) {
                        HorizontalDivider()
                        item(stringResource(R.string.safety_report_user), null, "report-user-${p.id}", onClick = onReport)
                        item(stringResource(if (blocked) R.string.safety_unblock_action else R.string.safety_block_action), null, "block-user-${p.id}", danger = !blocked, onClick = onBlock)
                    }
                }
            }
        }
    }
}

@Composable
private fun RoleTag(text: String, modifier: Modifier = Modifier) {
    Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = RoundedCornerShape(6.dp), modifier = modifier.padding(start = 6.dp)) {
        Text(text, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSecondaryContainer, modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp))
    }
}

// ---------- Ajustes ----------
@Composable
fun SettingsScreen(onNavigate: (String) -> Unit) {
    val client = LocalClient.current
    val container = LocalContainer.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val state by client.state.collectAsStateWithLifecycle()
    val data = state.data
    var sounds by remember { mutableStateOf(container.settings.soundsEnabled) }
    var notifOn by remember { mutableStateOf(container.notifier.enabled()) }
    var confirmLogout by rememberSaveable { mutableStateOf(false) }

    // Al volver de los ajustes del sistema se refleja el estado real del permiso.
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner) {
        val obs = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_RESUME) notifOn = container.notifier.enabled() }
        owner.lifecycle.addObserver(obs)
        onDispose { owner.lifecycle.removeObserver(obs) }
    }

    var joinCode by rememberSaveable { mutableStateOf(false) }
    if (joinCode) JoinCodeDialog(onClose = { joinCode = false }, onGo = { code -> joinCode = false; onNavigate("invite/$code") })
    // «Tú» (docs/GRUPOS.md): perfil, ajustes, «Unirme con código» y «Supervisión» si administro una empresa.
    TabScaffold(title = stringResource(R.string.nav_you)) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(bottom = AssistantListInset + 16.dp).testTag("settingsScreen")) {
            val me = data?.me
            val org = Names.org(data, me?.primaryOrgId)
            SettingsSection(stringResource(R.string.account)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Avatar(me?.name ?: "?", parseColor(org?.colorBg, Brand.Black), parseColor(org?.colorFg, Color.White), size = 56.dp, photo = me?.avatarUrl)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(me?.name ?: "", style = MaterialTheme.typography.titleMedium)
                        val line = listOfNotNull(me?.title, me?.area, org?.name ?: if (me != null) stringResource(R.string.co_my_own_name) else null).filter { it.isNotBlank() }.joinToString(" · ")
                        if (line.isNotEmpty()) Text(line, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                        me?.email?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                    }
                }
            }
            HorizontalDivider()
            NavRow("👤 " + stringResource(R.string.profile_edit), null, tag = "rowProfile") { onNavigate("profile") }
            HorizontalDivider()
            // Correo, WhatsApp, Archivos y Trazo juntos y arriba de No molestar, sonidos y notificaciones
            // (30-sep-2026); también se abren desde los atajos de la pestaña «Todo».
            // Correo en el chat (docs/CORREO.md): solo con el correo prendido en el servidor.
            if (data?.mailEnabled == true) {
                NavRow("✉ " + stringResource(R.string.web_mail_title) + " · " + stringResource(R.string.web_mail_settingsRow), stringResource(R.string.web_mail_settingsHint), tag = "rowMail") { onNavigate("mailbox?conv=") }
                HorizontalDivider()
            }
            NavRow("🟢 " + stringResource(R.string.nav_whatsapp), stringResource(R.string.settings_whatsapp_hint), tag = "rowWhatsApp") { onNavigate("whatsapp") }
            HorizontalDivider()
            NavRow("📁 " + stringResource(R.string.nav_files), null, tag = "rowFiles") { onNavigate("files") }
            HorizontalDivider()
            NavRow("⑂ " + stringResource(R.string.nav_trazo), null, tag = "rowTrazo") { onNavigate("trazo") }
            HorizontalDivider()
            // SPEC-silencio §3: «No molestar» (1 hora · 8 horas · Hasta mañana · Hasta que lo reactive).
            AvailabilityRow()
            DndRow()
            HorizontalDivider()
            // 1.6.6: «Reuniones» (Meet, Teams, Zoom): Conectar, Reconectar y Desconectar.
            MeetingsSettingsSection()
            HorizontalDivider()
            NavRow("🔑 " + stringResource(R.string.join_title), stringResource(R.string.join_ph), tag = "rowJoinCode") { joinCode = true }
            data?.organizations.orEmpty().filter { (it.myRole == "owner" || it.myRole == "admin") && it.personId == null }.forEach { o ->
                HorizontalDivider()
                NavRow("👁 " + stringResource(R.string.ov_title, o.name), null, tag = "rowOversight-${o.id}") { onNavigate("oversight/${o.id}") }
            }
            HorizontalDivider()
            NavRow(stringResource(R.string.signed_row), stringResource(R.string.signed_row_hint), tag = "rowSigned") { onNavigate("signed") }
            HorizontalDivider()
            NavRow(stringResource(R.string.safety_blocked_users), null, tag = "rowBlockedUsers") { onNavigate("blocked-users") }
            HorizontalDivider()
            if (org != null) {
                NavRow(stringResource(R.string.settings_team), listOfNotNull(org.name,
                    if (org.verification != "none") "✓ " + stringResource(R.string.org_verified, org.verifiedDomain ?: "") else null).joinToString(" · "),
                    tag = "rowCompany") { onNavigate("domains/${org.id}") }
                HorizontalDivider()
            }
            NavRow("⏰ " + stringResource(R.string.rem_title), null, tag = "rowReminders") { onNavigate("reminders") }
            HorizontalDivider()
            NavRow("🕒 " + stringResource(R.string.nav_scheduled) + if (state.scheduled.isNotEmpty()) " · ${state.scheduled.size}" else "", null, tag = "rowScheduled") { onNavigate("scheduled") }
            HorizontalDivider()
            TextSizeRow()
            HorizontalDivider()
            Row(
                Modifier.fillMaxWidth().clickable(role = Role.Switch) { sounds = !sounds; container.settings.soundsEnabled = sounds }
                    .padding(16.dp).semantics(mergeDescendants = true) {}.testTag("soundsRow"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.sounds), style = MaterialTheme.typography.titleMedium)
                    Text(stringResource(R.string.sounds_desc), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Spacer(Modifier.width(12.dp))
                Switch(checked = sounds, onCheckedChange = null)
            }
            HorizontalDivider()
            // Sonido predeterminado de los chats y tono de llamada (docs/SONIDOS.md), guardados en el servidor.
            SoundSettingsRows()
            HorizontalDivider()
            Column(
                Modifier.fillMaxWidth().clickable {
                    val i = if (Build.VERSION.SDK_INT >= 26) Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, ctx.packageName)
                    else Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                    runCatching { ctx.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                }.padding(16.dp).semantics(mergeDescendants = true) {},
            ) {
                Text(stringResource(R.string.notifications), style = MaterialTheme.typography.titleMedium)
                Text(
                    stringResource(if (notifOn) R.string.notif_on else R.string.notif_off), style = MaterialTheme.typography.bodySmall,
                    color = if (notifOn) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.primary,
                )
            }
            HorizontalDivider()
            SettingsSection(stringResource(R.string.language_title)) { LanguagePicker() }
            if (BuildConfig.DEBUG) {
                HorizontalDivider()
                SettingsSection(stringResource(R.string.server)) {
                    Text(client.baseUrl, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
            HorizontalDivider()
            Spacer(Modifier.height(16.dp))
            LegalLinks()
            OutlinedButton(onClick = { confirmLogout = true }, modifier = Modifier.padding(horizontal = 16.dp).fillMaxWidth().heightIn(min = 48.dp).testTag("logout")) {
                Text(stringResource(R.string.logout), color = MaterialTheme.colorScheme.error)
            }
            Spacer(Modifier.height(8.dp))
            TextButton(onClick = { onNavigate("delete-account") }, modifier = Modifier.padding(horizontal = 16.dp).fillMaxWidth().heightIn(min = 48.dp).testTag("rowDelete")) {
                Text(stringResource(R.string.del_title), color = MaterialTheme.colorScheme.error)
            }
            Spacer(Modifier.height(24.dp))
            Text(
                stringResource(R.string.version, BuildConfig.VERSION_NAME) + " (${BuildConfig.VERSION_CODE})",
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.outline,
                modifier = Modifier.fillMaxWidth(), textAlign = TextAlign.Center,
            )
        }
    }
    if (confirmLogout) {
        AlertDialog(
            onDismissRequest = { confirmLogout = false },
            text = { Text(stringResource(R.string.logout_confirm)) },
            confirmButton = { TextButton(onClick = { confirmLogout = false; scope.launch { client.logout() } }, modifier = Modifier.testTag("confirmLogout")) { Text(stringResource(R.string.logout)) } },
            dismissButton = { TextButton(onClick = { confirmLogout = false }) { Text(stringResource(R.string.cancel)) } },
        )
    }
}

@Composable
private fun NavRow(title: String, subtitle: String?, tag: String, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).heightIn(min = 56.dp).padding(16.dp).semantics(mergeDescendants = true) {}.testTag(tag), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium)
            subtitle?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        Text("›", style = MaterialTheme.typography.titleLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
fun TabScaffold(title: String, content: @Composable ColumnScope.() -> Unit) {
    androidx.compose.material3.Scaffold(
        topBar = {
            androidx.compose.material3.TopAppBar(
                title = { Text(title, fontWeight = FontWeight.SemiBold, modifier = Modifier.semantics { heading() }) },
                colors = androidx.compose.material3.TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
        contentWindowInsets = androidx.compose.foundation.layout.WindowInsets(0, 0, 0, 0),
    ) { pad -> Column(Modifier.padding(pad).fillMaxSize(), content = content) }
}

/**
 * «Tamaño del texto» (1.6.4 / 22): slider de 5 pasos que se aplica en vivo a toda la app (el tema multiplica la
 * escala de fuente del sistema) y una fila de Grupos de muestra como vista previa.
 */
@Composable
private fun TextSizeRow() {
    val container = LocalContainer.current
    val labels = listOf(R.string.text_size_small, R.string.text_size_default, R.string.text_size_large, R.string.text_size_larger, R.string.text_size_largest).map { stringResource(it) }
    val idx = com.tiecoms.app.core.TextSize.index(container.settings.textScale)
    Column(Modifier.fillMaxWidth().padding(16.dp).testTag("textSizeRow")) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(R.string.text_size), style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            Text(labels[idx], style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary, modifier = Modifier.testTag("textSizeValue"))
        }
        Text(stringResource(R.string.text_size_hint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        val steps = com.tiecoms.app.core.TextSize.STEPS
        androidx.compose.material3.Slider(
            value = idx.toFloat(), onValueChange = { v -> container.settings.textScale = steps[v.roundToInt().coerceIn(0, steps.lastIndex)] },
            valueRange = 0f..steps.lastIndex.toFloat(), steps = steps.size - 2,
            modifier = Modifier.fillMaxWidth().semantics { stateDescription = labels[idx]; contentDescription = labels[0] + " … " + labels.last() }.testTag("textSizeSlider"),
        )
        Row { Text("A", style = MaterialTheme.typography.bodySmall); Spacer(Modifier.weight(1f)); Text("A", style = MaterialTheme.typography.titleLarge) }
        // Vista previa: una fila como las de Grupos.
        Surface(color = MaterialTheme.colorScheme.surfaceContainerLow, shape = RoundedCornerShape(12.dp), modifier = Modifier.fillMaxWidth().padding(top = 8.dp).testTag("textSizePreview")) {
            Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                GlyphBox("#", 32.dp)
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) {
                    Text(stringResource(R.string.text_size_preview_title), style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(stringResource(R.string.text_size_preview_body), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

@Composable
private fun SettingsSection(title: String, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        SectionHeader(title, Modifier.padding(bottom = 6.dp).semantics { heading() })
        content()
    }
}

// ---------- Invitación a un espacio ----------
@Composable
fun InviteScreen(token: String, signedIn: Boolean, onBack: () -> Unit, onLogin: () -> Unit, onSignup: (orgToken: String?) -> Unit, onJoined: (workspaceId: String, conversationId: String?) -> Unit) {
    val client = LocalClient.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var preview by remember { mutableStateOf<InvitationPreviewDTO?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var reload by remember { mutableStateOf(0) }

    LaunchedEffect(token, reload) {
        error = null
        try {
            val got = client.previewInvitation(token)
            // Ya usada y con sesión: quien confirmó su cuenta quedó adentro y vuelve por el mismo enlace. Si el servidor la acepta, cae en su grupo.
            if (!got.valid && signedIn) {
                val r = try { client.acceptInvitation(token) } catch (e: ApiException) { null }
                if (r != null) { onJoined(r.workspaceId, r.conversationIds.firstOrNull()); return@LaunchedEffect }
            }
            preview = got
        } catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException) throw e; error = errorText(ctx, e) }
    }

    SimpleScaffold(title = stringResource(R.string.invite_title), onBack = onBack) {
        Column(
            Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Logo(Modifier.widthIn(max = 180.dp).fillMaxWidth(0.45f))
            Spacer(Modifier.height(24.dp))
            val p = preview
            when {
                p == null && error == null -> CircularProgressIndicator()
                p == null -> {
                    ErrorText(error)
                    Button(onClick = { reload++ }) { Text(stringResource(R.string.retry)) }
                }
                !p.valid -> Text(stringResource(if (p.groupNames.isNotEmpty() || p.multiUse) R.string.invite_expired else R.string.invite_invalid), textAlign = TextAlign.Center, modifier = Modifier.testTag("inviteInvalid"))
                else -> {
                    Text(p.groupNames.firstOrNull()?.takeIf { p.groupNames.size == 1 } ?: p.workspaceName, style = MaterialTheme.typography.headlineSmall, textAlign = TextAlign.Center,
                        modifier = Modifier.semantics { heading() }.testTag("inviteHeading"))
                    val community = p.community
                    Spacer(Modifier.height(8.dp))
                    if (community != null) {
                        // Una comunidad no es un grupo entre dos empresas: se dice qué es y quién va a ver mis datos (mismos textos de la web).
                        if (community.description.isNotBlank()) Text(community.description, textAlign = TextAlign.Center, modifier = Modifier.padding(bottom = 6.dp).testTag("inviteCommunity"))
                        if (community.memberCount > 0) Text(androidx.compose.ui.res.pluralStringResource(R.plurals.co_invite_people, community.memberCount, community.memberCount),
                            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(bottom = 6.dp))
                        Text(stringResource(R.string.co_invited_by, p.invitedByName, if (p.invitedByOrg.isNotBlank()) " · ${p.invitedByOrg}" else ""),
                            textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    } else
                    // «{invitedByName} de {invitedByOrg} te invita a {groupNames} en {workspaceName}» (docs/GRUPOS.md).
                    if (p.groupNames.isNotEmpty()) Text(
                        (if (p.invitedByOrg.isNotBlank()) stringResource(R.string.invite_groups_org, p.invitedByName, p.invitedByOrg, p.groupNames.joinToString(", "), p.workspaceName)
                        else stringResource(R.string.invite_groups, p.invitedByName, p.groupNames.joinToString(", "), p.workspaceName)) +
                            (if (p.role == "guest") " " + stringResource(R.string.invite_as_guest) else "") + ".",
                        textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.testTag("inviteGroups"),
                    ) else Text(
                        stringResource(R.string.invite_by, p.invitedByName, if (p.invitedByOrg.isNotBlank()) " (${p.invitedByOrg})" else "", roleText(ctx, p.role)),
                        textAlign = TextAlign.Center, color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    // Lo mismo por enlace y por código: si nadie comprobó el nombre de la empresa que invita, se dice.
                    if (p.invitedByOrg.isNotBlank() && p.invitedByDomain != "") Text(
                        p.invitedByDomain?.let { stringResource(R.string.co_org_proven, p.invitedByOrg, it) } ?: stringResource(R.string.co_org_unproven, p.invitedByOrg),
                        textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 8.dp).testTag("inviteProof"),
                    )
                    p.email?.let { Text(stringResource(R.string.invite_for, it), textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 8.dp)) }
                    Spacer(Modifier.height(24.dp))
                    if (signedIn) {
                        val me = client.state.value.data?.me?.name
                        if (community != null && me != null) Text(stringResource(R.string.co_join_as, me), textAlign = TextAlign.Center, style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(bottom = 12.dp).testTag("inviteJoinAs"))
                        ErrorText(error)
                        Button(
                            enabled = !busy,
                            onClick = {
                                busy = true; error = null
                                scope.launch {
                                    try {
                                        val r = client.acceptInvitation(token)
                                        onJoined(r.workspaceId, r.conversationIds.firstOrNull())
                                    } catch (e: Exception) { error = errorText(ctx, e) } finally { busy = false }
                                }
                            },
                            modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp).testTag("join"),
                        ) { Text(stringResource(if (busy) R.string.invite_joining else R.string.invite_join), fontWeight = FontWeight.SemiBold) }
                    } else {
                        Surface(color = MaterialTheme.colorScheme.surfaceVariant, shape = MaterialTheme.shapes.medium) {
                            Text(stringResource(R.string.invite_login_first), Modifier.padding(12.dp), textAlign = TextAlign.Center)
                        }
                        Spacer(Modifier.height(16.dp))
                        Button(onClick = onLogin, modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp)) { Text(stringResource(R.string.login)) }
                        Spacer(Modifier.height(8.dp))
                        // Invitación a una empresa (De {mi empresa}): el registro entra directo a esa empresa y a sus grupos.
                        OutlinedButton(onClick = { onSignup(token.takeIf { p.kind == "org" }) }, modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp)) { Text(stringResource(R.string.create_account)) }
                    }
                }
            }
        }
    }
}

/**
 * «Idioma / Language»: Automático (el del sistema), Español, English. Aplica a toda la app, se recuerda entre
 * reinicios y vuelve a registrar el token push con el nuevo `lang` para que los avisos lleguen en ese idioma.
 */
@Composable
private fun LanguagePicker() {
    val ctx = LocalContext.current
    val container = LocalContainer.current
    var choice by remember { mutableStateOf(com.tiecoms.app.platform.AppLocale.current(ctx)) }
    val options = listOf(
        com.tiecoms.app.core.AppLanguage.SYSTEM to stringResource(R.string.language_auto),
        com.tiecoms.app.core.AppLanguage.ES to "Español",
        com.tiecoms.app.core.AppLanguage.EN to "English",
    )
    androidx.compose.foundation.layout.Column(Modifier.selectableGroup().testTag("languagePicker")) {
        options.forEach { (lang, label) ->
            androidx.compose.foundation.layout.Row(
                Modifier.fillMaxWidth().heightIn(min = 48.dp)
                    .selectable(choice == lang, role = androidx.compose.ui.semantics.Role.RadioButton) {
                        if (choice == lang) return@selectable
                        choice = lang
                        com.tiecoms.app.platform.AppLocale.set(ctx.applicationContext, lang)
                        container.retryPushRegistration()
                        // Android 8–12: la actividad se recrea con el idioma nuevo (en 13+ lo hace el sistema).
                        if (android.os.Build.VERSION.SDK_INT < 33) (ctx as? android.app.Activity)?.recreate()
                    }.testTag("lang-" + lang.name),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                androidx.compose.material3.RadioButton(choice == lang, onClick = null)
                androidx.compose.foundation.layout.Spacer(Modifier.width(12.dp))
                androidx.compose.foundation.layout.Column {
                    Text(label, style = MaterialTheme.typography.bodyLarge)
                    if (lang == com.tiecoms.app.core.AppLanguage.SYSTEM) Text(stringResource(R.string.language_desc), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}
