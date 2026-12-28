package com.tiecoms.app.ui

import android.content.Context
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.SnackbarResult
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import com.tiecoms.app.AppContainer
import com.tiecoms.app.R
import com.tiecoms.app.core.BootstrapDTO
import com.tiecoms.app.core.Company
import com.tiecoms.app.core.ConversationDTO
import com.tiecoms.app.core.GroupBox
import com.tiecoms.app.core.GroupRow
import com.tiecoms.app.core.GroupsTree
import com.tiecoms.app.core.ReadTree
import com.tiecoms.app.core.TieComsClient
import com.tiecoms.app.core.WaChatDTO
import com.tiecoms.app.platform.AppSettings
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

// CH125 · Lo que comparten las pantallas con listas de grupos: la pestaña Grupos y el perfil de una empresa (GroupsDesk de iOS).

/** Qué está plegado, igual en Grupos y en el perfil de una empresa. Se recuerda en el teléfono. */
@Stable
internal class GroupFolds(private val settings: AppSettings) {
    var keys by mutableStateOf(settings.collapsed)
        private set
    fun change(f: (Set<String>) -> Set<String>) { keys = f(keys); settings.collapsed = keys }
    fun toggle(key: String) = change { if (key in it) it - key else it + key }
}

/** A dónde llevan las filas de una lista de grupos. */
internal class GroupsNav(
    val open: (String) -> Unit = {}, val issuesOf: (String) -> Unit = {}, val openIssue: (String) -> Unit = {}, val details: (String) -> Unit = {},
    val joinCode: (String) -> Unit = {}, val company: (Company, String?) -> Unit = { _, _ -> },
)

/** Las hojas que se abren desde una fila o una tarjeta. */
internal sealed interface GroupsDialog {
    data class NewGroup(val preset: NewGroupPreset) : GroupsDialog
    data class Invite(val target: InviteTarget) : GroupsDialog
    data class Share(val groupName: String, val url: String, val code: String?, val conversationId: String) : GroupsDialog
    data class NewIssue(val conversationId: String) : GroupsDialog
    data object JoinCode : GroupsDialog
}

/**
 * Lo que abren las filas y las tarjetas: ellas solo lo piden. Es el mismo objeto mientras viva la pantalla, así que una fila no se vuelve a
 * pintar porque cambió otra. Lo que está abierto lo pinta [GroupsDeskHost].
 */
@Stable
internal class GroupsDesk(private val ctx: Context, private val client: TieComsClient, private val container: AppContainer, private val snackbar: SnackbarHostState, val folds: GroupFolds) {
    var nav = GroupsNav()
    var dialog by mutableStateOf<GroupsDialog?>(null)
    /** La clave del renglón que tiene su menú abierto. */
    var menu by mutableStateOf<String?>(null)
    var meetingIn by mutableStateOf<String?>(null)
    var reminding by mutableStateOf<ConversationDTO?>(null)
    var leaving by mutableStateOf<ConversationDTO?>(null)
    var archiving by mutableStateOf<ConversationDTO?>(null)
    /** El grupo cuyas tareas se acaban de desplegar: solo esas entran animadas, no al volver a verlas. */
    var unfolding: String? = null
        private set

    private fun act(block: suspend () -> Unit) {
        container.scope.launch { runCatching { block() }.onFailure { if (it is CancellationException) throw it; container.toast(errorText(ctx, it)) } }
    }
    fun closeMenu() { menu = null }
    fun pin(c: ConversationDTO) = act { client.setConversationPrefs(c.id, pinned = c.pinnedAt == null) }
    fun toggleTasks(conversationId: String) = GroupsTree.issuesKey(conversationId).let { key ->
        unfolding = conversationId.takeIf { key !in folds.keys }
        folds.toggle(key)
    }

    fun create(b: GroupBox) { NewGroupPreset.of(b)?.let { dialog = GroupsDialog.NewGroup(it) } }
    fun invite(b: GroupBox) { InviteTarget.of(b)?.let { dialog = GroupsDialog.Invite(it) } }

