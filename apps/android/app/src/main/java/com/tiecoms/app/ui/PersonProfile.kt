package com.tiecoms.app.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.outlined.Call
import androidx.compose.material.icons.outlined.Event
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.TaskAlt
import androidx.compose.material.icons.outlined.Videocam
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.tiecoms.app.R
import com.tiecoms.app.core.AgendaRules
import com.tiecoms.app.core.BootstrapDTO
import com.tiecoms.app.core.CalendarEventDTO
import com.tiecoms.app.core.GroupAdmins
import com.tiecoms.app.core.IssueDTO
import com.tiecoms.app.core.MemberTags
import com.tiecoms.app.core.Names
import com.tiecoms.app.core.PersonDTO
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Hora local de la persona (people[].sleep.tz); null si no la comparte o la zona no es válida. */
internal fun personLocalTime(tz: String?, locale: java.util.Locale = java.util.Locale.getDefault()): String? = tz?.takeIf { it.isNotBlank() }?.let { z ->
    runCatching {
        java.time.ZonedDateTime.now(java.time.ZoneId.of(z))
            .format(java.time.format.DateTimeFormatter.ofLocalizedTime(java.time.format.FormatStyle.SHORT).withLocale(locale))
    }.getOrNull()
}

// ---------- Lo que puedo hacer con una persona ----------
/**
 * CH125 · Las mismas acciones desde su fila, su ficha o su directo: escribirle, llamarla, agendar con ella, darle una
 * tarea y ponerle su rol. [role] es null si no puedo cambiarlo.
 */
class PersonActions internal constructor(
    val busy: Boolean,
    val message: (PersonDTO) -> Unit,
    val call: (PersonDTO, video: Boolean) -> Unit,
    val meeting: (PersonDTO) -> Unit,
    val task: (PersonDTO) -> Unit,
    val role: (PersonDTO) -> Unit,
)

/**
 * Pinta [content] con las acciones listas y, encima, los formularios que abren (reunión, tarea, rol): al cerrarlos se
 * vuelve a donde se estaba. [conversationId]: el grupo desde el que se mira a la persona. [leaving] corre justo antes de
 * abrir otro chat.
 */
@Composable
fun PersonActionsHost(conversationId: String?, onOpenConversation: (String) -> Unit, leaving: () -> Unit = {}, content: @Composable (PersonActions) -> Unit) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val container = LocalContainer.current
    val launcher = rememberCallLauncher()
    val data = client.state.collectAsStateWithLifecycle().value.data ?: return
    val conv = conversationId?.let { c -> data.conversations.firstOrNull { it.id == c } }
    var busy by remember { mutableStateOf(false) }
    // La reunión con alguien va en su directo; la tarea, en este grupo si puedo crearlas aquí y, si no, en el directo.
    var meetingIn by rememberSaveable { mutableStateOf<String?>(null) }
    var taskIn by rememberSaveable { mutableStateOf<String?>(null) }
    var taskFor by rememberSaveable { mutableStateOf<String?>(null) }
    var roleOf by rememberSaveable { mutableStateOf<String?>(null) }

    fun withDirect(p: PersonDTO, then: suspend (String) -> Unit) {
        if (busy) return
        busy = true
        container.scope.launch {
            try { val cid = openDirect(client, data, p.id); withContext(Dispatchers.Main) { then(cid) } }
            catch (e: CancellationException) { throw e } catch (e: Exception) { container.toast(errorText(ctx, e)) } finally { busy = false }
        }
    }
    val canTaskHere = conv != null && conv.kind != "direct" && conv.canPost && data.workspaces.firstOrNull { it.id == conv.workspaceId }?.myRole != "guest"
    val actions = PersonActions(
        busy = busy,
        message = { p -> withDirect(p) { cid -> leaving(); onOpenConversation(cid) } },
        call = { p, video ->
            launcher.launch(video) { cam ->
                val cid = openDirect(client, data, p.id)
                withContext(Dispatchers.Main) { leaving(); onOpenConversation(cid) }
                container.calls.start(cid, if (video && cam) "video" else "audio")
            }
        },
        meeting = { p -> withDirect(p) { cid -> meetingIn = cid } },
        task = { p -> if (canTaskHere && p.id in conv!!.memberIds) { taskFor = p.id; taskIn = conv.id } else withDirect(p) { cid -> taskFor = p.id; taskIn = cid } },
        role = { p -> roleOf = p.id },
    )
    content(actions)
    meetingIn?.let { EventDialog(it, onClose = { meetingIn = null }) }
    taskIn?.let { NewIssueDialog(it, null, "", onClose = { taskIn = null }, onCreated = {}, defaultOwnerId = taskFor) }
    roleOf?.let { uid -> val p = Names.person(data, uid); if (conv != null && p != null) MemberTagSheet(conv, p, data, onClose = { roleOf = null }) else roleOf = null }
}