    /** El menú de un grupo: el de siempre, y lo que se hace desde la lista. */
    fun rowMenu(c: ConversationDTO, archived: Boolean = false): List<SheetItem?> {
        val d = client.state.value.data ?: return emptyList()
        val ws = d.workspaces.firstOrNull { it.id == c.workspaceId }
        val guest = ws?.myRole == "guest"
        return conversationMenu(ctx, c, d, onMeeting = if (archived) null else ({ meetingIn = c.id }), onRemindCustom = { reminding = c }, onLeave = { leaving = c }, onOpen = { nav.open(c.id) }, onCompany = { nav.company(it, c.id) }) +
            if (archived) emptyList() else listOfNotNull(null,
                // Los terceros participan en las tareas pero no las crean, ni invitan.
                if (!guest && c.canPost) SheetItem(ctx.getString(R.string.menu_new_issue), "◆", tag = "menuNewIssue") { dialog = GroupsDialog.NewIssue(c.id) } else null,
                if (!guest && ws != null) SheetItem(ctx.getString(R.string.menu_invite_group), "✉", tag = "menuInviteGroup") { dialog = GroupsDialog.Invite(InviteTarget.Group(ws, c)) } else null,
                SheetItem(ctx.getString(R.string.details_short), "ⓘ", tag = "menuDetails") { nav.details(c.id) },
                if (c.canManage) SheetItem(ctx.getString(R.string.grp_archive), "🗄", danger = true, tag = "menuArchive") { archiving = c } else null)
    }

    /** Lo que se puede hacer con una empresa o una comunidad (mantener presionada su tarjeta). [enter]: abrir su perfil o su página. */
    fun boxMenu(b: GroupBox, enter: () -> Unit): List<SheetItem?> = buildList {
        b.viewLabel?.let { add(SheetItem(it, if (b.kind == GroupBox.Kind.COMMUNITY) "◍" else "🏢", tag = "menuView", onClick = enter)) }
        if (b.canCreate) add(SheetItem(if (b.kind == GroupBox.Kind.OWN) ctx.getString(R.string.menu_new_group) else ctx.getString(R.string.gh_new_with, b.name), "#", tag = "menuNewGroup") { create(b) })
        if (InviteTarget.of(b) != null) add(SheetItem(ctx.getString(R.string.gh_invite_to, b.name), "✉", tag = "menuInviteCompany") { invite(b) })
        val read = readMenu((b.rows + b.also).filter { it.isPending })
        if (isNotEmpty() && read.isNotEmpty()) add(null)
        addAll(read)
    }

    /** Ponerse al día. Los chats donde me mencionan son los que más cuesta perder: se pueden dejar. */
    fun readMenu(rows: List<GroupRow>, wa: List<WaChatDTO> = emptyList()): List<SheetItem> {
        val rest = rows.filter { it.tree.mentions == 0 }
        return listOfNotNull(
            if (rest.size < rows.size && (rest.isNotEmpty() || wa.isNotEmpty())) SheetItem(ctx.getString(R.string.read_all_but_mentions), "@", tag = "readAllButMentions") { markRead(rest.map { it.c }, wa) } else null,
            if (rows.isNotEmpty() || wa.isNotEmpty()) SheetItem(ctx.getString(R.string.read_all), "✓", tag = "readAll") { markRead(rows.map { it.c }, wa) } else null,
        )
    }

    /** Marca filas enteras como leídas (cada chat con sus hilos) y ofrece deshacerlo. */
    fun markRead(chats: List<ConversationDTO>, wa: List<WaChatDTO> = emptyList()) {
        val d = client.state.value.data ?: return
        val session = client.sessionGeneration
        // De dónde venía cada uno: «Deshacer» los devuelve a su primer mensaje sin leer.
        val before = chats.flatMap { c -> listOf(c) + ReadTree.of(d, c).children.map { it.c } }.filter { it.unread > 0 || it.unreadMentions > 0 }.map { it.id to it.lastReadSeq + 1 }
        container.scope.launch {
            var failed: Throwable? = null
            for (c in chats) runCatching { client.markTreeRead(c.id) }.onFailure { if (it is CancellationException) throw it; failed = it }
            wa.forEach { client.waShowUnread(it, 0) }
            failed?.let { container.toast(errorText(ctx, it)) }
            val n = chats.size + wa.size
            val undo = snackbar.showSnackbar(ctx.resources.getQuantityString(R.plurals.read_done, n, n), ctx.getString(R.string.undo), duration = SnackbarDuration.Short) == SnackbarResult.ActionPerformed
            if (client.sessionGeneration != session) return@launch
            // WhatsApp no tiene «marcar como no leído»: se le avisa cuando ya no se puede deshacer.
            if (!undo) { wa.forEach { runCatching { client.waTellRead(it) } }; return@launch }
            wa.forEach { client.waShowUnread(it, it.unread) }
            before.forEach { (id, seq) -> runCatching { client.markUnread(id, seq) } }
            runCatching { client.loadBootstrap() } // recupera también las menciones
        }
    }