// ---------- Ficha de persona ----------
/**
 * Ficha de persona (web: PersonProfileDialog): foto grande, nombre, cargo, empresa, etiquetas y hora local; acciones; su
 * rol en el grupo; reuniones, tareas y grupos en común; contacto. Sin acciones para mí ni para los bots.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PersonProfileSheet(
    person: PersonDTO, conversationId: String?, onDismiss: () -> Unit, onOpenConversation: (String) -> Unit,
    onOpenEvent: (String) -> Unit = {}, onOpenIssue: (String) -> Unit = {},
) {
    PersonActionsHost(conversationId, onOpenConversation, leaving = onDismiss) { actions ->
        val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true)
        ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheet, modifier = Modifier.testTag("personProfile")) {
            Column(Modifier.fillMaxWidth().navigationBarsPadding().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(bottom = 20.dp)) {
                PersonBody(person, conversationId, actions, onOpenConversation = { onDismiss(); onOpenConversation(it) },
                    onOpenEvent = { onDismiss(); onOpenEvent(it) }, onOpenIssue = { onDismiss(); onOpenIssue(it) })
            }
        }
    }
}

/** Cuerpo de la ficha: el mismo en la hoja y en la info de un directo ([onSearch]: buscar en ese chat; ahí sobra «Mensaje»). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PersonBody(
    person: PersonDTO, conversationId: String?, actions: PersonActions, onOpenConversation: (String) -> Unit, onOpenEvent: (String) -> Unit, onOpenIssue: (String) -> Unit,
    onSearch: (() -> Unit)? = null,
) {
    val client = LocalClient.current
    val state by client.state.collectAsStateWithLifecycle()
    val data = state.data ?: return
    val p = Names.person(data, person.id) ?: person
    val org = Names.org(data, p.orgId)
    val conv = conversationId?.let { c -> data.conversations.firstOrNull { it.id == c } }
    val isMe = p.id == data.me.id
    val isBot = GroupAdmins.isBot(p)
    val blocked = p.id in state.blockedUserIds
    val firstName = p.name.substringBefore(' ')
    val role = MemberTags.of(conv, p.id)
    val canRole = MemberTags.canEdit(conv, p.id, data.me.id)
    val localTime = remember(p.sleep?.tz) { personLocalTime(p.sleep?.tz) }
    var report by rememberSaveable(p.id) { mutableStateOf(false) }
    var block by rememberSaveable(p.id) { mutableStateOf(false) }
    if (report) ReportDialog(p.id, onClose = { report = false })
    if (block) BlockUserDialog(p.id, p.name, blocked, onClose = { block = false })

    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        PersonAvatar(p, data, size = 104.dp)
        Spacer(Modifier.height(12.dp))
        Text(p.name + if (isMe) " " + stringResource(R.string.you) else "", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold,
            textAlign = TextAlign.Center, modifier = Modifier.semantics { heading() }.testTag("personName"))
        listOfNotNull(p.title?.takeIf { it.isNotBlank() }, p.area?.takeIf { it.isNotBlank() }).joinToString(" · ").takeIf { it.isNotEmpty() }?.let {
            Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
        }
        Spacer(Modifier.height(8.dp))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            if (org != null) Surface(color = MaterialTheme.colorScheme.surfaceVariant, shape = RoundedCornerShape(50), modifier = Modifier.testTag("personOrg")) {
                Row(Modifier.padding(start = 4.dp, end = 10.dp, top = 3.dp, bottom = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                    OrgMark(org, size = 18.dp)
                    Spacer(Modifier.width(6.dp))
                    Text(p.company?.takeIf { it.isNotBlank() } ?: org.name, style = MaterialTheme.typography.labelLarge)
                }
            }
            if (conv != null && GroupAdmins.isAdmin(conv, p.id)) ProfileTag(stringResource(R.string.person_admin), "personAdmin", Modifier.align(Alignment.CenterVertically))
            if (p.guest) ProfileTag(stringResource(R.string.person_guest), "personGuest", Modifier.align(Alignment.CenterVertically))
            if (isBot) ProfileTag(stringResource(R.string.bot_tag), "personBot", Modifier.align(Alignment.CenterVertically))
        }
        localTime?.let {
            Text("🕒 " + stringResource(R.string.person_local, it), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(top = 8.dp).testTag("personLocalTime"))
        }
    }
    val quick = buildList {
        if (!isMe && !isBot && !blocked) {
            if (onSearch == null) add(QuickAction(stringResource(R.string.person_message), Icons.AutoMirrored.Outlined.Chat, "personMessage", !actions.busy) { actions.message(p) })
            if (data.callsEnabled) {
                add(QuickAction(stringResource(R.string.person_call), Icons.Outlined.Call, "personCall", !actions.busy) { actions.call(p, false) })
                add(QuickAction(stringResource(R.string.person_video), Icons.Outlined.Videocam, "personVideo", !actions.busy) { actions.call(p, true) })
            }
            add(QuickAction(stringResource(R.string.info_meeting), Icons.Outlined.Event, "personMeeting", !actions.busy) { actions.meeting(p) })
            add(QuickAction(stringResource(R.string.info_task), Icons.Outlined.TaskAlt, "personTask", !actions.busy) { actions.task(p) })
        }
        if (onSearch != null) add(QuickAction(stringResource(R.string.info_search), Icons.Outlined.Search, "infoSearch", onClick = onSearch))
    }
    QuickActionsRow(quick, Modifier.padding(top = 16.dp))

    // Su rol en el grupo desde el que se abrió la ficha.
    if (conv != null && (role != null || canRole)) {
        InfoHeader(stringResource(R.string.info_in_group, titleOf(LocalContext.current, conv, data)))
        RoleLine(stringResource(if (isMe) R.string.mtag_mine else R.string.mtag_his), role, stringResource(if (isMe) R.string.mtag_empty else R.string.mtag_empty_for), "personRole",
            onEdit = if (canRole) ({ actions.role(p) }) else null)
    }
    if (!isMe && !isBot) InCommon(p, firstName, data, state.events.values, state.issues.values, onOpenEvent, onOpenIssue)
    if (!isMe) CommonGroups(p, data, onOpenConversation)

    val fields = listOf(R.string.person_phone to p.phone, R.string.person_area to p.area, R.string.person_bio to p.bio).filter { !it.second.isNullOrBlank() }
    if (fields.isNotEmpty()) {
        InfoHeader(stringResource(R.string.info_contact))
        fields.forEach { (label, value) ->
            Text(stringResource(label), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(value.orEmpty(), style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(bottom = 10.dp))
        }
    } else if (p.title.isNullOrBlank() && !isBot) {
        Text(stringResource(R.string.person_no_profile), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 16.dp))
    }
    // Seguridad (CH102): owner/admin de la empresa de la persona puede cerrarle la sesión en todos sus dispositivos.
    val signOutOrg = org?.takeIf { !isMe && !isBot && !p.guest && it.myRole in setOf("owner", "admin") }
    if (signOutOrg != null) SignOutSection(signOutOrg.id, p.id)
    if (!isMe) Row(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        TextButton(onClick = { report = true }, modifier = Modifier.testTag("report-user-${p.id}")) { Text(stringResource(R.string.safety_report_user)) }
        TextButton(onClick = { block = true }, modifier = Modifier.testTag("block-user-${p.id}")) {
            Text(stringResource(if (blocked) R.string.safety_unblock_action else R.string.safety_block_action), color = MaterialTheme.colorScheme.error)
        }
    }
}

@Composable
internal fun InfoHeader(text: String) = SectionHeader(text, Modifier.padding(top = 20.dp, bottom = 6.dp).semantics { heading() })

/** Reuniones y tareas que tenemos en común ([AgendaRules.meetingsWith] y [AgendaRules.tasksWith]). Muestra al instante lo que ya se sabe y lo refresca. */
@Composable
private fun InCommon(p: PersonDTO, firstName: String, data: BootstrapDTO, events: Collection<CalendarEventDTO>, issues: Collection<IssueDTO>, onOpenEvent: (String) -> Unit, onOpenIssue: (String) -> Unit) {
    val client = LocalClient.current
    val me = data.me.id
    val now = rememberMinute()
    var askEvents by remember(p.id) { mutableStateOf(Ask.LOADING) }
    var askIssues by remember(p.id) { mutableStateOf(Ask.LOADING) }
    var tries by remember(p.id) { mutableStateOf(0) }
    LaunchedEffect(p.id, tries) {
        launch {
            askEvents = Ask.LOADING
            val t = java.time.Instant.now()
            askEvents = try { client.loadEvents(t.minusSeconds(45L * 86400), t.plusSeconds(60L * 86400)); Ask.READY } catch (e: CancellationException) { throw e } catch (_: Exception) { Ask.FAILED }
        }
        launch {
            askIssues = Ask.LOADING
            askIssues = try { client.loadIssues(open = true); Ask.READY } catch (e: CancellationException) { throw e } catch (_: Exception) { Ask.FAILED }
        }
    }
    val meets = remember(events, me, p.id, now) { AgendaRules.meetingsWith(events, me, p.id, now) }
    val tasks = remember(issues, me, p.id) { AgendaRules.tasksWith(issues, me, p.id) }
    var allMeets by rememberSaveable(p.id) { mutableStateOf(false) }
    var past by rememberSaveable(p.id) { mutableStateOf(false) }
    var allTasks by rememberSaveable(p.id) { mutableStateOf(false) }

    InfoHeader(stringResource(R.string.info_common_meetings) + if (meets.next.isNotEmpty()) " · ${meets.next.size}" else "")
    Column(Modifier.fillMaxWidth().testTag("commonMeetings")) {
        if (meets.next.isEmpty()) Nothing(askEvents, stringResource(R.string.info_no_common_meetings), { tries++ })
        (if (allMeets) meets.next else meets.next.take(4)).forEach { key(it.id) { EventRow(it, data, onOpen = onOpenEvent) } }
        if (meets.next.size > 4) MoreButton(if (allMeets) stringResource(R.string.info_less) else stringResource(R.string.info_all_meetings, meets.next.size), "moreMeetings") { allMeets = !allMeets }
        if (past) meets.past.take(6).forEach { key("p" + it.id) { EventRow(it, data, onOpen = onOpenEvent) } }
        if (meets.past.isNotEmpty()) MoreButton(stringResource(if (past) R.string.info_less else R.string.info_past_meetings), "pastMeetings") { past = !past }
    }

    InfoHeader(stringResource(R.string.info_common_tasks) + if (tasks.mine.isNotEmpty() || tasks.theirs.isNotEmpty()) " · ${tasks.mine.size + tasks.theirs.size}" else "")
    Column(Modifier.fillMaxWidth().testTag("commonTasks")) {
        if (tasks.mine.isEmpty() && tasks.theirs.isEmpty()) Nothing(askIssues, stringResource(R.string.info_no_common_tasks), { tries++ })
        if (tasks.mine.isNotEmpty()) {
            Text(stringResource(R.string.info_your_turn), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
            (if (allTasks) tasks.mine else tasks.mine.take(4)).forEach { key(it.id) { IssueRow(it, data, showOwner = false, onOpen = onOpenIssue) } }
        }
        if (tasks.theirs.isNotEmpty()) {
            Text(stringResource(R.string.info_their_turn, firstName), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(top = 4.dp))
            (if (allTasks) tasks.theirs else tasks.theirs.take(5)).forEach { key("t" + it.id) { IssueRow(it, data, showOwner = false, onOpen = onOpenIssue) } }
        }
        if (tasks.mine.size > 4 || tasks.theirs.size > 5) MoreButton(if (allTasks) stringResource(R.string.info_less) else stringResource(R.string.info_all_tasks, tasks.mine.size + tasks.theirs.size), "moreTasks") { allTasks = !allTasks }
    }
}

/** Grupos donde estamos los dos, el más activo primero, con el rol que tiene en cada uno. */
@Composable
private fun CommonGroups(p: PersonDTO, data: BootstrapDTO, onOpen: (String) -> Unit) {
    val ctx = LocalContext.current
    val groups = remember(data, p.id) { AgendaRules.groupsWith(data, p.id) }
    if (groups.isEmpty()) return
    var all by rememberSaveable(p.id) { mutableStateOf(false) }
    InfoHeader(stringResource(R.string.person_in_groups, groups.size))
    (if (all) groups else groups.take(4)).forEach { c ->
        key(c.id) {
            Row(Modifier.fillMaxWidth().clickable { onOpen(c.id) }.heightIn(min = 52.dp).padding(vertical = 6.dp).testTag("commonGroup-${c.id}"), verticalAlignment = Alignment.CenterVertically) {
                ConversationIcon(c, data, 32.dp)
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text(titleOf(ctx, c, data), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    val sub = MemberTags.of(c, p.id) ?: data.workspaces.firstOrNull { it.id == c.workspaceId }?.name
                    if (sub != null) Text(sub, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
                Text("›", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
    }
    if (groups.size > 4) MoreButton(stringResource(if (all) R.string.info_less else R.string.info_see_all, groups.size), "moreGroups") { all = !all }
}

@Composable
private fun ProfileTag(text: String, tag: String, modifier: Modifier = Modifier) {
    Surface(color = MaterialTheme.colorScheme.secondaryContainer, shape = RoundedCornerShape(6.dp), modifier = modifier.testTag(tag)) {
        Text(text, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSecondaryContainer, modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp))
    }
}

/** CH102 «✎ Cambiar nombre» del grupo: PUT /conversations/:id/name (2–120) y recarga el bootstrap. */
@Composable
fun RenameGroupDialog(conversationId: String, current: String, onClose: () -> Unit) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val container = LocalContainer.current
    var name by rememberSaveable { mutableStateOf(current) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val trimmed = name.trim()
    val valid = trimmed.length in 2..120
    AlertDialog(
        onDismissRequest = { if (!busy) onClose() },
        title = { Text(stringResource(R.string.group_rename)) },
        text = {
            OutlinedTextField(
                value = name, onValueChange = { if (it.length <= 120) name = it; error = null }, singleLine = true,
                label = { Text(stringResource(R.string.group_name_label)) }, isError = error != null,
                supportingText = error?.let { e -> { Text(e) } },
                modifier = Modifier.fillMaxWidth().testTag("groupRenameField"),
            )
        },
        confirmButton = {
            TextButton(enabled = valid && !busy, onClick = {
                if (trimmed == current) { onClose(); return@TextButton }
                busy = true
                container.scope.launch {
                    try {
                        client.renameConversation(conversationId, trimmed)
                        container.toast(ctx.getString(R.string.group_renamed))
                        withContext(Dispatchers.Main) { onClose() }
                    } catch (e: CancellationException) { throw e } catch (e: Exception) { error = errorText(ctx, e) } finally { busy = false }
                }
            }, modifier = Modifier.testTag("groupRenameSave")) { Text(stringResource(R.string.save)) }
        },
        dismissButton = { TextButton(onClick = onClose, enabled = !busy) { Text(stringResource(R.string.cancel)) } },
    )
}

/** «Cerrar su sesión en todos sus dispositivos»: POST /organizations/:org/members/:user/sign-out; el servidor valida el rol. */
@Composable
private fun SignOutSection(orgId: String, userId: String) {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val container = LocalContainer.current
    var open by rememberSaveable(userId) { mutableStateOf(false) }
    var reason by rememberSaveable(userId) { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val danger = MaterialTheme.colorScheme.error
    SectionHeader(stringResource(R.string.person_security), Modifier.padding(top = 20.dp, bottom = 8.dp).semantics { heading() })
    if (!open) {
        OutlinedButton(onClick = { open = true; error = null }, border = androidx.compose.foundation.BorderStroke(1.dp, danger),
            colors = androidx.compose.material3.ButtonDefaults.outlinedButtonColors(contentColor = danger),
            modifier = Modifier.fillMaxWidth().testTag("personSignOut")) { Text(stringResource(R.string.person_signout)) }
        return
    }
    Column(Modifier.fillMaxWidth().testTag("personSignOutConfirm")) {
        Text(stringResource(R.string.person_signout_hint), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        OutlinedTextField(
            value = reason, onValueChange = { if (it.length <= 300) reason = it }, enabled = !busy,
            label = { Text(stringResource(R.string.person_signout_reason)) },
            placeholder = { Text(stringResource(R.string.person_signout_reason_ph)) },
            modifier = Modifier.fillMaxWidth().padding(top = 10.dp).testTag("personSignOutReason"),
        )
        error?.let { Text(it, color = danger, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = 6.dp).testTag("personSignOutError")) }
        Row(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { open = false; error = null }, enabled = !busy) { Text(stringResource(R.string.cancel)) }
            Button(onClick = {
                busy = true; error = null
                container.scope.launch {
                    try {
                        val n = client.signOutMember(orgId, userId, reason.takeIf { it.isNotBlank() })
                        container.toast(ctx.getString(R.string.person_signout_done, n))
                        withContext(Dispatchers.Main) { open = false; reason = "" }
                    } catch (e: CancellationException) { throw e } catch (e: Exception) {
                        error = (e as? com.tiecoms.app.core.ApiException)?.message?.takeIf { it.isNotBlank() && !it.startsWith("HTTP ") } ?: errorText(ctx, e)
                    } finally { busy = false }
                }
            }, enabled = !busy, colors = androidx.compose.material3.ButtonDefaults.buttonColors(containerColor = danger, contentColor = MaterialTheme.colorScheme.onError),
                modifier = Modifier.testTag("personSignOutNow")) { Text(stringResource(R.string.person_signout_now)) }
        }
    }
}