    fun archive(c: ConversationDTO) = act { client.archiveConversation(c.id); container.toast(ctx.getString(R.string.grp_archived)) }
    fun leave(c: ConversationDTO) = act { client.state.value.data?.let { client.removeMember(c.id, it.me.id) } }
}

/** Lo que está plegado: el del escritorio de empresas si lo hay (es de toda la app); si no, el de esta pantalla. */
@Composable
internal fun rememberGroupFolds(): GroupFolds {
    val settings = LocalContainer.current.settings
    return LocalCompanyDesk.current?.folds ?: remember(settings) { GroupFolds(settings) }
}

@Composable
internal fun rememberGroupsDesk(nav: GroupsNav): GroupsDesk {
    val ctx = LocalContext.current
    val client = LocalClient.current
    val container = LocalContainer.current
    val snackbar = LocalSnackbar.current
    val folds = rememberGroupFolds()
    return remember(ctx, client, container, snackbar, folds) { GroupsDesk(ctx, client, container, snackbar, folds) }.also { it.nav = nav }
}

/** Pinta lo que [desk] tiene abierto: hojas, avisos y confirmaciones. */
@Composable
internal fun GroupsDeskHost(desk: GroupsDesk, data: BootstrapDTO) {
    val ctx = LocalContext.current
    when (val s = desk.dialog) {
        null -> Unit
        is GroupsDialog.NewGroup -> NewGroupSheet(s.preset, onClose = { desk.dialog = null }, onCreated = { r, name ->
            val url = r.inviteUrl
            desk.dialog = if (url != null) GroupsDialog.Share(name, url, r.inviteCode, r.conversationId) else null
            if (url == null) desk.nav.open(r.conversationId)
        })
        is GroupsDialog.Share -> ShareInviteSheet(s.groupName, s.url, s.code, null, onDone = { desk.dialog = null; desk.nav.open(s.conversationId) })
        is GroupsDialog.Invite -> InviteSheet(s.target, onClose = { desk.dialog = null })
        is GroupsDialog.NewIssue -> NewIssueDialog(s.conversationId, null, "", onClose = { desk.dialog = null }, onCreated = desk.nav.openIssue)
        GroupsDialog.JoinCode -> JoinCodeDialog(onClose = { desk.dialog = null }, onGo = { code -> desk.dialog = null; desk.nav.joinCode(code) })
    }
    desk.meetingIn?.let { EventDialog(it, onClose = { desk.meetingIn = null }) }
    desk.reminding?.let { ReminderDialog(it, null, onClose = { desk.reminding = null }) }
    desk.leaving?.let { c -> AskFirst(stringResource(R.string.chat_leave_confirm), stringResource(R.string.menu_leave), "confirmLeave", danger = false, onClose = { desk.leaving = null }) { desk.leave(c) } }
    // Si era el último grupo, el espacio también se archiva: lo decide el servidor.
    desk.archiving?.let { c -> AskFirst(stringResource(R.string.grp_archive_confirm, titleOf(ctx, c, data)), stringResource(R.string.grp_archive), "confirmArchive", danger = true, onClose = { desk.archiving = null }) { desk.archive(c) } }
}

@Composable
private fun AskFirst(text: String, yes: String, tag: String, danger: Boolean, onClose: () -> Unit, onYes: () -> Unit) {
    AlertDialog(
        onDismissRequest = onClose, text = { Text(text) },
        confirmButton = { TextButton(onClick = { onClose(); onYes() }, modifier = Modifier.testTag(tag)) { if (danger) Text(yes, color = MaterialTheme.colorScheme.error) else Text(yes) } },
        dismissButton = { TextButton(onClick = onClose) { Text(stringResource(R.string.cancel)) } },
    )
}
